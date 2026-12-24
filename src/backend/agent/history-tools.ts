import { chatVisualReply } from "@openbot/contracts/chat-visual";
import {
  CONVERSATION_TRACE_STEP_LIMIT,
  type ConversationMessage,
  type ConversationTraceStep,
  type ConversationTurnTrace,
  isNoAnswerNotice,
  type QueueDelivery,
  ROUTINE_QUIET_ANSWER_ITEM_TYPE,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { redactSecrets } from "@openbot/logging";
import { Effect } from "effect";
import { z } from "zod";
import type { AgentStore } from "../agent-store";
import type { AgentThreadRecord, ThreadListPosition } from "../agent-threads/agent-thread-store";
import { HistoryReferenceUnavailable, type TurnProgressNote } from "../database/agent-history-queries";
import type { ProviderSession } from "../database/provider-sessions";
import { stoppedBeforeStart } from "./delivery-content";
import { capturedNote } from "./handoff-tool-steps";
import { openBotToolResult } from "./routine-tools";
import { type ToolOperationFailed, toolStep } from "./tool-operation";

export const MAIN_CHAT_TASK_ID = "main";
const THREADS_RESULT_CHARACTERS = 8_000;
const RELATIVE_BOUND = /^(\d{1,4})([mhdw])$/;
const DATE_BOUND = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const UNIT_MS: Readonly<Record<string, number>> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

function windowBound(text: string, now: number): string | null {
  if (text.length > 40) return null;
  const relative = RELATIVE_BOUND.exec(text);
  const unit = relative ? UNIT_MS[relative[2] ?? ""] : undefined;
  if (relative && unit !== undefined) return new Date(now - Number(relative[1]) * unit).toISOString();
  const date = DATE_BOUND.exec(text);
  if (date) {
    const day = new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
    return day.getDate() === Number(date[3]) && day.getMonth() === Number(date[2]) - 1 ? day.toISOString() : null;
  }
  const time = ISO_TIME.test(text) ? Date.parse(text) : Number.NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function toolStatus(step: ConversationTraceStep): "failed" | "unfinished" | "completed" {
  return step.failed ? "failed" : step.endedAt === null ? "unfinished" : "completed";
}

const STEPS_START = "[work steps]";
const STEPS_END = "[end work steps]";

function fullNote(note: TurnProgressNote): string {
  return `note: ${note.text.trim()}`;
}

function traceSteps(trace: ConversationTurnTrace | null, notes: readonly TurnProgressNote[]): string | null {
  const unplaced = new Map(notes.map((note) => [note.id, fullNote(note)]));
  const steps = (trace?.steps ?? []).flatMap((step) => {
    const note = unplaced.get(step.id);
    if (note !== undefined) {
      unplaced.delete(step.id);
      return [note];
    }
    if (step.kind !== "tool") return [];
    const label = [step.toolName, step.text].filter(Boolean).join(" ");
    const name = step.command ? `$ ${step.command}` : `tool ${label || "step"}`;
    return [[`${name} (${toolStatus(step)})`, ...(step.error ? [step.error] : [])].join("\n")];
  });
  if (!steps.length && !unplaced.size) return null;
  const cut =
    steps.length && (trace?.steps.length ?? 0) >= CONVERSATION_TRACE_STEP_LIMIT ? ["(later steps left out)"] : [];
  return [STEPS_START, ...steps, ...cut, ...unplaced.values(), STEPS_END].join("\n");
}

function capturedStepsWithNotes(captured: string, notes: readonly TurnProgressNote[]): string {
  let steps = captured;
  const missing: string[] = [];
  for (const note of notes) {
    const line = `\n${capturedNote(note.text)}\n`;
    if (steps.includes(line)) steps = steps.replace(line, () => `\n${fullNote(note)}\n`);
    else missing.push(fullNote(note));
  }
  return missing.length ? steps.replace(STEPS_START, () => [STEPS_START, ...missing].join("\n")) : steps;
}

const id = z.string().min(1).max(512);
const cursorText = z.string().min(1).max(4096);
const SEARCH_ALL_THREADS = 8;
const SEARCH_ALL_CHARACTERS = 8_000;
const SEARCH_SCAN_ROWS = 200;
const SEARCH_SCAN_BUDGET = 2_000;
const SEARCH_TERMS = /"([^"]+)"|(\S+)/gu;

function searchTerms(query: string): string[] {
  return [...query.toLowerCase().matchAll(SEARCH_TERMS)].flatMap((match) => {
    const term = (match[1] ?? match[2]?.replace(/^"+|"+$/gu, "") ?? "").trim();
    return term ? [term] : [];
  });
}

function isOneWord(query: string): boolean {
  const terms = searchTerms(query);
  return terms.length === 1 && terms.every((term) => !/\s/u.test(term));
}

function searchMatch(text: string, terms: readonly string[]): number {
  const lower = text.toLowerCase();
  let first = terms.length ? lower.length : 0;
  for (const term of terms) {
    const index = lower.indexOf(term);
    if (index < 0) return -1;
    first = Math.min(first, index);
  }
  return first;
}

