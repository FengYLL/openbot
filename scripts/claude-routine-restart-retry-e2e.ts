import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sortConversationMessages } from "@openbot/contracts/conversation-order";
import {
  AGENT_PROVIDERS,
  type ConversationMessage,
  defaultProviderModel,
  type RoutineRun,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { AgentClient, DiagnosticOrigin } from "../src/backend/agent-client";
import type { ClaudeCliInfo } from "../src/backend/cli";
import type { AppServerNotification, AppServerRequest, RequestId, ResponseDecoder } from "../src/backend/protocol";
import { providerSync } from "../src/backend/provider-client-effects";
import type { ReadProviderHistory } from "../src/backend/provider-history";

const OUT = resolve(import.meta.dirname, "../.openbot-build/claude-routine-restart-retry-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-claude-routine-restart-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const claudeConfig = join(home, ".claude");
const projectsDir = join(claudeConfig, "projects", "stand-in");
const claudeExecutable = join(root, "claude");
const logPath = join(root, "stand-in.jsonl");
const holdPath = join(root, "hold");
const CLAUDE_MODEL = defaultProviderModel("claude");
const CUT_INSTRUCTION = "Map the replies on the timeline.";
const DONE_INSTRUCTION = "Post the morning summary.";
const DONE_NULL_INSTRUCTION = "Count the new followers.";
const CUT_ANSWER_INSTRUCTION = "Write the weekly letter.";
const DONE_STEER_INSTRUCTION = "Sort the new messages.";
const PERSON_MESSAGE = "Tidy the project notes.";
const LAST_MESSAGE = "Thank you.";
const RESTART_NOTE = "Do the routine again now.";
const HELD_ANSWER = "Summary posted.";

process.env.HOME = home;
process.env.OPENBOT_CLAUDE_PATH = claudeExecutable;
process.env.CLAUDE_CONFIG_DIR = claudeConfig;
mkdirSync(projectsDir, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { ClaudeAgentClient } = await import("../src/backend/claude-client");
const { claudeHistoryFromMessages, claudeHistoryReader } = await import("../src/backend/claude-history");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");

const STAND_IN_CLAUDE = `#!${process.execPath}
const fs = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("2.1.310 (Claude Code)\\n");
  process.exit(0);
}
const option = (name) => {
  const index = args.findIndex((arg) => arg === name || arg.startsWith(name + "="));
  if (index < 0) return null;
  return args[index] === name ? (args[index + 1] ?? null) : args[index].slice(name.length + 1);
};
const sessionId = option("--resume") ?? option("--session-id") ?? randomUUID();
const transcript = join(${JSON.stringify(projectsDir)}, sessionId + ".jsonl");
const log = (entry) => fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ pid: process.pid, ...entry }) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
let parentUuid = fs.existsSync(transcript)
  ? JSON.parse(fs.readFileSync(transcript, "utf8").trim().split("\\n").at(-1)).uuid
  : null;
const save = (entry) => {
  fs.appendFileSync(transcript, JSON.stringify({ ...entry, parentUuid, sessionId, timestamp: new Date().toISOString(), isSidechain: false }) + "\\n");
  parentUuid = entry.uuid;
};
const frame = (message) => ({ ...message, parent_tool_use_id: null, session_id: sessionId });
const reply = (message, content, stopReason) => ({ id: "msg_" + message.uuid, type: "message", role: "assistant",
  model: ${JSON.stringify(CLAUDE_MODEL)}, content, stop_reason: stopReason, usage: { input_tokens: 1, output_tokens: 1 } });
const begin = (message, text) => {
  save({ type: "user", uuid: message.uuid, message: message.message });
  write(frame({ type: "stream_event", uuid: randomUUID(), user_message_uuid: message.uuid, user_message_uuids: [message.uuid],
    event: { type: "message_start", message: { id: "msg_" + message.uuid, type: "message", role: "assistant", content: [] } } }));
  write(frame({ type: "stream_event", uuid: randomUUID(),
    event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } }));
};
const finish = (message, text) => {
  const uuid = randomUUID();
  const answer = reply(message, [{ type: "text", text }], "end_turn");
  save({ type: "assistant", uuid, message: answer });
  write(frame({ type: "assistant", uuid, message: answer, user_message_uuid: message.uuid }));
  write(frame({ type: "result", subtype: "success", is_error: false, result: text, uuid: randomUUID(),
    duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 },
    permission_denials: [] }));
};
const turn = (message) => {
  const text = JSON.stringify(message.message);
  const held = fs.existsSync(${JSON.stringify(holdPath)});
  log({ prompt: text, held });
  if (!held) {
    begin(message, "Done.");
    finish(message, "Done.");
    return;
  }
  const callTool = () => {
    begin(message, "I start.");
    const steps = [{ type: "text", text: "I start." },
      { type: "tool_use", id: "toolu_" + message.uuid, name: "Bash", input: { command: "true" } }];
    for (const step of steps) {
      const uuid = randomUUID();
      const part = reply(message, [step], "tool_use");
      save({ type: "assistant", uuid, message: part });
      write(frame({ type: "assistant", uuid, message: part, user_message_uuid: message.uuid }));
    }
  };
  if (text.includes(${JSON.stringify(CUT_INSTRUCTION)}) || text.includes(${JSON.stringify(PERSON_MESSAGE)})) {
    callTool();
    return;
  }
  if (text.includes(${JSON.stringify(CUT_ANSWER_INSTRUCTION)})) {
    begin(message, "Dear team, this");
    save({ type: "assistant", uuid: randomUUID(), message: reply(message, [{ type: "text", text: "Dear team, this" }], null) });
    save({ type: "user", uuid: randomUUID(), message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } });
    return;
  }
  if (text.includes(${JSON.stringify(DONE_STEER_INSTRUCTION)})) {
    callTool();
    save({ type: "user", uuid: randomUUID(), message: { role: "user", content: "Newest first, please." } });
    save({ type: "assistant", uuid: randomUUID(), message: reply(message, [{ type: "text", text: ${JSON.stringify(HELD_ANSWER)} }], "end_turn") });
    return;
  }
  if (text.includes(${JSON.stringify(DONE_INSTRUCTION)}) || text.includes(${JSON.stringify(DONE_NULL_INSTRUCTION)})) {
    begin(message, ${JSON.stringify(HELD_ANSWER)});
    const stopReason = text.includes(${JSON.stringify(DONE_INSTRUCTION)}) ? "end_turn" : null;
    save({ type: "assistant", uuid: randomUUID(), message: reply(message, [{ type: "text", text: ${JSON.stringify(HELD_ANSWER)} }], stopReason) });
    return;
  }
  begin(message, "Done.");
  finish(message, "Done.");
};
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf("\\n");
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.type === "control_request")
      write({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
    else if (message.type === "user") turn(message);
  }
});
process.stdin.on("end", () => process.exit(0));
`;

interface ClientEvents {
  notification: [notification: AppServerNotification];
  request: [request: AppServerRequest];
  exit: [error: Error];
  diagnostic: [message: string, origin?: DiagnosticOrigin];
}

class ClaudeStandIn extends EventEmitter<ClientEvents> implements AgentClient {
  readonly provider = "claude";
  readonly contextCompaction = "native";
  readonly #real: InstanceType<typeof ClaudeAgentClient>;
  readonly readHistory: ReadProviderHistory;

  constructor(cli: ClaudeCliInfo) {
    super();
    this.#real = new ClaudeAgentClient(cli);
    this.readHistory = this.#real.readHistory;
    this.#real.on("notification", (notification) => this.emit("notification", notification));
    this.#real.on("request", (request) => this.emit("request", request));
    this.#real.on("diagnostic", (message) => this.emit("diagnostic", message));
    this.#real.on("exit", (error) => this.emit("exit", error));
  }

  get running(): boolean {
    return this.#real.running;
  }

  start(): void {
    this.#real.start();
  }

  stop() {
    return this.#real.stop();
  }

  canReleaseProcess = () => this.#real.canReleaseProcess();

  releaseThread(externalThreadId: string) {
    return this.#real.releaseThread(externalThreadId);
  }

  releaseIdleThreads() {
    return this.#real.releaseIdleThreads();
  }

  request<T>(method: string, params: unknown, decoder: ResponseDecoder<T>, timeoutMs?: number) {
    if (!this.#real.running) return this.#real.request(method, params, decoder, timeoutMs);
    switch (method) {
      case "account/read":
        return providerSync(() => decoder({ account: { type: "claude", email: "claude@example.com" } }));
      case "account/rateLimits/read":
        return providerSync(() => decoder({ rateLimits: null, rateLimitsByLimitId: null }));
      case "model/list":
        return providerSync(() => decoder({ data: [{ model: CLAUDE_MODEL, displayName: "Claude" }] }));
      default:
        return this.#real.request(method, params, decoder, timeoutMs);
    }
  }

  notify(): void {
    this.#real.notify();
  }

  respond(id: RequestId, result: unknown): void {
    this.#real.respond(id, result);
  }

  respondError(id: RequestId, error: Parameters<AgentClient["respondError"]>[1]): void {
    this.#real.respondError(id, error);
  }
}

interface CaseResult {
  runStatus: string;
  runs: number;
  turns: number;
  retryHasNote: boolean;
}

interface ReaderResult {
  none: string[];
  full: string[];
  messages: string[];
  fullFragments: number;
}

const report: {
  cutDuringToolCall?: CaseResult;
  endedWithEndTurn?: CaseResult;
  endedWithoutStopReason?: CaseResult;
  endedAfterSteer?: CaseResult;
  cutInAnswer?: CaseResult;
  personMessage?: { prompts: number; status: string; chat: string[] };
  secondRestart?: { cutPrompts: number; personPrompts: number; chat: string[]; routineThread: string[] };
  readers?: Record<string, ReaderResult>;
  checks: { name: string; passed: boolean; detail?: string }[];
  passed: boolean;
  error?: string;
} = { checks: [], passed: false };

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  prepareSecret: unused,
  beginTakeover: unused,
  endTakeover: () => {},
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
  shareTab: () => undefined,
  unshareThread: () => undefined,
  agentTab: () => null,
};

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

function prompts(instruction: string): string[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line): { prompt?: string } => JSON.parse(line))
    .flatMap((entry) => (entry.prompt?.includes(instruction) ? [entry.prompt] : []));
}

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition, ...(detail === undefined ? {} : { detail }) });
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

