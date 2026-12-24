import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentEvent } from "@openbot/contracts/ipc";
import { TRANSLATED_LOCALES } from "@openbot/i18n/locale";
import { sourceText, sourceTranslateFor } from "@openbot/i18n/source";
import { HANDOFF_START } from "../src/backend/agent/delivery-content";
import { getString, isRecord } from "../src/backend/protocol";
import { completeLines } from "./complete-lines";
import { idleAgentBrowser as browser } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/codex-context-full-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-context-full-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const logPath = join(root, "protocol.jsonl");
const controlPath = join(root, "control.json");
const fakeCodex = join(root, "codex");
const CONTEXT_FULL_TEXT =
  "Codex ran out of room in the model's context window. Start a new thread or clear earlier history before retrying.";

const REFUSED_COMPACTION_TEXT =
  'Error running remote compact task: unexpected status 403 Forbidden: {"detail":"Forbidden"}, url: https://chatgpt.com/backend-api/codex/responses, cf-ray: test-ray';
const BLOCKED_COMPACTION_TEXT =
  "Error running remote compact task: This content was flagged for possible cybersecurity risk.";
const REFUSED_REQUEST_TEXT = REFUSED_COMPACTION_TEXT.replace("Error running remote compact task: ", "");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
process.env.OPENBOT_FAKE_CODEX_LOG = logPath;
process.env.OPENBOT_FAKE_CODEX_CONTROL = controlPath;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.174.0\\n");
  process.exit(0);
}
const log = (entry) => fs.appendFileSync(process.env.OPENBOT_FAKE_CODEX_LOG, JSON.stringify(entry) + "\\n");
const control = () => JSON.parse(fs.readFileSync(process.env.OPENBOT_FAKE_CODEX_CONTROL, "utf8"));
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
const full = ${JSON.stringify(CONTEXT_FULL_TEXT)};
const refusedCompaction = ${JSON.stringify(REFUSED_COMPACTION_TEXT)};
const refusedRequest = ${JSON.stringify(REFUSED_REQUEST_TEXT)};
const blockedCompaction = ${JSON.stringify(BLOCKED_COMPACTION_TEXT)};
const compactionError = (safety) => safety ? { message: blockedCompaction, codexErrorInfo: safety, additionalDetails: null } : { message: refusedCompaction, additionalDetails: null };
let buffer = "";
let threads = 0;
let turns = 0;
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-5.5", displayName: "GPT-5.5" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/compact/start": {
      const turnId = "compact-turn-" + (++turns);
      write({ id: message.id, result: {} });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      setTimeout(() => {
        const { compactionRefused = false, safety = null, onlyCompleted = false } = control();
        const error = compactionError(safety);
        if (compactionRefused && !onlyCompleted) write({ method: "error", params: { threadId: params.threadId, turnId, error, willRetry: false } });
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "failed", ...(compactionRefused ? { error } : {}) } } });
      }, 50);
      return;
    }
    case "turn/start": {
      const turnId = "turn-" + (++turns);
      const { fullThreads = [], everyThreadFull = false, otherError = false, refusedThreads = [], everyThreadRefused = false, requestRefused = false, workFirst = false, noteFirst = false, usedTokens = 0, safety = null, onlyCompleted = false } = control();
      const overflow = everyThreadFull || fullThreads.includes(params.threadId);
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      if (usedTokens > 0) write({ method: "thread/tokenUsage/updated", params: { threadId: params.threadId, turnId, tokenUsage: { total: { totalTokens: usedTokens }, last: { totalTokens: usedTokens }, modelContextWindow: 100000 } } });
      setTimeout(() => {
        const refusal = everyThreadRefused || refusedThreads.includes(params.threadId) ? refusedCompaction : requestRefused ? refusedRequest : null;
        if (refusal) {
          if (noteFirst) {
            const item = { type: "agentMessage", id: "note-" + turnId, text: "I will look.", phase: "commentary" };
            write({ method: "item/completed", params: { threadId: params.threadId, turnId, item } });
          }
          if (workFirst) {
            const item = { type: "commandExecution", id: "command-" + turnId, command: "echo ok", cwd: "/", status: "completed", aggregatedOutput: "ok", exitCode: 0, commandActions: [] };
            write({ method: "item/started", params: { threadId: params.threadId, turnId, item: { ...item, status: "inProgress" } } });
            write({ method: "item/completed", params: { threadId: params.threadId, turnId, item } });
          }
          if (refusal === refusedCompaction) write({ method: "item/started", params: { threadId: params.threadId, turnId, item: { type: "contextCompaction", id: "compaction-" + turnId } } });
          const error = refusal === refusedCompaction ? compactionError(safety) : { message: refusal, additionalDetails: null };
          if (!onlyCompleted) write({ method: "error", params: { threadId: params.threadId, turnId, error, willRetry: false } });
          write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "failed", error } } });
          return;
        }
        if (otherError) {
          const error = { message: "The request has too many tokens for this model.", additionalDetails: null };
          write({ method: "error", params: { threadId: params.threadId, turnId, error, willRetry: false } });
          write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "failed", error } } });
          return;
        }
        if (overflow) {
          const error = { message: full, codexErrorInfo: "contextWindowExceeded", additionalDetails: null };
          write({ method: "error", params: { threadId: params.threadId, turnId, error, willRetry: false } });
          write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "failed", error } } });
          return;
        }
        const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
        write({ method: "item/completed", params: { threadId: params.threadId, turnId, item } });
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
      }, 50);
      return;
    }
    case "turn/interrupt":
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      log({ method: message.method ?? null, params: message.params ?? null });
      if (message.method && message.id !== undefined) answer(message);
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface ProtocolEntry {
  method: string | null;
  threadId: string | null;
  input: string;
}