const SEARCH_ALL_NEXT =
  "Each chat gives its newest match first. Send nextCursor as cursor, with the same query and after, for older messages of this chat. Send a taskId, such as one in partlySearched, with the same query to search another chat further.";
const SEARCH_UNFINISHED_HINT =
  "No match yet, but the search did not reach the start of each chat. It is not finished: do not say that nothing was found.";
const SEARCH_CURSOR_HINT =
  "The search did not reach the start of this chat. Send nextCursor as cursor, with the same query and after, for older messages.";
function matchingTools(
  trace: ConversationTurnTrace,
  text: string,
  terms: readonly string[],
  redact: (text: string) => string,
): string[] {
  const lower = text.toLowerCase();
  const missing = terms.filter((term) => !lower.includes(term));
  const required = missing.length ? missing : terms;
  const completed = new Set<string>();
  const other = new Set<string>();
  for (const step of trace.steps) {
    if (step.kind !== "tool" || !step.toolName) continue;
    const status = toolStatus(step);
    const matches = status === "completed" ? completed : other;
    if (matches.size >= 3) continue;
    const line = `${step.toolName} (${status})${step.error ? ` ${step.error}` : ""}`;
    if (searchMatch(line, required) < 0) continue;
    const safe = redact(line);
    const match = searchMatch(safe, required);
    if (match < 0) continue;
    if (safe.length <= 400 || (match < 200 && step.toolName.length <= 160)) matches.add(safe.slice(0, 400));
    else {
      const heading = `${redact(step.toolName).slice(0, 160)} (${status}) …`;
      const start = Math.max(0, match - 20);
      matches.add(heading + safe.slice(start, start + 400 - heading.length));
    }
  }
  return [...completed, ...other].slice(0, 3);
}

const NO_MATCH_HINT =
  "No message, attached file or saved tool step matched all the words. Search again with fewer or shorter words.";
const NO_WORD_MATCH =
  "This search of your chats is complete. No message, attached file or saved tool step has this word. A shorter form of the word can match more.";
const taskId = id.optional();
const searchShape = {
  taskId,
  query: z.string().trim().max(200).optional(),
  after: z
    .string()
    .trim()
    .refine((text) => windowBound(text, Date.now()) !== null, "Use 24h, 7d, a date or an ISO time.")
    .optional(),
  cursor: cursorText.optional(),
  limit: z.number().int().min(1).max(10).optional(),
};
const readShape = {
  taskId,
  messageId: id.optional(),
  before: cursorText.optional(),
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  limit: z.number().int().min(1).max(20).optional(),
  includeWorkSteps: z.boolean().optional(),
  workStepsOffset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
};
const listCursorSchema = z.strictObject({
  version: z.literal(1),
  list: z.literal("threads"),
  after: z.string().nullable(),
  last: z.strictObject({ updatedAt: id, threadId: id }).nullable(),
});