function open() {
  const database = new OpenBotDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: "claude",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "claude"),
    clientFactory: (_provider, cli) => new ClaudeStandIn(cli),
  });
  return { database, mailbox, agents };
}

type Service = ReturnType<typeof open>;

async function close(service: Service) {
  await runCauseEffect(service.agents.stop()).catch(() => {});
  service.database.close();
}

function runs(service: Service, agentId: string, routineId: string): RoutineRun[] {
  return service.agents.listRoutineRuns({ agentId, routineId });
}

function idle(service: Service, agentId: string): boolean {
  return service.agents
    .listQueue(agentId)
    .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status));
}

type StepKind =
  | "tool"
  | "answer"
  | "answer-null"
  | "answer-tool-stop"
  | "answer-max-tokens"
  | "empty-end"
  | "interrupt"
  | "error"
  | "user"
  | "long";

async function readStatuses(name: string, steps: readonly StepKind[]): Promise<ReaderResult> {
  const sessionId = randomUUID();
  let parentUuid: string | null = null;
  const entries = steps.flatMap((step, index) => {
    const stop = {
      tool: "tool_use",
      "answer-tool-stop": "tool_use",
      "answer-max-tokens": "max_tokens",
      "answer-null": null,
    }[String(step)];
    const fromUser = step === "user" || step === "interrupt";
    const toolUse = (id: number) => ({ type: "tool_use", id: `toolu_${index}_${id}`, name: "Bash", input: {} });
    const content =
      step === "long"
        ? Array.from({ length: 120 }, (_, id) => toolUse(id))
        : step === "empty-end"
          ? [{ type: "thinking", thinking: "", signature: "hidden" }]
          : [step === "tool" ? toolUse(0) : { type: "text", text: `Step ${index}` }];
    const entry = {
      type: fromUser ? ("user" as const) : ("assistant" as const),
      uuid: randomUUID(),
      parentUuid,
      sessionId,
      timestamp: new Date(1_764_000_000_000 + index * 1_000).toISOString(),
      isSidechain: false,
      ...(step === "error" ? { isApiErrorMessage: true, error: "server_error" } : {}),
      message: fromUser
        ? { role: "user", content: step === "user" ? `Request ${index}` : "[Request interrupted by user]" }
        : {
            id: `msg_${index}`,
            role: "assistant",
            content,
            stop_reason: step === "long" ? "tool_use" : stop === undefined ? "end_turn" : stop,
          },
    };
    parentUuid = entry.uuid;
    return [entry];
  });
  await writeFile(
    join(projectsDir, `${sessionId}.jsonl`),
    entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""),
  );
  const collect = async (read: ReadProviderHistory, items: "none" | "full") => {
    const statuses: string[] = [];
    await Effect.runPromise(
      read({ threadId: sessionId, items }, (fragment) =>
        Effect.sync(() => {
          statuses.push(`${entries.findIndex((entry) => entry.uuid === fragment.turnId)}:${fragment.status ?? "open"}`);
          return true;
        }),
      ),
    );
    return statuses;
  };
  const reader = claudeHistoryReader({ configDirectory: claudeConfig, indexDirectory: join(root, `index-${name}`) });
  const fromMessages = claudeHistoryFromMessages(async () =>
    entries.map((entry) => ({
      type: entry.type,
      uuid: entry.uuid,
      session_id: sessionId,
      message: entry.message,
      parent_tool_use_id: null,
      parent_agent_id: null,
      timestamp: entry.timestamp,
      ...("error" in entry ? { error: String(entry.error), is_api_error_message: true } : {}),
    })),
  );
  const full = await collect(reader, "full");
  return {
    none: await collect(reader, "none"),
    full: [...new Set(full)],
    messages: await collect(fromMessages, "full"),
    fullFragments: full.length,
  };
}

