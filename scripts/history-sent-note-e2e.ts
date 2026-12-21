import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_EXCHANGE_ITEM_TYPE, type AgentSummary, type ConversationMessage } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { HistoryTools } from "../src/backend/agent/history-tools";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { OpenBotDatabase } from "../src/backend/openbot-database";

const OUT = resolve(import.meta.dirname, "../.openbot-build/history-sent-note-e2e");
const AGENT_ID = "lead";
const MATE_ID = "mate";
const HELPER_ID = "helper";
const THREAD_ID = `openbot-thread-${AGENT_ID}`;
const WORD = "sentnoteword";

const agent = (id: string): AgentSummary => ({
  id,
  provider: "codex",
  name: id,
  title: `${id} agent`,
  description: "",
  notifications: true,
  model: "gpt-6.2-sol",
  reasoningEffort: "medium",
  threadId: `openbot-thread-${id}`,
  workspacePath: `/tmp/openbot-${id}`,
  preview: "",
  updatedAt: "2026-12-20T17:00:00.000Z",
  avatarSeed: id,
  avatarHue: null,
  avatarUrl: null,
});

const at = (minute: number) => new Date(Date.parse("2026-12-20T05:00:00.000Z") + minute * 60_000).toISOString();

const messages: ConversationMessage[] = [
  {
    id: "user-request",
    turnId: "turn-user",
    author: "user",
    source: "user",
    text: `Send the ${WORD} briefing to the team.`,
    createdAt: at(0),
    status: "completed",
  },
  {
    id: "assistant-reply",
    turnId: "turn-user",
    author: "assistant",
    source: "assistant",
    text: `I will send the ${WORD} briefing.`,
    createdAt: at(1),
    status: "completed",
  },
  {
    id: "outbox-sent",
    turnId: "turn-user",
    author: "system",
    source: "system",
    text: `The ${WORD} briefing for the team.`,
    createdAt: at(2),
    status: "completed",
    itemType: AGENT_EXCHANGE_ITEM_TYPE,
    exchange: {
      direction: "outgoing",
      messageId: "sent",
      senderAgentId: AGENT_ID,
      recipientAgentIds: [MATE_ID],
      replyToMessageId: null,
      deliveries: [
        { id: "delivery-sent", recipientAgentId: MATE_ID, status: "completed", position: null, error: null },
      ],
    },
  },
  {
    id: "outbox-sent-two",
    turnId: "turn-user",
    author: "system",
    source: "system",
    text: `The ${WORD} plan for two teammates.`,
    createdAt: at(4),
    status: "completed",
    itemType: AGENT_EXCHANGE_ITEM_TYPE,
    exchange: {
      direction: "outgoing",
      messageId: "sent-two",
      senderAgentId: AGENT_ID,
      recipientAgentIds: [MATE_ID, HELPER_ID],
      replyToMessageId: null,
      deliveries: [
        { id: "delivery-two-mate", recipientAgentId: MATE_ID, status: "completed", position: null, error: null },
        { id: "delivery-two-helper", recipientAgentId: HELPER_ID, status: "completed", position: null, error: null },
      ],
    },
  },
  {
    id: "inbox-answer",
    turnId: "turn-answer",
    author: "agent",
    source: "agent",
    senderAgentId: MATE_ID,
    text: `Thanks, the ${WORD} briefing is noted.`,
    createdAt: at(3),
    status: "completed",
    exchange: {
      direction: "incoming",
      messageId: "answer",
      senderAgentId: MATE_ID,
      recipientAgentIds: [AGENT_ID],
      replyToMessageId: "sent",
      expectsReply: false,
      deliveries: [
        { id: "delivery-answer", recipientAgentId: AGENT_ID, status: "completed", position: null, error: null },
      ],
    },
  },
];

const sentRecipients = new Map([
  ["outbox-sent", [MATE_ID]],
  ["outbox-sent-two", [MATE_ID, HELPER_ID]],
]);

interface Entry {
  messageId: string | null;
  author: string | null;
  sentTo: string[] | null;
  shown: string | null;
}

const textOrNull = (value: unknown) => (typeof value === "string" ? value : null);

const report: {
  read: Entry[];
  search: Entry[];
  searchAll: Entry[];
  failures: string[];
  passed: boolean;
  error?: string;
} = { read: [], search: [], searchAll: [], failures: [], passed: false };

const root = await mkdtemp(join(tmpdir(), "openbot-history-sent-note-"));
const userData = join(root, "user-data");
const home = join(root, "home");
mkdirSync(userData, { recursive: true });
mkdirSync(home, { recursive: true });
const database = new OpenBotDatabase(userData);
try {
  await runCauseEffect(database.initialize());
  database.replaceAgents("history-sent-note", [agent(AGENT_ID), agent(MATE_ID), agent(HELPER_ID)], "agents.imported");
  database.persistConversation(
    { agentId: AGENT_ID, threadId: THREAD_ID, activeTurnId: null, revision: 0, messages },
    "conversation.seeded",
  );
  const history = new HistoryTools({
    store: new AgentStore(userData, home, database),
    redact: (text) => text,
    capturedSteps: () => Effect.succeed(null),
    pageText: () => Effect.succeed(null),
    recentThreads: () => [],
  });
  const entries = (output: { contentItems: readonly { type: string; text?: string }[] }) => {
    const text = output.contentItems.flatMap((item) => (item.type === "inputText" && item.text ? [item.text] : []));
    const page = JSON.parse(text.join(""));
    return isDynamicRecord(page) && Array.isArray(page.messages)
      ? page.messages.filter(isDynamicRecord).map(
          (entry): Entry => ({
            messageId: textOrNull(entry.messageId),
            author: textOrNull(entry.author),
            sentTo: Array.isArray(entry.sentTo)
              ? entry.sentTo.flatMap((id) => (typeof id === "string" ? [id] : []))
              : null,
            shown: textOrNull(entry.shown),
          }),
        )
      : [];
  };
  report.read = entries(await runCauseEffect(history.call(AGENT_ID, THREAD_ID, "history_read", { limit: 20 })));
  report.search = entries(
    await runCauseEffect(history.call(AGENT_ID, THREAD_ID, "history_search", { query: WORD, limit: 10 })),
  );
  report.searchAll = entries(await runCauseEffect(history.searchAll(AGENT_ID, THREAD_ID, { query: WORD, limit: 10 })));
  for (const [name, list] of [
    ["history_read", report.read],
    ["history_search", report.search],
    ["search across chats", report.searchAll],
  ] as const) {
    const ids = list.map((entry) => entry.messageId);
    for (const id of ["user-request", "assistant-reply", "outbox-sent", "outbox-sent-two", "inbox-answer"]) {
      if (!ids.includes(id)) report.failures.push(`${name} did not return ${id}.`);
    }
    for (const entry of list) {
      const recipients = entry.messageId ? sentRecipients.get(entry.messageId) : undefined;
      const sent = recipients !== undefined;
      if (sent && !(entry.shown?.includes("closed row") && entry.shown.includes("agent count")))
        report.failures.push(`${name} gave ${entry.messageId} no note for a name or an agent count.`);
      if (sent && JSON.stringify(entry.sentTo) !== JSON.stringify(recipients))
        report.failures.push(`${name} lost sentTo on ${entry.messageId}.`);
      if (!sent && entry.shown !== null) report.failures.push(`${name} gave ${entry.messageId} a note.`);
    }
  }
  report.passed = report.failures.length === 0;
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
} finally {
  database.close();
  await rm(root, { recursive: true, force: true });
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
if (!report.passed) process.exitCode = 1;