function readListCursor(text: string) {
  try {
    return listCursorSchema.parse(JSON.parse(Buffer.from(text, "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

function listCursor(after: string | null, last: ThreadListPosition | null): string {
  return Buffer.from(JSON.stringify({ version: 1, list: "threads", after, last }), "utf8").toString("base64url");
}

const searchSchema = z
  .strictObject(searchShape)
  .refine(
    (value) =>
      value.cursor === undefined ||
      (readListCursor(value.cursor) === null
        ? value.query !== undefined
        : value.query === undefined && value.taskId === undefined),
    {
      path: ["cursor"],
      message:
        "A cursor continues the call that gave it. Send a history_search cursor with the same query, a chat list cursor with no query, and a history_read cursor to history_read as before.",
    },
  );
const PROGRESS_NOTE_HINT =
  "A progress note from inside the turn, not its answer. history_read lists leave it out; read it by messageId.";
const READ_CURSOR_HINT = "Send nextCursor to history_read as before for older messages.";
const readSchema = z
  .strictObject(readShape, {
    error: (issue) =>
      issue.code === "unrecognized_keys" && issue.keys.includes("cursor")
        ? `There is no cursor argument. ${READ_CURSOR_HINT}`
        : undefined,
  })
  .refine(
    (value) =>
      !(value.messageId && value.before) &&
      (value.offset === undefined || Boolean(value.messageId)) &&
      (value.workStepsOffset === undefined || Boolean(value.messageId && value.includeWorkSteps)),
  );
const cursorSchema = z.strictObject({
  version: z.literal(1),
  threadId: id,
  resetMessageId: id.nullable(),
  anchorMessageId: id,
  query: z.string().nullable(),
});

export function historyCursorThread(text: unknown): string | null {
  if (typeof text !== "string" || !cursorText.safeParse(text).success) return null;
  return readCursor(text)?.threadId ?? null;
}

function decodeCursor(text: string) {
  return cursorSchema.parse(JSON.parse(Buffer.from(text, "base64url").toString("utf8")));
}

function cursorAt(text: string, anchorMessageId: string): string {
  return Buffer.from(JSON.stringify({ ...decodeCursor(text), anchorMessageId })).toString("base64url");
}

function quietly<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A | null, never, R> {
  return effect.pipe(
    Effect.catch(() => Effect.succeed(null)),
    Effect.catchDefect(() => Effect.succeed(null)),
  );
}

function readCursor(text: string) {
  try {
    return decodeCursor(text);
  } catch {
    return null;
  }
}

function unknownReference(argument: "messageId" | "before", input: string): z.ZodError {
  const message =
    argument === "before"
      ? "Use nextCursor or a messageId from an earlier answer of this chat. For another chat, send its taskId again."
      : "This chat has no such message. Use a messageId from an earlier answer of this chat, or the Message ID of a teammate request. For another chat, send its taskId again.";
  return new z.ZodError([{ code: "custom", path: [argument], input, message }]);
}

function readContent(message: ConversationMessage | undefined): string {
  if (!message) return JSON.stringify(message);
  const { delivery: _delivery, ...content } = message;
  return JSON.stringify(content.exchange ? { ...content, exchange: { ...content.exchange, deliveries: [] } } : content);
}

export function isHistoryBrowse(tool: string, args: unknown): boolean {
  if (tool !== "history_search") return false;
  if (args === undefined || args === null) return true;
  return typeof args === "object" && !("query" in args) && !("taskId" in args);
}

export const HISTORY_TOOL_DEFINITIONS = [
  {
    name: "history_search",
    description:
      'No query: list chats, newest first (main chat: taskId "main"). Query: newest match per chat first, progress notes too, or one by taskId. after: 24h, 7d or a date. history_read gives more.',
    shape: searchShape,
  },
  {
    name: "history_read",
    description:
      "Read this chat, or one by taskId. messageId with offset reads large text; for older ones, before is nextCursor or a messageId. Work steps hold progress notes, not raw reasoning; continue with workStepsOffset from nextWorkStepsOffset. Channels use channel_history.",
    shape: readShape,
  },
];

type WaitingMessage = Pick<QueueDelivery, "id" | "text" | "createdAt" | "attachments">;

interface WaitingEntry {
  taskId?: string;
  messageId: string;
  createdAt: string;
  text: string;
  offset: number;
  nextOffset: number | null;
  totalCharacters: number;
  attachments: string[];
}

const WAITING_ENTRIES = 3;
const WAITING_READ_CHARACTERS = 2_000;
const WAITING_SEARCH_CHARACTERS = 400;
const WAITING_HINT =
  "The user sent these messages in that chat. They wait in its queue and start by themselves: do not do their work here.";

interface HistoryToolOptions {
  waitingMessages?(agentId: string, threadId: string): readonly WaitingMessage[];
  taskWorks?(task: AgentThreadRecord): boolean;
  store: AgentStore;
  redact(text: string): string;
  capturedSteps(session: ProviderSession): Effect.Effect<Map<string, string> | null, ToolOperationFailed>;
  pageText(attachmentId: string): Effect.Effect<string | null>;
  recentThreads(
    agentId: string,
    after: string | null,
    limit: number,
    last: ThreadListPosition | null,
  ): readonly AgentThreadRecord[];
}

interface ThreadEntry {
  taskId: string;
  title: string;
  kind?: "chat" | "routine" | "branch";
  archived?: true;
  current?: true;
  running?: true;
  outcome?: string;
  lastActivityAt: string | null;
  lastRequest?: string;
  lastReply?: string;
  waitingMessages?: number;
}

const REQUEST_EXCERPT = 200;
const REPLY_EXCERPT = 400;

function excerptText(text: string, size: number): string {
  const line = text.replace(/\s+/gu, " ").trim();
  if (line.length <= size) return line;
  const cut = line.slice(0, size - 1);
  const space = cut.lastIndexOf(" ");
  return `${space > size / 2 ? cut.slice(0, space) : cut}…`;
}

interface SearchConversation {
  taskId: string | null;
  threadId: string;
  record: AgentThreadRecord | null;
}

interface SearchPage {
  messages: HistoryEntry[];
  waiting?: WaitingEntry[];
  nextCursor: string | null;
  searched?: number;
}

interface HistoryEntry {
  taskId?: string;
  messageId: string;
  author: string;
  sentTo?: string[];
  createdAt: string;
  answeredBy?: { id: string; name: string };
  status?: "interrupted" | "failed" | "notStarted";
  questionStatus?: "answered" | "cancelled" | "expired" | "unresolved";
  text: string;
  offset: number;
  nextOffset: number | null;
  totalCharacters: number;
  attachments: { id: string; name: string; mimeType: string; size: number }[];
  beforeNewChat?: true;
  workSteps?: string;
  workStepsOffset?: number;
  nextWorkStepsOffset?: number | null;
  attachmentsOmitted?: number;
  matchedTools?: string[];
  page?: string;
  quiet?: string;
  progress?: string;
}

export class HistoryTools {
  readonly #options: HistoryToolOptions;
  constructor(options: HistoryToolOptions) {
    this.#options = options;
  }

  readonly threads = Effect.fn("HistoryTools.threads")(function* (
    this: HistoryTools,
    agentId: string,
    currentThreadId: string,
    args: unknown,
  ) {
    const input = yield* toolStep(() => searchSchema.parse(args ?? {}));
    if (input.query !== undefined || input.taskId !== undefined)
      throw new Error(sourceText("error.agent.historyUnavailable"));
    const cursor = input.cursor === undefined ? null : readListCursor(input.cursor);
    const now = Date.now();
    const after = cursor ? cursor.after : input.after === undefined ? null : windowBound(input.after, now);
    const limit = input.limit ?? 8;
    const store = this.#options.store;
    const redact = (text: string) => this.#options.redact(redactSecrets(text));
    const latest = (threadId: string, author: "user" | "assistant") =>
      store.database.readAgentHistory(agentId, threadId, { author, acrossResets: true, limit: 1 }).messages[0]
        ?.message ?? null;
    const shown = (entry: ThreadEntry) => after === null || (entry.lastActivityAt ?? "") >= after;
    const listed = yield* toolStep(() => {
      const entry = (taskId: string, threadId: string, record: AgentThreadRecord | null): ThreadEntry => {
        const request = latest(threadId, "user");
        const reply = latest(threadId, "assistant");
        const messages = [request?.createdAt, reply?.createdAt].filter(
          (value): value is string => typeof value === "string",
        );
        const activity = messages.length > 0 ? messages : record ? [record.updatedAt] : [];
        const kind = !record ? "chat" : record.routineId ? "routine" : record.branch ? "branch" : null;
        const title = record ? excerptText(redact(record.title), REQUEST_EXCERPT) : "Main chat";
        const lastRequest = request ? excerptText(redact(request.text), REQUEST_EXCERPT) : null;
        const waiting = record ? this.#waitingMessages(agentId, threadId, currentThreadId).length : 0;
        return {
          taskId,
          title,
          ...(kind ? { kind } : {}),
          ...(record?.closedAt ? { archived: true as const } : {}),
          ...(threadId === currentThreadId ? { current: true as const } : {}),
          ...(record && this.#options.taskWorks?.(record) ? { running: true as const } : {}),
          ...(record?.outcome ? { outcome: record.outcome } : {}),
          lastActivityAt: activity.sort().at(-1) ?? null,
          ...(lastRequest && lastRequest !== title ? { lastRequest } : {}),
          ...(reply ? { lastReply: excerptText(redact(reply.text), REPLY_EXCERPT) } : {}),
          ...(waiting ? { waitingMessages: waiting } : {}),
        };
      };
      const mainThreadId =
        input.cursor === undefined ? (store.list().find((agent) => agent.id === agentId)?.threadId ?? null) : null;
      const main = mainThreadId ? entry(MAIN_CHAT_TASK_ID, mainThreadId, null) : null;
      const mainShown = main !== null && shown(main) ? main : null;
      const records = this.#options.recentThreads(agentId, after, limit + 1, cursor?.last ?? null);
      const page = records
        .slice(0, limit - (mainShown ? 1 : 0))
        .map((record) => ({ record, entry: entry(record.taskId, record.threadId, record) }));
      return { main: mainShown, page, more: records.length > page.length };
    });
    const { main, page } = listed;
    let more = listed.more;
    const answer = () => {
      const last = page.at(-1)?.record;
      return openBotToolResult({
        now: new Date(now).toISOString(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        threads: [...(main ? [main] : []), ...page.map((item) => item.entry).filter(shown)].sort((left, right) =>
          (right.lastActivityAt ?? "").localeCompare(left.lastActivityAt ?? ""),
        ),
        more,
        ...(more
          ? { nextCursor: listCursor(after, last ? { updatedAt: last.updatedAt, threadId: last.threadId } : null) }
          : {}),
        next: more
          ? "Send nextCursor as cursor, with no query, for older chats. history_read with a taskId reads one."
          : "history_read with a taskId reads one.",
      });
    };
    let result = answer();
    while (JSON.stringify(result).length > THREADS_RESULT_CHARACTERS && page.length > (main ? 0 : 1)) {
      page.pop();
      more = true;
      result = answer();
    }
    return result;
  }).bind(this);

  readonly call = (
    agentId: string,
    threadId: string,
    tool: string,
    args: unknown,
    currentThreadId: string | null = null,
  ) => this.#page(agentId, threadId, tool, args, currentThreadId).pipe(Effect.map(openBotToolResult));

  #waitingMessages(agentId: string, threadId: string, currentThreadId: string | null): readonly WaitingMessage[] {
    return threadId === currentThreadId ? [] : (this.#options.waitingMessages?.(agentId, threadId) ?? []);
  }

  #waitingEntries(
    messages: readonly WaitingMessage[],
    terms: readonly string[],
    size: number,
    offset = 0,
  ): WaitingEntry[] {
    const redact = (text: string) => this.#options.redact(redactSecrets(text));
    return messages.flatMap((message) => {
      const text = redact(message.text);
      const attachments = message.attachments.map((file) => redact(file.name));
      const match = searchMatch([text, ...attachments].join("\n"), terms);
      if (match < 0) return [];
      const start = terms.length && match < text.length ? Math.max(0, match - 100) : offset;
      const excerpt = text.slice(start, start + size);
      return [
        {
          messageId: message.id,
          createdAt: message.createdAt,
          text: excerpt,
          offset: start,
          nextOffset: start + excerpt.length < text.length ? start + excerpt.length : null,
          totalCharacters: text.length,
          attachments,
        },
      ];
    });
  }

  readonly searchAll = Effect.fn("HistoryTools.searchAll")(function* (
    this: HistoryTools,
    agentId: string,
    currentThreadId: string,
    args: unknown,
  ) {
    const input = yield* toolStep(() => searchSchema.parse(args));
    if (input.query === undefined || input.taskId !== undefined || input.cursor !== undefined)
      throw new Error(sourceText("error.agent.historyUnavailable"));
    const after = input.after === undefined ? null : windowBound(input.after, Date.now());
    const limit = input.limit ?? 5;
    const listed = yield* toolStep(() => this.#conversations(agentId, after, SEARCH_ALL_THREADS + 1));
    const capped = listed.filter((conversation) => conversation.record !== null).length > SEARCH_ALL_THREADS;
    const conversations = capped ? listed.slice(0, -1) : listed;
    const ordered = [
      ...conversations.filter((conversation) => conversation.threadId === currentThreadId),
      ...conversations.filter((conversation) => conversation.threadId !== currentThreadId),
    ];
    if (!ordered.some((conversation) => conversation.threadId === currentThreadId))
      ordered.unshift({ taskId: null, threadId: currentThreadId, record: null });
    const result: {
      messages: HistoryEntry[];
      waiting?: WaitingEntry[];
      waitingNote?: string;
      nextCursor?: string;
      more: boolean;
      searchedNewestChats?: number;
      skippedChats?: number;
      searched: number;
      partlySearched?: string[];
      next: string;
    } = {
      messages: [],
      more: capped,
      searched: 0,
      next: capped
        ? `${SEARCH_ALL_NEXT} Older chats are not searched: list chats with no query, then search one by taskId.`
        : SEARCH_ALL_NEXT,
    };
    const read = (conversation: SearchConversation, count: number, scanBudget: number) => {
      const page = this.#page(
        agentId,
        conversation.threadId,
        "history_search",
        {
          query: input.query,
          limit: count,
          ...(input.after === undefined ? {} : { after: input.after }),
        },
        currentThreadId,
        scanBudget,
      );
      return conversation.threadId === currentThreadId ? page : quietly(page);
    };
    const found: Array<{ conversation: SearchConversation; page: SearchPage }> = [];
    let currentCursor: string | null = null;
    const pages = new Map<SearchConversation, SearchPage | null>();
    let skippedChats = 0;
    const waiting: WaitingEntry[] = [];
    for (const [index, conversation] of ordered.entries()) {
      if (found.length > limit) break;
      const reserved = SEARCH_SCAN_ROWS * (ordered.length - index - 1);
      const scanBudget = Math.max(SEARCH_SCAN_ROWS, SEARCH_SCAN_BUDGET - result.searched - reserved);
      const page = yield* read(conversation, 1, scanBudget);
      pages.set(conversation, page);
      if (page === null) {
        skippedChats += 1;
        continue;
      }
      result.searched += page.searched ?? 0;
      if (conversation.threadId === currentThreadId) currentCursor = page.nextCursor;
      if (conversation.taskId !== null)
        for (const entry of page.waiting ?? []) waiting.push({ taskId: conversation.taskId, ...entry });
      if (page.messages.length > 0) found.push({ conversation, page });
    }
    if (skippedChats > 0) result.skippedChats = skippedChats;
    const shown = found.slice(0, limit);
    let spare = limit - shown.length;
    for (const item of shown) {
      if (spare === 0) break;
      if (item.page.nextCursor === null) continue;
      const searched = item.page.searched ?? 0;
      const scanBudget = Math.max(SEARCH_SCAN_ROWS, searched + SEARCH_SCAN_BUDGET - result.searched);
      const page = yield* quietly(read(item.conversation, 1 + spare, scanBudget));
      if (page === null || page.messages.length === 0) continue;
      result.searched += (page.searched ?? 0) - searched;
      item.page = page;
      pages.set(item.conversation, page);
      spare -= page.messages.length - 1;
    }
    result.more = found.length > limit || [...pages.values()].some((page) => page !== null && page.nextCursor !== null);
    const entries = [
      ...shown.map((item) => ({ item, message: item.page.messages[0] })),
      ...shown.flatMap((item) => item.page.messages.slice(1).map((message) => ({ item, message }))),
    ].flatMap(({ item, message }) => (message ? [{ item, message }] : []));
    const entry = ({ item, message }: (typeof entries)[number]): HistoryEntry =>
      item.conversation.threadId === currentThreadId || item.conversation.taskId === null
        ? message
        : { taskId: item.conversation.taskId, ...message };
    if (waiting.length > 0) {
      result.waiting = waiting.slice(0, WAITING_ENTRIES);
      result.waitingNote = WAITING_HINT;
    }
    const showEntries = () => {
      result.messages = entries.map(entry);
      const shownMessages = new Set(entries.map(({ message }) => message));
      const partlySearched = ordered.flatMap((conversation) => {
        const page = pages.get(conversation);
        if (page === null || conversation.taskId === null || conversation.threadId === currentThreadId) return [];
        const whole = page?.nextCursor === null && page.messages.every((message) => shownMessages.has(message));
        return whole ? [] : [conversation.taskId];
      });
      if (partlySearched.length > 0) result.partlySearched = partlySearched;
    };
    showEntries();
    while (JSON.stringify(openBotToolResult(result)).length > SEARCH_ALL_CHARACTERS && result.messages.length > 1) {
      entries.pop();
      showEntries();
      result.more = true;
    }
    if (capped && !result.more) {
      result.more = true;
      result.searchedNewestChats = SEARCH_ALL_THREADS;
    }
    const currentItem = shown.find((item) => item.conversation.threadId === currentThreadId);
    if (currentItem) {
      const kept = entries.filter(({ item }) => item === currentItem).map(({ message }) => message.messageId);
      const last = kept.at(-1);
      const whole = kept.length === currentItem.page.messages.length;
      const template = currentItem.page.nextCursor ?? currentCursor;
      const cursor = whole ? currentItem.page.nextCursor : template && last ? cursorAt(template, last) : null;
      if (cursor !== null) result.nextCursor = cursor;
    } else if (currentCursor !== null) result.nextCursor = currentCursor;
    const unfinished = result.more && result.searchedNewestChats === undefined;
    if (result.messages.length === 0 && !result.waiting && unfinished)
      result.next = `${SEARCH_UNFINISHED_HINT} ${result.next}`;
    if (result.messages.length === 0 && !result.waiting && !result.more)
      result.next =
        skippedChats === 0 && after === null && isOneWord(input.query)
          ? NO_WORD_MATCH
          : `${NO_MATCH_HINT} ${result.next}`;
    return openBotToolResult(result);
  }).bind(this);

  #conversations(agentId: string, after: string | null, limit: number): SearchConversation[] {
    const mainThreadId = this.#options.store.list().find((agent) => agent.id === agentId)?.threadId ?? null;
    return [
      ...(mainThreadId ? [{ taskId: MAIN_CHAT_TASK_ID, threadId: mainThreadId, record: null }] : []),
      ...this.#options
        .recentThreads(agentId, after, limit, null)
        .map((record) => ({ taskId: record.taskId, threadId: record.threadId, record })),
    ];
  }

  readonly #page = Effect.fn("HistoryTools.page")(function* (
    this: HistoryTools,
    agentId: string,
    threadId: string,
    tool: string,
    args: unknown,
    currentThreadId: string | null,
    scanBudget: number = SEARCH_SCAN_BUDGET,
  ) {
    const search = tool === "history_search" ? yield* toolStep(() => searchSchema.parse(args)) : null;
    const read = search ? null : yield* toolStep(() => readSchema.parse(args));
    const searchQuery = search?.query;
    if (search && searchQuery === undefined) throw new Error(sourceText("error.agent.historyUnavailable"));
    const terms = searchQuery === undefined ? [] : searchTerms(searchQuery);
    const after = search?.after === undefined ? null : windowBound(search.after, Date.now());
    const store = this.#options.store;
    const redact = (text: string) => this.#options.redact(redactSecrets(text));
    const query = search?.query;
    const limit = search?.limit ?? read?.limit ?? (search ? 5 : 10);
    const searchCursor = search?.cursor;
    const cursor = searchCursor
      ? yield* toolStep(() => decodeCursor(searchCursor))
      : read?.before
        ? readCursor(read.before)
        : null;
    const beforeMessageId = read?.before !== undefined && cursor === null ? read.before : null;
    if (cursor && (cursor.threadId !== threadId || cursor.query !== (query ?? null)))
      throw new Error(sourceText("error.agent.historyUnavailable"));
    const waitingMessages = cursor || beforeMessageId ? [] : this.#waitingMessages(agentId, threadId, currentThreadId);
    const waitingRead = waitingMessages.filter((message) => message.id === read?.messageId);
    if (waitingRead.length > 0)
      return {
        messages: [],
        waiting: this.#waitingEntries(waitingRead, [], WAITING_READ_CHARACTERS, read?.offset),
        waitingNote: WAITING_HINT,
        nextCursor: null,
        order: "newest-first",
      };
    const scanLimit = search ? SEARCH_SCAN_ROWS : limit;
    const progressNotes = Boolean(search || read?.messageId);
    const selection = {
      progressNotes,
      outgoing: true,
      notices: true,
      acrossResets: true,
      activeUserMessages: true,
      limit: read?.messageId ? 1 : scanLimit + 1,
      ...(cursor ? { before: cursor.anchorMessageId } : beforeMessageId ? { before: beforeMessageId } : {}),
      ...(read?.messageId ? { messageId: read.messageId } : {}),
    };
    const page = yield* toolStep(() => {
      try {
        return store.database.readAgentHistory(agentId, threadId, selection);
      } catch (error) {
        if (error instanceof HistoryReferenceUnavailable && read?.messageId !== undefined)
          throw unknownReference("messageId", read.messageId);
        if (error instanceof HistoryReferenceUnavailable && beforeMessageId !== null)
          throw unknownReference("before", beforeMessageId);
        throw error;
      }
    });
    if (cursor && cursor.resetMessageId !== page.resetMessageId)
      throw new Error(sourceText("error.agent.historyUnavailable"));
    const nextCursor = (messageId: string) =>
      Buffer.from(
        JSON.stringify({
          version: 1,
          threadId,
          resetMessageId: page.resetMessageId,
          anchorMessageId: messageId,
          query: query ?? null,
        }),
      ).toString("base64url");
    const result: {
      messages: HistoryEntry[];
      waiting?: WaitingEntry[];
      waitingNote?: string;
      nextCursor: string | null;
      order: string;
      searched?: number;
      next?: string;
    } = {
      messages: [],
      nextCursor: null,
      order: "newest-first",
      ...(read ? { next: READ_CURSOR_HINT } : { searched: scanBudget, next: SEARCH_CURSOR_HINT }),
    };
    const maximum = search ? 8000 : 16000;
    const waiting = read?.messageId
      ? []
      : this.#waitingEntries(
          waitingMessages.filter((message) => after === null || message.createdAt >= after),
          terms,
          search ? WAITING_SEARCH_CHARACTERS : WAITING_READ_CHARACTERS,
        ).slice(0, WAITING_ENTRIES);
    while (JSON.stringify(openBotToolResult({ waiting })).length > maximum / 2) waiting.pop();
    if (waiting.length > 0) {
      result.waiting = waiting;
      result.waitingNote = WAITING_HINT;
    }
    const sessions = read?.includeWorkSteps ? store.database.listProviderSessions(threadId) : [];
    const captures = new Map<string, Map<string, string> | null>();
    const turnSteps = new Map<string, string | null>();
    if (page.notesCutAt !== null) result.nextCursor = nextCursor(page.notesCutAt);
    let turnKey: string | null = null;
    let turnIsRecent = false;
    const slice = (part: typeof page, count: number) => {
      const older = part.messages.filter((row) => !row.progressNote).length > count;
      const sliceRows = older ? part.messages.slice(0, -1) : part.messages;
      return { sliceRows, before: older ? (sliceRows.at(-1)?.message.id ?? null) : part.notesCutAt };
    };
    const first = slice(page, scanLimit);
    const rows = [...first.sliceRows];
    let before = first.before;
    let more = before !== null;
    let unreadBudget = search ? scanBudget - scanLimit : 0;
    let searched = 0;
    for (let index = 0; ; index += 1) {
      while (index === rows.length && before !== null && unreadBudget > 0 && result.messages.length < limit) {
        const count = Math.min(SEARCH_SCAN_ROWS, unreadBudget);
        unreadBudget -= count;
        yield* Effect.yieldNow;
        const anchor: string = before;
        const following = yield* toolStep(() =>
          store.database.readAgentHistory(agentId, threadId, { ...selection, before: anchor, limit: count + 1 }),
        );
        if (following.resetMessageId !== page.resetMessageId)
          throw new Error(sourceText("error.agent.historyUnavailable"));
        if (following.notesCutAt !== null) result.nextCursor = nextCursor(following.notesCutAt);
        const next = slice(following, count);
        rows.push(...next.sliceRows);
        before = next.before;
        more = before !== null;
      }
      const row = rows[index];
      if (row === undefined) break;
      if (result.messages.length === limit) {
        more = true;
        break;
      }
      const message = row.message;
      if (after !== null) {
        const key = message.turnId ?? message.id;
        if (turnKey !== key) {
          if (turnKey !== null && !turnIsRecent) {
            more = false;
            break;
          }
          turnKey = key;
          turnIsRecent = false;
        }
        if (message.createdAt < after) {
          result.nextCursor = nextCursor(message.id);
          continue;
        }
        turnIsRecent = true;
      }
      searched += 1;
      const visual = chatVisualReply(message);
      const pageText = visual && read?.messageId ? yield* this.#options.pageText(visual.attachment.id) : null;
      const text = redact(pageText ? `${message.text}\n\n${pageText}` : message.text);
      const attachments = (message.attachments ?? []).map((file) => ({
        id: file.id,
        name: redact(file.name),
        mimeType: redact(file.mimeType),
        size: file.size,
      }));
      const searchable = [text, ...attachments.map((file) => `${file.name} ${file.mimeType}`)].join("\n");
      const match = searchMatch(searchable, terms);
      const matchedTools =
        search && terms.length && message.trace ? matchingTools(message.trace, searchable, terms, redact) : [];
      if (match < 0 && !matchedTools.length) {
        result.nextCursor = nextCursor(message.id);
        continue;
      }
      let offset = read?.offset ?? 0;
      if (offset > text.length) throw new Error(sourceText("error.agent.historyUnavailable"));
      if (search) offset = match < text.length ? Math.max(0, match - 100) : 0;
      const excerpt = text.slice(offset, offset + (search ? 400 : 12000));
      const sentTo = message.exchange?.direction === "outgoing" ? message.exchange.recipientAgentIds : null;
      const answeredBy = message.uiBlock?.state.respondedBy;
      const entry: HistoryEntry = {
        messageId: message.id,
        author: sentTo ? "assistant" : message.author,
        ...(sentTo ? { sentTo } : {}),
        createdAt: message.createdAt,
        ...(answeredBy ? { answeredBy: { id: answeredBy.id, name: redact(answeredBy.name) } } : {}),
        ...(row.beforeReset ? { beforeNewChat: true as const } : {}),
        ...(stoppedBeforeStart(message)
          ? { status: "notStarted" as const }
          : message.status === "interrupted" || message.status === "failed"
            ? { status: message.status }
            : {}),
        ...(message.questionPrompt
          ? { questionStatus: message.questionPrompt.resolution?.status ?? ("unresolved" as const) }
          : {}),
        text: excerpt,
        ...(matchedTools.length ? { matchedTools } : {}),
        offset,
        nextOffset: offset + excerpt.length < text.length ? offset + excerpt.length : null,
        totalCharacters: text.length,
        attachments,
        ...(visual && !read?.messageId
          ? {
              page: "history_read with this messageId, and the taskId of this entry if it has one, gives the page text.",
            }
          : {}),
        ...(message.itemType === ROUTINE_QUIET_ANSWER_ITEM_TYPE
          ? {
              quiet:
                "Ended with nothing to report: no notification. The chat folds it under its run or update; the phone app does not show it.",
            }
          : {}),
      };
      if (row.progressNote) entry.progress = PROGRESS_NOTE_HINT;
      if (read?.includeWorkSteps) {
        const session = sessions.find((candidate) => candidate.id === row.providerSessionId);
        if (session && !captures.has(session.id)) captures.set(session.id, yield* this.#options.capturedSteps(session));
        const turnId = isNoAnswerNotice(message) ? undefined : message.turnId;
        if (turnId && !turnSteps.has(turnId)) {
          const captured = session ? captures.get(session.id)?.get(turnId) : undefined;
          const steps = yield* toolStep(() => {
            const notes = store.database
              .readTurnProgressNotes(threadId, turnId)
              .map((note) => ({ id: note.id, text: redact(note.text) }));
            return captured
              ? capturedStepsWithNotes(redact(captured), notes)
              : traceSteps(store.database.readTurnTrace(threadId, turnId), notes);
          });
          turnSteps.set(turnId, steps);
        }
        const steps = turnId ? turnSteps.get(turnId) : undefined;
        const stepText = redact(steps ?? "Captured work steps are unavailable.");
        const stepOffset = read.workStepsOffset ?? 0;
        if (stepOffset > stepText.length) throw new Error(sourceText("error.agent.historyUnavailable"));
        let size = Math.min(4000, stepText.length - stepOffset);
        while (JSON.stringify(JSON.stringify(stepText.slice(stepOffset, stepOffset + size))).length > 6000)
          size = Math.floor(size / 2);
        entry.workSteps = stepText.slice(stepOffset, stepOffset + size);
        entry.workStepsOffset = stepOffset;
        entry.nextWorkStepsOffset = stepOffset + size < stepText.length ? stepOffset + size : null;
      }
      result.messages.push(entry);
      result.nextCursor = nextCursor(message.id);
      if (JSON.stringify(openBotToolResult(result)).length > maximum) {
        if (result.messages.length > 1) {
          result.messages.pop();
          result.nextCursor = nextCursor(result.messages.at(-1)?.messageId ?? message.id);
          more = true;
          break;
        }
        entry.attachmentsOmitted = entry.attachments.length;
        entry.attachments = [];
        let low = 0;
        let high = entry.text.length;
        const original = entry.text;
        while (low < high) {
          const mid = Math.ceil((low + high) / 2);
          entry.text = original.slice(0, mid);
          entry.nextOffset = offset + mid;
          if (JSON.stringify(openBotToolResult(result)).length <= maximum) low = mid;
          else high = mid - 1;
        }
        entry.text = original.slice(0, low);
        entry.nextOffset = offset + low < text.length ? offset + low : null;
      }
    }
    if (!more) result.nextCursor = null;
    if (search) result.searched = searched;
    if (result.nextCursor === null) delete result.next;
    for (const entry of result.messages) {
      const checked = yield* toolStep(() =>
        store.database.readAgentHistory(agentId, threadId, {
          messageId: entry.messageId,
          progressNotes,
          outgoing: true,
          notices: true,
          acrossResets: true,
          activeUserMessages: true,
          limit: 1,
        }),
      );
      if (
        checked.resetMessageId !== page.resetMessageId ||
        checked.messages.length !== 1 ||
        (read !== null &&
          readContent(checked.messages[0]?.message) !==
            readContent(rows.find((row) => row.message.id === entry.messageId)?.message))
      )
        throw new Error(sourceText("error.agent.historyUnavailable"));
    }
    if (JSON.stringify(openBotToolResult(result)).length > maximum)
      throw new Error(sourceText("error.agent.historyUnavailable"));
    return result;
  }).bind(this);
}