const READER_CASES: { name: string; steps: StepKind[]; expected: string[] }[] = [
  { name: "no-step", steps: ["user"], expected: ["0:open"] },
  { name: "cut-in-tool-call", steps: ["user", "answer-tool-stop", "tool"], expected: ["0:open"] },
  { name: "cut-after-narration", steps: ["user", "tool", "answer-tool-stop"], expected: ["0:open"] },
  { name: "ended", steps: ["user", "tool", "answer"], expected: ["0:completed"] },
  { name: "ended-null-stop", steps: ["user", "tool", "answer-null"], expected: ["0:completed"] },
  { name: "cut-in-answer", steps: ["user", "tool", "answer-null", "interrupt"], expected: ["0:open"] },
  { name: "cut-at-output-limit", steps: ["user", "answer-max-tokens"], expected: ["0:open"] },
  { name: "ended-with-hidden-thinking", steps: ["user", "tool", "empty-end"], expected: ["0:completed"] },
  {
    name: "interrupted-by-steer-then-ended",
    steps: ["user", "tool", "interrupt", "user", "answer"],
    expected: ["3:completed", "0:completed"],
  },
  { name: "error-after-tool-call", steps: ["user", "tool", "error"], expected: ["0:open"] },
  { name: "steer-then-ended", steps: ["user", "tool", "user", "answer"], expected: ["2:completed", "0:completed"] },
  { name: "steer-then-cut", steps: ["user", "tool", "user", "tool"], expected: ["2:open", "0:open"] },
  { name: "older-turn-ended", steps: ["user", "answer", "user", "tool"], expected: ["2:open", "0:completed"] },
  { name: "long-cut", steps: ["user", "long"], expected: ["0:open"] },
  { name: "long-ended", steps: ["user", "long", "answer"], expected: ["0:completed"] },
];