interface CaseReport {
  name: string;
  firstSession: string;
  deliveryStatus: string;
  deliveryError: string | null;
  turnStarts: Array<{ threadId: string | null; carriesHandoff: boolean }>;
  compactStarts: number;
  warnings: string[];
  shownErrors: string[];
  passed: boolean;
}

const events: { code: string; agentId?: string; message: string }[] = [];
interface RefusedCompactionReport {
  name: string;
  shownErrors: string[][];
  deliveryStatuses: string[];
  sessions: Array<string | null>;
}

const report: {
  cases: CaseReport[];
  refusedCompactions: RefusedCompactionReport[];
  passed: boolean;
  error?: string;
} = { cases: [], refusedCompactions: [], passed: false };

function protocol(): ProtocolEntry[] {
  try {
    return completeLines(readFileSync(logPath, "utf8"))
      .filter(Boolean)
      .map((line) => protocolEntry(JSON.parse(line)));
  } catch {
    return [];
  }
}

function protocolEntry(value: unknown): ProtocolEntry {
  const entry = isRecord(value) ? value : {};
  const params = isRecord(entry.params) ? entry.params : {};
  return {
    method: getString(entry, "method"),
    threadId: getString(params, "threadId"),
    input: JSON.stringify(params.input ?? ""),
  };
}

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
await writeFile(controlPath, JSON.stringify({}));
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
});
agents.on("event", (event: AgentEvent) => {
  if (event.type === "error")
    events.push({ code: event.code, message: event.message, ...(event.agentId ? { agentId: event.agentId } : {}) });
});

const restartedText = sourceText("error.provider.codexContextRestarted", { provider: "ChatGPT" });
const fullText = sourceText("error.provider.codexContextFull", { provider: "ChatGPT" });
const refusedRestartedText = sourceText("error.provider.codexCompactionRestarted", { provider: "ChatGPT" });
const refusedText = sourceText("error.provider.codexCompactionRefused", { provider: "ChatGPT" });

interface SecondMessageControl {
  otherError?: boolean;
  refusedThreads?: string[];
  everyThreadRefused?: boolean;
  workFirst?: boolean;
  noteFirst?: boolean;
  requestRefused?: boolean;
  safety?: string;
  onlyCompleted?: boolean;
  everyThreadFull?: boolean;
  fullThreads?: string[];
}

const BANNER_TEXT_LIMIT = 300;
const REFUSAL_KEYS = [
  "error.backend.contextCompactionRefused",
  "error.backend.contextCompactionRefusedStopped",
  "error.provider.codexCompactionRefused",
  "error.provider.codexCompactionRestarted",
] as const;

function cutRefusalTexts(): string[] {
  return TRANSLATED_LOCALES.flatMap((locale) =>
    REFUSAL_KEYS.filter(
      (key) => sourceTranslateFor(locale)(key, { provider: "ChatGPT" }).length > BANNER_TEXT_LIMIT,
    ).map((key) => `${locale}: ${key}`),
  );
}

function secondMessageControl(control: string, firstSession: string): SecondMessageControl {
  switch (control) {
    case "other":
      return { otherError: true };
    case "refused":
      return { refusedThreads: [firstSession] };
    case "refused every":
      return { everyThreadRefused: true };
    case "refused after work":
      return { refusedThreads: [firstSession], workFirst: true };
    case "refused after a note":
      return { refusedThreads: [firstSession], noteFirst: true };
    case "blocked":
      return { refusedThreads: [firstSession], safety: "cyberPolicy" };
    case "blocked every":
      return { everyThreadRefused: true, safety: "cyberPolicy" };
    case "blocked after work":
      return { refusedThreads: [firstSession], workFirst: true, safety: "cyberPolicy" };
    case "blocked at the end":
      return { refusedThreads: [firstSession], onlyCompleted: true, safety: "cyberPolicy" };
    case "request refused":
      return { requestRefused: true };
    default:
      return { everyThreadFull: control === "every", fullThreads: [firstSession] };
  }
}