async function chatTexts(service: Service, agentId: string): Promise<string[]> {
  const { messages } = await runCauseEffect(service.agents.readConversation(agentId));
  const start = messages.findIndex((message) => message.author === "user" && message.text === PERSON_MESSAGE);
  return messages.slice(start).map((message) => message.text);
}

function routineThreadTexts(service: Service, deliveryId: string): string[] {
  const rows = service.database.connection
    .prepare(
      `SELECT message_json FROM projection_thread_messages
       WHERE thread_id = (SELECT thread_id FROM projection_thread_messages WHERE message_id = ? LIMIT 1)`,
    )
    .all(deliveryId);
  const messages = rows.map((row): ConversationMessage => JSON.parse(String(row.message_json)));
  return sortConversationMessages(messages).map((message) => message.text);
}

await writeFile(claudeExecutable, STAND_IN_CLAUDE, { mode: 0o755 });
let service = open();

try {
  report.readers = {};
  for (const { name, steps, expected } of READER_CASES) {
    const result = await readStatuses(name, steps);
    report.readers[name] = result;
    for (const mode of ["none", "full", "messages"] as const)
      pass(`Reader ${name}, ${mode}`, result[mode].join() === expected.join(), result[mode].join());
    if (name.startsWith("long"))
      pass(`Reader ${name} sends pages`, result.fullFragments > 1, String(result.fullFragments));
  }

  await runCauseEffect(service.agents.initialize());
  const cases = [
    { name: "Timeline", instruction: CUT_INSTRUCTION },
    { name: "Summary", instruction: DONE_INSTRUCTION },
    { name: "Followers", instruction: DONE_NULL_INSTRUCTION },
    { name: "Inbox", instruction: DONE_STEER_INSTRUCTION },
    { name: "Letter", instruction: CUT_ANSWER_INSTRUCTION },
  ];
  const created = [];
  for (const { name, instruction } of cases) {
    const agent = await runCauseEffect(
      service.agents.createAgent({
        name,
        description: "Runs a daily check.",
        avatarSeed: name.toLowerCase(),
        avatarHue: null,
        initialMessage: "Hello.",
        provider: "claude",
        model: CLAUDE_MODEL,
      }),
    );
    await waitFor(`the first turn of ${name} to end`, () => idle(service, agent.id), 60_000);
    const routine = service.agents.createRoutine({
      agentId: agent.id,
      name: `${name} check`,
      instruction,
      active: true,
      timezone: "UTC",
      schedule: { kind: "once", date: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10), time: "09:00" },
      missedPolicy: "run-once",
    });
    created.push({ agent, routine, instruction });
  }

  const helper = await runCauseEffect(
    service.agents.createAgent({
      name: "Helper",
      description: "Helps a person.",
      avatarSeed: "helper",
      avatarHue: null,
      initialMessage: "Hello.",
      provider: "claude",
      model: CLAUDE_MODEL,
    }),
  );
  await waitFor("the first turn of Helper to end", () => idle(service, helper.id), 60_000);

  await writeFile(holdPath, "");
  await runCauseEffect(service.agents.sendMessage({ agentId: helper.id, text: PERSON_MESSAGE }));
  await waitFor("the person's turn to start and hold", () => prompts(PERSON_MESSAGE).length === 1, 60_000);
  const update = service.database.connection.prepare(
    "UPDATE projection_routine_triggers SET next_run_at = ? WHERE routine_id = ?",
  );
  for (const { routine } of created) update.run(new Date(Date.now() - 1_000).toISOString(), routine.id);
  service.agents.armRoutines();
  const cutRuns: RoutineRun[] = [];
  for (const { agent, routine, instruction } of created) {
    await waitFor(`the ${instruction} turn to start and hold`, () => prompts(instruction).length === 1, 90_000);
    cutRuns.push(
      await waitFor(
        `the ${instruction} run to run`,
        () => runs(service, agent.id, routine.id).find((run) => run.status === "running"),
        30_000,
      ),
    );
  }
  await close(service);

  await rm(holdPath);
  service = open();
  await runCauseEffect(service.agents.initialize());
  const results: CaseResult[] = [];
  for (const [index, { agent, routine, instruction }] of created.entries()) {
    const ended = await waitFor(
      `the ${instruction} run to end after the restart`,
      () =>
        runs(service, agent.id, routine.id).find(
          (run) => run.id === cutRuns[index]?.id && !["queued", "running", "needs-attention"].includes(run.status),
        ),
      60_000,
    );
    await waitFor(`the queue of ${agent.name} to be idle`, () => idle(service, agent.id), 60_000);
    const sent = prompts(instruction);
    results.push({
      runStatus: ended.status,
      runs: runs(service, agent.id, routine.id).length,
      turns: sent.length,
      retryHasNote: sent[1]?.includes(RESTART_NOTE) ?? false,
    });
  }
  await waitFor("the queue of Helper to be idle", () => idle(service, helper.id), 60_000);
  const [cut, endTurn, nullStop, afterSteer, cutAnswer] = results;
  if (!cut || !endTurn || !nullStop || !afterSteer || !cutAnswer) throw new Error("A case has no result.");
  report.cutDuringToolCall = cut;
  report.endedWithEndTurn = endTurn;
  report.endedWithoutStopReason = nullStop;
  report.endedAfterSteer = afterSteer;
  report.cutInAnswer = cutAnswer;
  report.personMessage = {
    prompts: prompts(PERSON_MESSAGE).length,
    status:
      service.agents.listQueue(helper.id).deliveries.find((delivery) => delivery.text === PERSON_MESSAGE)?.status ??
      "missing",
    chat: await chatTexts(service, helper.id),
  };
  pass("A run cut during a tool call runs one more time", cut.turns === 2, String(cut.turns));
  pass(
    "A run cut in the middle of its answer runs one more time",
    cutAnswer.turns === 2 && cutAnswer.retryHasNote && cutAnswer.runStatus === "succeeded",
    JSON.stringify(cutAnswer),
  );
  pass("The retry tells the agent to check what it already did", cut.retryHasNote);
  pass("The retry finishes the same run", cut.runStatus === "succeeded" && cut.runs === 1, cut.runStatus);
  pass("A run that Claude ended with end_turn does not run again", endTurn.turns === 1, String(endTurn.turns));
  pass("A run with a final answer and no stop reason does not run again", nullStop.turns === 1, String(nullStop.turns));
  pass("A run that Claude ended after a steer does not run again", afterSteer.turns === 1, String(afterSteer.turns));
  pass(
    "A person's message that the restart cut continues one time",
    report.personMessage.prompts === 2 && report.personMessage.status !== "running",
    JSON.stringify(report.personMessage),
  );
  const restartLine = sourceText("status.agent.restartContinues");
  pass(
    "The chat shows the first text, the restart line and then the answer",
    report.personMessage.chat.join("|") === [PERSON_MESSAGE, "I start.", restartLine, "Done."].join("|"),
    report.personMessage.chat.join("|"),
  );
  await close(service);
  service = open();
  await runCauseEffect(service.agents.initialize());
  await runCauseEffect(service.agents.sendMessage({ agentId: helper.id, text: LAST_MESSAGE }));
  await waitFor("the last message to reach Claude", () => prompts(LAST_MESSAGE).length === 1, 60_000);
  await waitFor("the queue of Helper to be idle again", () => idle(service, helper.id), 60_000);
  report.secondRestart = {
    cutPrompts: prompts(CUT_INSTRUCTION).length,
    personPrompts: prompts(PERSON_MESSAGE).length,
    chat: await chatTexts(service, helper.id),
    routineThread: routineThreadTexts(service, cutRuns[0]?.deliveryId ?? ""),
  };
  pass(
    "The thread of the cut run shows the first text and then the answer, one time",
    report.secondRestart.routineThread.join("|") === [CUT_INSTRUCTION, "I start.", "Done."].join("|"),
    report.secondRestart.routineThread.join("|"),
  );
  pass(
    "A second restart starts nothing again",
    report.secondRestart.cutPrompts === 2 && report.secondRestart.personPrompts === 2,
    JSON.stringify(report.secondRestart),
  );
  pass(
    "A second restart adds no copy to the chat",
    report.secondRestart.chat.join("|") === [...report.personMessage.chat, LAST_MESSAGE, "Done."].join("|"),
    report.secondRestart.chat.join("|"),
  );
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await close(service);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