const settled = (status: string | undefined) =>
  status === "completed" || status === "failed" || status === "interrupted" ? status : null;

try {
  assert.deepEqual(cutRefusalTexts(), [], "the banner cuts these refusal texts");
  await runCauseEffect(agents.initialize());

  const full = { restarted: restartedText, failed: fullText };
  const refused = { restarted: refusedRestartedText, failed: refusedText };
  const cases = [
    { name: "a new session takes the message", control: "full", status: "completed", retried: true, text: full },
    { name: "the new session is full too", control: "every", status: "failed", retried: true, text: full },
    { name: "another size error keeps the session", control: "other", status: "failed", retried: false, text: full },
    { name: "a refused compaction", control: "refused", status: "completed", retried: true, text: refused },
    { name: "a second refusal", control: "refused every", status: "failed", retried: true, text: refused },
    { name: "a refusal after work", control: "refused after work", status: "failed", retried: false, text: refused },
    {
      name: "a refusal after a note",
      control: "refused after a note",
      status: "failed",
      retried: false,
      text: refused,
    },
    { name: "a blocked compaction", control: "blocked", status: "completed", retried: true, text: refused },
    { name: "a second block", control: "blocked every", status: "failed", retried: true, text: refused },
    { name: "a block after work", control: "blocked after work", status: "failed", retried: false, text: refused },
    { name: "a block at the end", control: "blocked at the end", status: "completed", retried: true, text: refused },
    { name: "a refused request", control: "request refused", status: "failed", retried: false, text: refused },
  ] as const;

  for (const [index, entry] of cases.entries()) {
    await writeFile(controlPath, JSON.stringify({}));
    const agent = await runCauseEffect(
      agents.createAgent({
        name: `Context full ${index + 1}`,
        description: "Checks a Codex chat that became too long.",
        avatarSeed: `context-full-${index}`,
        avatarHue: null,
        initialMessage: "First message.",
      }),
    );
    const firstSession = await waitFor("the first turn to end", () => {
      const session = store.activeProviderSession(agent.id)?.externalSessionId;
      const started = protocol().some((line) => line.method === "turn/start" && line.threadId === session);
      const busy = agents
        .listQueue(agent.id)
        .deliveries.some((delivery) => ["queued", "starting", "running"].includes(delivery.status));
      return session && started && !busy ? session : null;
    });
    const before = protocol().length;
    await writeFile(controlPath, JSON.stringify(secondMessageControl(entry.control, firstSession)));
    const eventsBefore = events.length;
    const receipt = await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: "Second message." }));
    const deliveryId = receipt.deliveries[0]?.id;
    assert.ok(deliveryId, `${entry.name}: no delivery`);
    const deliveryStatus = await waitFor("the second message to end", () => {
      return settled(mailbox.getDelivery(deliveryId)?.delivery.status);
    });
    const after = protocol().slice(before);
    const own = events.slice(eventsBefore).filter((event) => event.agentId === agent.id);
    const result: CaseReport = {
      name: entry.name,
      firstSession,
      deliveryStatus,
      deliveryError: mailbox.getDelivery(deliveryId)?.delivery.error ?? null,
      turnStarts: after
        .filter((line) => line.method === "turn/start")
        .map((line) => ({ threadId: line.threadId, carriesHandoff: line.input.includes(HANDOFF_START) })),
      compactStarts: after.filter((line) => line.method === "thread/compact/start" && line.threadId === firstSession)
        .length,
      warnings: own.filter((event) => event.code === "agent_warning").map((event) => event.message),
      shownErrors: own.filter((event) => event.code !== "agent_warning").map((event) => event.message),
      passed: false,
    };
    report.cases.push(result);
    assert.equal(
      result.deliveryStatus,
      entry.status,
      `${entry.name}: ${result.deliveryError ?? result.deliveryStatus}`,
    );
    assert.equal(result.turnStarts[0]?.threadId, firstSession, `${entry.name}: the first try used another session`);
    if (entry.retried) {
      assert.equal(result.turnStarts.length, 2, `${entry.name}: the message did not run exactly twice`);
      assert.notEqual(result.turnStarts[1]?.threadId, firstSession, `${entry.name}: the retry kept the full session`);
      assert.ok(result.turnStarts[1]?.carriesHandoff, `${entry.name}: the new session had no chat history`);
      assert.equal(result.compactStarts, 0, `${entry.name}: OpenBot compacted the full session`);
      assert.deepEqual(result.warnings, [entry.text.restarted], `${entry.name}: the restart notice`);
      assert.ok(
        !JSON.stringify(result).includes("Start a new thread"),
        `${entry.name}: the Codex text reached the user`,
      );
      assert.ok(!/403|flagged/.test(JSON.stringify(result)), `${entry.name}: the raw refusal reached the user`);
      if (entry.status === "failed")
        assert.equal(result.deliveryError, entry.text.failed, `${entry.name}: the failure text`);
    } else {
      assert.equal(result.turnStarts.length, 1, `${entry.name}: OpenBot sent the message again`);
      assert.deepEqual(result.warnings, [], `${entry.name}: a restart notice showed`);
      assert.ok(!JSON.stringify(result).includes(fullText), `${entry.name}: the chat-full text showed`);
      const showsRefusal = /^(?:refused|blocked) after/.test(entry.control);
      assert.equal(result.deliveryError === refusedText, showsRefusal, `${entry.name}: the refusal text`);
      const session = store.activeProviderSession(agent.id)?.externalSessionId ?? null;
      assert.equal(session !== firstSession, showsRefusal, `${entry.name}: the session after the failure`);
    }
    result.passed = true;
  }

  const compactionRefusedText = sourceText("error.backend.contextCompactionRefused", { provider: "ChatGPT" });
  const stoppedText = sourceText("error.backend.contextCompactionRefusedStopped", { provider: "ChatGPT" });
  const chatStoppedText = sourceText("error.provider.codexChatStopped", {
    provider: "ChatGPT",
    reason: BLOCKED_COMPACTION_TEXT,
  });
  const refusals = [
    { name: "a refusal", control: {}, first: compactionRefusedText, second: stoppedText },
    { name: "a safety block", control: { safety: "cyberPolicy" }, first: compactionRefusedText, second: stoppedText },
    {
      name: "a safety block at the end",
      control: { safety: "cyberPolicy", onlyCompleted: true },
      first: compactionRefusedText,
      second: stoppedText,
    },
    {
      name: "a stopped chat",
      control: { safety: "misalignmentPolicyViolation" },
      first: chatStoppedText,
      second: chatStoppedText,
    },
  ];
  for (const [index, refusal] of refusals.entries()) {
    await writeFile(controlPath, JSON.stringify({ ...refusal.control, compactionRefused: true, usedTokens: 90_000 }));
    const eventsBefore = events.length;
    const agent = await runCauseEffect(
      agents.createAgent({
        name: `Refused compaction ${index + 1}`,
        description: "Checks a chat that ChatGPT refuses to compact.",
        avatarSeed: `refused-compaction-${index}`,
        avatarHue: null,
        initialMessage: "First message.",
      }),
    );
    const notices = () =>
      events
        .slice(eventsBefore)
        .filter((event) => event.agentId === agent.id)
        .map((event) => event.message);
    const refusedCompaction: RefusedCompactionReport = {
      name: refusal.name,
      shownErrors: [],
      deliveryStatuses: [],
      sessions: [],
    };
    report.refusedCompactions.push(refusedCompaction);
    const snapshot = async (count: number) => {
      await waitFor(`notice ${count} of a refused compaction`, () => notices().length >= count);
      refusedCompaction.shownErrors.push(notices());
      refusedCompaction.sessions.push(store.activeProviderSession(agent.id)?.externalSessionId ?? null);
    };
    await snapshot(1);
    await writeFile(controlPath, JSON.stringify({ ...refusal.control, compactionRefused: true, usedTokens: 97_000 }));
    for (const text of ["Second message.", "Third message."]) {
      const receipt = await runCauseEffect(agents.sendMessage({ agentId: agent.id, text }));
      const deliveryId = receipt.deliveries[0]?.id;
      assert.ok(deliveryId, `${text} no delivery`);
      refusedCompaction.deliveryStatuses.push(
        await waitFor(`the end of: ${text}`, () => settled(mailbox.getDelivery(deliveryId)?.delivery.status)),
      );
      await snapshot(2);
    }
    assert.deepEqual(refusedCompaction.shownErrors[0], [refusal.first], `${refusal.name}: the first notice`);
    assert.deepEqual(
      refusedCompaction.shownErrors.at(-1),
      [refusal.first, refusal.second],
      `${refusal.name}: the second notice`,
    );
    assert.deepEqual(refusedCompaction.deliveryStatuses, ["completed", "completed"], `${refusal.name}: the messages`);
    assert.equal(new Set(refusedCompaction.sessions).size, 1, `${refusal.name}: the session changed`);
  }
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
