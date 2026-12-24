import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { completeLines } from "./complete-lines";

const OUT = resolve(import.meta.dirname, "../.openbot-build/codex-idle-thread-release-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-codex-idle-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const logPath = join(root, "protocol.jsonl");
const controlPath = join(root, "control.json");
const fakeCodex = join(root, "codex");
const defaultHome = join(home, ".codex");

process.env.HOME = home;
process.env.CODEX_HOME = defaultHome;
process.env.OPENBOT_CODEX_PATH = fakeCodex;
process.env.OPENBOT_FAKE_CODEX_LOG = logPath;
process.env.OPENBOT_FAKE_CODEX_CONTROL = controlPath;
mkdirSync(defaultHome, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.163.0\\n");
  process.exit(0);
}
const codexHome = process.env.CODEX_HOME;
const rolloutsPath = path.join(codexHome, "fake-rollouts.json");
const rollouts = () => { try { return JSON.parse(fs.readFileSync(rolloutsPath, "utf8")); } catch { return []; } };
const hasRollout = (threadId) => rollouts().some((turn) => turn.threadId === threadId);
const control = () => { try { return JSON.parse(fs.readFileSync(process.env.OPENBOT_FAKE_CODEX_CONTROL, "utf8")); } catch { return {}; } };
const log = (entry) => fs.appendFileSync(process.env.OPENBOT_FAKE_CODEX_LOG, JSON.stringify({ pid: process.pid, ...entry }) + "\\n");
log({ start: true });
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
const loaded = new Set();
const efforts = new Map();
const models = new Map();
const openEffort = (threadId, params) => {
  if (loaded.has(threadId) || (control().keepsLoaded && models.has(threadId))) return;
  efforts.set(threadId, params.config?.model_reasoning_effort ?? null);
  models.set(threadId, params.model);
};
const settings = (threadId) => ({ model: models.get(threadId), reasoningEffort: efforts.get(threadId) ?? null });
const archivedPath = path.join(codexHome, "fake-archived.json");
const archived = () => { try { return new Set(JSON.parse(fs.readFileSync(archivedPath, "utf8"))); } catch { return new Set(); } };
const saveArchived = (threads) => fs.writeFileSync(archivedPath, JSON.stringify([...threads]));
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
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-5.5", displayName: "GPT-5.5" }, { model: "local-plain", defaultReasoningEffort: "none", supportedReasoningEfforts: [] }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": {
      const id = "thread-" + process.pid + "-" + (++threads);
      openEffort(id, params);
      loaded.add(id);
      return write({ id: message.id, result: { thread: { id, turns: [] } } });
    }
    case "thread/realtime/start": {
      const threadId = params.threadId;
      write({ id: message.id, result: {} });
      write({ method: "thread/realtime/sdp", params: { threadId, sdp: "answer" } });
      return write({ method: "thread/realtime/transcript/delta", params: { threadId, role: "user", delta: "Where is" } });
    }
    case "thread/realtime/stop": return write({ id: message.id, result: {} });
    case "thread/resume":
      if (control().heldThread === params.threadId)
        return write({ id: message.id, error: { code: -32600, message: "thread " + params.threadId + " already has an active writer" } });
      if (archived().has(params.threadId))
        return write({ id: message.id, error: { code: -32600, message: "session " + params.threadId + " is archived. Run codex unarchive first." } });
      if (!loaded.has(params.threadId) && !hasRollout(params.threadId))
        return write({ id: message.id, error: { code: -32600, message: "no rollout found for thread id " + params.threadId } });
      openEffort(params.threadId, params);
      if (control().refuseResume) return write({ id: message.id, error: { code: -32603, message: "The resume failed." } });
      loaded.add(params.threadId);
      return write({ id: message.id, result: { ...settings(params.threadId), thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe":
      if (control().exitOnRelease === params.threadId) process.exit(1);
      loaded.delete(params.threadId);
      return write({ id: message.id, result: { status: "unsubscribed" } });
    case "thread/unarchive": {
      const threads = archived();
      threads.delete(params.threadId);
      saveArchived(threads);
      return write({ id: message.id, result: {} });
    }
    case "thread/archive":
      if (control().otherWriter || control().heldThread === params.threadId)
        return write({ id: message.id, error: { code: -32600, message: "thread " + params.threadId + " already has an active writer" } });
      loaded.delete(params.threadId);
      saveArchived(archived().add(params.threadId));
      return setTimeout(() => {
        write({ id: message.id, result: {} });
        log({ answered: message.method, threadId: params.threadId });
      }, 200);
    case "thread/backgroundTerminals/list": {
      const send = () => {
        if (control().holdList) return setTimeout(send, 25);
        const data = control().terminals ? [{ itemId: "item-1", processId: "1", command: "npm run dev", cwd: "/" }] : [];
        write({ id: message.id, result: { data, nextCursor: null } });
        log({ answered: message.method, threadId: params.threadId });
      };
      return send();
    }
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/turns/list": {
      const last = rollouts().findLast((turn) => turn.threadId === params.threadId);
      return write({ id: message.id, result: { data: last ? [{ id: last.turnId, startedAt: last.startedAt, items: [] }] : [], nextCursor: null } });
    }
    case "turn/start": {
      if (!loaded.has(params.threadId))
        return write({ id: message.id, error: { code: -32600, message: "thread not found: " + params.threadId } });
      if (params.effort) efforts.set(params.threadId, params.effort);
      if (params.model) models.set(params.threadId, params.model);
      log({ served: params.model, effort: efforts.get(params.threadId) ?? null, threadId: params.threadId });
      const turnId = "turn-" + process.pid + "-" + (++turns);
      if (JSON.stringify(params.input).includes("earlier runs and messages in this routine thread")) log({ earlierRuns: true, threadId: params.threadId });
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      if (control().subagent) {
        const child = "child-of-" + params.threadId;
        const item = { type: "subAgentActivity", id: "spawn-" + turnId, agentThreadId: child, kind: "started" };
        write({ method: "item/completed", params: { threadId: params.threadId, turnId, item } });
        write({ method: "turn/started", params: { threadId: child, turn: { id: "child-" + turnId } } });
        const endChild = () => {
          if (control().subagent) return setTimeout(endChild, 25);
          write({ method: "turn/completed", params: { threadId: child, turn: { id: "child-" + turnId, status: "completed" } } });
          log({ sent: "turn/completed", threadId: child });
        };
        setTimeout(endChild, 25);
      }
      const complete = () => {
        if (control().holdTurns) return setTimeout(complete, 25);
        fs.writeFileSync(rolloutsPath, JSON.stringify([...rollouts(), { threadId: params.threadId, turnId, startedAt: Math.floor(Date.now() / 1000) }]));
        if (control().usage) {
          const tokens = { totalTokens: 21000, inputTokens: 20000, cachedInputTokens: 0, outputTokens: 1000, reasoningOutputTokens: 0 };
          write({ method: "thread/tokenUsage/updated", params: { threadId: params.threadId, turnId, tokenUsage: { total: tokens, last: tokens, modelContextWindow: 272000 } } });
        }
        const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
        write({ method: "item/completed", params: { threadId: params.threadId, turnId, item } });
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
        log({ sent: "turn/completed", threadId: params.threadId });
      };
      setTimeout(complete, 50);
      return;
    }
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
      log({ method: message.method ?? null, threadId: (message.params || {}).threadId ?? null });
      if (message.method && message.id !== undefined) answer(message);
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface ProtocolLine {
  pid: number;
  start?: boolean;
  method?: string | null;
  threadId?: string | null;
  answered?: string;
  sent?: string;
  earlierRuns?: boolean;
  served?: string;
  effort?: string | null;
}

interface ResumedTurn {
  sameSession: boolean;
  resumedBeforeTurn: boolean;
  turnStarts: number;
  newThreads: number;
}

interface ServedEffort {
  model: string | undefined;
  effort: string | null | undefined;
  turn: ResumedTurn;
}

interface Report {
  passed: boolean;
  fixedEffort?: {
    before: ServedEffort;
    withTerminal: ServedEffort;
    keptLoaded: ServedEffort;
    refusedTurns: number;
    moved: ServedEffort;
    next: ServedEffort;
    back: ServedEffort;
  };
  timeout?: { thread: string; released: boolean; next: ResumedTurn };
  backgroundTerminal?: { thread: string; checksWhileHeld: number; releasedWhileHeld: boolean; releasedAfter: boolean };
  race?: { thread: string; turnResumed: boolean; releasedAfterTurnEnd: boolean };
  voice?: { resumedWhileSpeaking: boolean; turnsBeforeHangup: number; reusedAfterHangup: boolean };
  transcribedVoice?: { resumes: number; turnsWhilePreparing: number; next: ResumedTurn };
  refreshedVoice?: { resumes: number; turnsWhilePreparing: number; next: ResumedTurn };
  limit?: {
    older: string;
    newer: string;
    olderReleasedAtOnce: boolean;
    newerKept: boolean;
    olderNext: ResumedTurn;
    newerReleasedAfterOlderTurn: boolean;
  };
  delete?: { thread: string; archivedBeforeReturn: boolean; workspaceRemoved: boolean };
  archivedThreads?: {
    archivedWhileAgentWorks: boolean;
    keptWithTerminal: boolean;
    savedWithTerminal: boolean;
    archivedAfterTerminal: boolean;
    keptWithSubagent: boolean;
    archivedAfterSubagent: boolean;
    savedAfterCodexExit: boolean;
    restored: { sameSession: boolean; unarchived: boolean; archivedAgain: boolean };
    restoredAfterRefusedArchive: { sameSession: boolean; archivedAgain: boolean };
    archivedAfterCodexStart: boolean;
    restoredBeforeCodexStartKept: boolean;
    continuedInOtherAppKept: boolean;
    openThreadKept: boolean;
  };
  heldRoutine?: {
    ranInNewSession: boolean;
    gotEarlierRuns: boolean;
    oldChatArchivedWhenFree: boolean;
    continuedChatKept: boolean;
    nextRunKeptSession: boolean;
    typedReplyRefused: boolean;
    typedReplyKeptSession: boolean;
    freeRoutineKeptSession: boolean;
  };
  statusReads?: { threadsWithUsage: number; stoppedDuringReads: boolean; next: ResumedTurn };
  errors?: { agentId: string; code: string; message: string }[];
  error?: string;
}

const report: Report = { passed: false };
const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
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

function protocol(): ProtocolLine[] {
  try {
    return completeLines(readFileSync(logPath, "utf8"))
      .filter(Boolean)
      .map((line): ProtocolLine => JSON.parse(line));
  } catch {
    return [];
  }
}

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

const control = (value: {
  terminals?: boolean;
  holdList?: boolean;
  holdTurns?: boolean;
  otherWriter?: boolean;
  heldThread?: string;
  subagent?: boolean;
  exitOnRelease?: string;
  usage?: boolean;
  keepsLoaded?: boolean;
  refuseResume?: boolean;
}) => writeFileSync(controlPath, JSON.stringify(value));
const requested = (method: string, threadId: string, from = 0) =>
  protocol()
    .slice(from)
    .findIndex((line) => line.method === method && line.threadId === threadId);
const count = (method: string, threadId: string, from = 0) =>
  protocol()
    .slice(from)
    .filter((line) => line.method === method && line.threadId === threadId).length;

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });

async function startApp(
  codexIdleSessions: { releaseAfterMs: number; idleLimit: number },
  providerIdleRelease?: { afterMs: number; checkMs: number },
) {
  const database = new OpenBotDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: "codex",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
    codexIdleSessions,
    ...(providerIdleRelease ? { providerIdleRelease } : {}),
  });
  const errors: { agentId: string; code: string; message: string }[] = [];
  agents.on("event", (event) => {
    if (event.type === "error" && event.agentId)
      errors.push({ agentId: event.agentId, code: event.code ?? "", message: event.message });
  });
  return { database, store, agents, errors };
}

type App = Awaited<ReturnType<typeof startApp>>;

const idle = (app: App, agentId: string) =>
  !app.agents
    .listQueue(agentId)
    .deliveries.some((delivery) => ["queued", "starting", "running"].includes(delivery.status));

async function createAgent(app: App, name: string): Promise<{ agentId: string; thread: string }> {
  const agent = await runCauseEffect(
    app.agents.createAgent({
      name,
      description: "Checks the idle release of Codex sessions.",
      avatarSeed: name.toLowerCase(),
      avatarHue: null,
      initialMessage: "First message.",
    }),
  );
  const thread = await waitFor(`the first turn of ${name} to end`, () => {
    const session = app.store.activeProviderSession(agent.id)?.externalSessionId;
    return session && count("turn/start", session) > 0 && idle(app, agent.id) ? session : null;
  });
  return { agentId: agent.id, thread };
}

async function nextTurn(app: App, agentId: string, thread: string): Promise<ResumedTurn> {
  const from = protocol().length;
  await runCauseEffect(app.agents.sendMessage({ agentId, text: "Next message." }));
  await waitFor("the next turn to end", () => count("turn/start", thread, from) > 0 && idle(app, agentId));
  const resume = requested("thread/resume", thread, from);
  const turn = requested("turn/start", thread, from);
  return {
    sameSession: app.store.activeProviderSession(agentId)?.externalSessionId === thread,
    resumedBeforeTurn: resume >= 0 && resume < turn,
    turnStarts: count("turn/start", thread, from),
    newThreads: protocol()
      .slice(from)
      .filter((line) => line.method === "thread/start").length,
  };
}

async function moveToFixedEffort(): Promise<NonNullable<Report["fixedEffort"]>> {
  const { agentId, thread } = await createAgent(app, "Effort");
  const turn = async (): Promise<ServedEffort> => {
    const next = await nextTurn(app, agentId, thread);
    const served = protocol().findLast((line) => line.served !== undefined && line.threadId === thread);
    return { model: served?.served, effort: served?.effort, turn: next };
  };
  const use = (model: string, reasoningEffort?: "high") =>
    runCauseEffect(app.agents.updateAgent({ agentId, model, ...(reasoningEffort ? { reasoningEffort } : {}) }));
  await use("gpt-5.5", "high");
  const before = await turn();
  await use("local-plain");
  control({ terminals: true });
  const withTerminal = await turn();
  control({ keepsLoaded: true });
  const keptLoaded = await turn();
  control({ refuseResume: true });
  const refusedFrom = protocol().length;
  await runCauseEffect(app.agents.sendMessage({ agentId, text: "Message during the failure." }));
  await waitFor("the refused resume", () => count("thread/resume", thread, refusedFrom) > 0);
  await waitFor("the end of the refused message", () => idle(app, agentId));
  const refusedTurns = count("turn/start", thread, refusedFrom);
  app.errors.splice(0);
  control({});
  const moved = await turn();
  const next = await turn();
  await use("gpt-5.5", "high");
  return { before, withTerminal, keptLoaded, refusedTurns, moved, next, back: await turn() };
}

const servedAs = ({ model, effort, turn }: ServedEffort, expected: [string, string | null, boolean]) =>
  model === expected[0] &&
  effort === expected[1] &&
  turn.resumedBeforeTurn === expected[2] &&
  turn.sameSession &&
  turn.turnStarts === 1 &&
  turn.newThreads === 0;

const resumedCleanly = (turn: ResumedTurn) =>
  turn.sameSession && turn.resumedBeforeTurn && turn.turnStarts === 1 && turn.newThreads === 0;

function pendingArchives(): string[] {
  try {
    return Object.keys(JSON.parse(readFileSync(join(userData, "provider-archive-retries.json"), "utf8")));
  } catch {
    return [];
  }
}

function addRolloutTurn(threadId: string, startedAt: number): void {
  const path = join(defaultHome, "fake-rollouts.json");
  const turns = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify([...turns, { threadId, turnId: `added-${threadId}`, startedAt }]));
}

function codexRuns(): boolean {
  return protocol().some((line) => {
    if (!line.start) return false;
    try {
      process.kill(line.pid, 0);
      return true;
    } catch {
      return false;
    }
  });
}

async function archiveThreads(): Promise<NonNullable<Report["archivedThreads"]>> {
  const { agentId } = await createAgent(app, "Threads");
  const archives = (thread: string, from = 0) => count("thread/archive", thread, from);
  const finished = (taskId: string) =>
    app.agents.listTasks(agentId).tasks.some((task) => task.id === taskId && task.state === "idle" && task.outcome);
  const startThread = async (text: string) => {
    const task = await runCauseEffect(app.agents.startTask({ agentId, text, clientMessageId: crypto.randomUUID() }));
    await waitFor("the first turn of a thread", () => finished(task.id));
    const session = app.database.activeProviderSession(task.threadId, "codex");
    if (!session) throw new Error("The thread has no Codex session.");
    return { taskId: task.id, threadId: task.threadId, thread: session.externalSessionId };
  };
  type Thread = Awaited<ReturnType<typeof startThread>>;
  const close = ({ taskId }: Thread) => runCauseEffect(app.agents.closeTask({ agentId, taskId }));
  const restore = async ({ taskId, threadId, thread }: Thread) => {
    const from = protocol().length;
    app.agents.reopenTask({ agentId, taskId });
    await runCauseEffect(app.agents.sendMessage({ agentId, taskId, text: "Continue." }));
    await waitFor("the turn of a restored thread", () => count("turn/start", thread, from) > 0 && finished(taskId));
    await waitFor("the idle release of a restored thread", () => count("thread/unsubscribe", thread, from) > 0);
    return {
      sameSession: app.database.activeProviderSession(threadId, "codex")?.externalSessionId === thread,
      unarchived: count("thread/unarchive", thread, from) === 1,
      archivedAgain: archives(thread, from) > 0,
    };
  };

  const open = await startThread("Stay open.");
  const first = await startThread("First task.");
  control({ holdTurns: true });
  await runCauseEffect(app.agents.sendMessage({ agentId, text: "Long work." }));
  await waitFor("the long turn", () =>
    app.agents.listQueue(agentId).deliveries.some((delivery) => delivery.status === "running"),
  );
  await close(first);
  await waitFor("the archive during other work", () => archives(first.thread) === 1);
  const archivedWhileAgentWorks = !idle(app, agentId);
  control({});
  await waitFor("the long turn to end", () => idle(app, agentId));

  const terminal = await startThread("Start a server.");
  control({ terminals: true });
  const checksFrom = protocol().length;
  await close(terminal);
  await waitFor(
    "two terminal checks of the archived thread",
    () => count("thread/backgroundTerminals/list", terminal.thread, checksFrom) >= 2,
  );
  const keptWithTerminal = archives(terminal.thread) === 0;
  const savedWithTerminal = pendingArchives().includes(terminal.thread);
  control({});
  await waitFor("the archive after the terminal ended", () => archives(terminal.thread) === 1);
  await waitFor("the end of the saved archive", () => !pendingArchives().includes(terminal.thread));

  control({ subagent: true });
  const delegating = await startThread("Use a subagent.");
  const child = `child-of-${delegating.thread}`;
  await close(delegating);
  const mainFrom = protocol().length;
  const main = app.store.activeProviderSession(agentId)?.externalSessionId ?? "";
  await runCauseEffect(app.agents.sendMessage({ agentId, text: "Work after the archive." }));
  await waitFor("the later idle release of the main chat", () => count("thread/unsubscribe", main, mainFrom) > 0);
  const keptWithSubagent =
    archives(delegating.thread) === 0 && !protocol().some((line) => line.sent && line.threadId === child);
  control({});
  await waitFor("the archive after the subagent ended", () => archives(delegating.thread) === 1);

  const cut = await startThread("Archive while Codex stops.");
  control({ exitOnRelease: cut.thread });
  await close(cut);
  await waitFor("the release that stops Codex", () => count("thread/unsubscribe", cut.thread) === 1);
  await waitFor("the archive to stay saved", () => pendingArchives().includes(cut.thread));
  const savedAfterCodexExit = archives(cut.thread) === 0;
  control({});
  await waitFor("Codex to be ready after its exit", () => app.agents.getStatus().phase === "ready");
  await runCauseEffect(app.agents.sendMessage({ agentId, text: "Work after the exit." }));
  await waitFor("the archive after the Codex exit", () => archives(cut.thread) === 1);
  await waitFor("the end of the turn after the exit", () => idle(app, agentId));

  const restored = await restore(first);

  control({ otherWriter: true });
  const refusedFrom = protocol().length;
  await close(first);
  await waitFor("the refused archive", () => archives(first.thread, refusedFrom) === 1);
  await waitFor(
    "the last turn of the refused archive",
    () => count("thread/turns/list", first.thread, refusedFrom) > 0 && pendingArchives().includes(first.thread),
  );
  control({});
  const restoredAfterRefusedArchive = await restore(first);

  const later = await startThread("Archive later.");
  const kept = await startThread("Restore before Codex starts.");
  const continued = await startThread("Continue in another app.");
  addRolloutTurn(later.thread, Math.floor(Date.now() / 1000));
  await runCauseEffect(app.agents.stop());
  app.database.close();
  app = await startApp({ releaseAfterMs: 1_000, idleLimit: 1 }, { afterMs: 300, checkMs: 100 });
  await runCauseEffect(app.agents.initialize());
  await waitFor("Codex to be ready before its idle stop", () => app.agents.getStatus().phase === "ready");
  await waitFor("the idle stop of Codex", () => !codexRuns());
  const laterFrom = protocol().length;
  await close(later);
  await waitFor("the saved archive of a stopped Codex", () => pendingArchives().includes(later.thread));
  await close(continued);
  await waitFor("the saved archive of the continued chat", () => pendingArchives().includes(continued.thread));
  addRolloutTurn(continued.thread, Math.floor(Date.now() / 1000) + 60);
  await close(kept);
  await waitFor("the second saved archive", () => pendingArchives().includes(kept.thread));
  app.agents.reopenTask({ agentId, taskId: kept.taskId });
  await waitFor("the drop of the second saved archive", () => !pendingArchives().includes(kept.thread));
  await runCauseEffect(app.agents.sendMessage({ agentId, text: "Start Codex." }));
  await waitFor("the archive after the Codex start", () => archives(later.thread, laterFrom) === 1);
  await waitFor("the last turn to end", () => idle(app, agentId));
  await waitFor("the end of the saved archives", () => pendingArchives().length === 0);

  return {
    archivedWhileAgentWorks,
    keptWithTerminal,
    savedWithTerminal,
    archivedAfterTerminal: true,
    keptWithSubagent,
    archivedAfterSubagent: true,
    savedAfterCodexExit,
    restored,
    restoredAfterRefusedArchive,
    archivedAfterCodexStart: true,
    restoredBeforeCodexStartKept: archives(kept.thread) === 0,
    continuedInOtherAppKept: archives(continued.thread) === 0,
    openThreadKept: archives(open.thread) === 0 && count("thread/unsubscribe", open.thread) > 0,
  };
}

async function runHeldRoutine(): Promise<NonNullable<Report["heldRoutine"]>> {
  const { agentId } = await createAgent(app, "Routines");
  const create = (name: string) =>
    app.agents.createRoutine({
      agentId,
      name,
      instruction: `${name}: check and report.`,
      active: false,
      timezone: "UTC",
      schedule: { kind: "daily", time: "09:00" },
      runIn: "chat",
    }).id;
  const taskOf = (routineId: string) => {
    const task = app.agents.listTasks(agentId).tasks.find((entry) => entry.routineId === routineId);
    if (!task) throw new Error("The routine has no thread.");
    return task;
  };
  const sessionOf = (routineId: string) =>
    app.database.activeProviderSession(taskOf(routineId).threadId, "codex")?.externalSessionId ?? "";
  const run = async (routineId: string) => {
    const from = protocol().length;
    const { id } = await runCauseEffect(app.agents.testRoutine({ agentId, routineId }));
    const status = () => app.agents.listRoutineRuns({ agentId, routineId }).find((entry) => entry.id === id)?.status;
    await waitFor("the routine run to end", () => ["succeeded", "failed"].includes(status() ?? ""));
    const session = sessionOf(routineId);
    await waitFor("the release of the routine session", () =>
      ["thread/archive", "thread/unsubscribe"].some((method) => count(method, session, from) > 0),
    );
    return { status: status(), session, from };
  };

  const held = create("Harbor check");
  const first = await run(held);
  control({ heldThread: first.session });
  const second = await run(held);
  const third = await run(held);
  const archivesOf = ({ session }: { session: string }, from: number) => count("thread/archive", session, from);
  const savedWhileHeld = pendingArchives().includes(first.session) && archivesOf(first, second.from) > 0;
  control({});
  const freeFrom = protocol().length;
  await run(held);
  await waitFor("the archive of the old chat", () => !pendingArchives().includes(first.session));
  const oldChatArchivedWhenFree = savedWhileHeld && archivesOf(first, freeFrom) === 1;

  const continued = create("Buoy check");
  const continuedRun = await run(continued);
  addRolloutTurn(continuedRun.session, Math.floor(Date.now() / 1000));
  control({ heldThread: continuedRun.session });
  const replacing = await run(continued);
  control({});
  await run(continued);
  await waitFor("the end of the saved archive", () => !pendingArchives().includes(continuedRun.session));
  const continuedChatKept =
    replacing.session !== continuedRun.session && archivesOf(continuedRun, replacing.from) === 0;

  const typed = create("Pier check");
  const typedRun = await run(typed);
  control({ heldThread: typedRun.session });
  const { id: taskId } = taskOf(typed);
  app.agents.reopenTask({ agentId, taskId });
  const errorsFrom = app.errors.length;
  await runCauseEffect(app.agents.sendMessage({ agentId, taskId, text: "Continue." }));
  await waitFor("the refused reply", () => app.errors.length > errorsFrom);
  const refusals = app.errors.splice(errorsFrom);
  const typedReplyKeptSession = sessionOf(typed) === typedRun.session;
  control({});
  const free = await run(typed);

  return {
    ranInNewSession: second.status === "succeeded" && second.session !== first.session,
    gotEarlierRuns: protocol()
      .slice(second.from)
      .some((line) => line.earlierRuns && line.threadId === second.session),
    oldChatArchivedWhenFree,
    continuedChatKept,
    nextRunKeptSession: third.status === "succeeded" && third.session === second.session,
    typedReplyRefused:
      refusals.length === 1 && refusals.every(({ message }) => message.startsWith("Another Codex app has this chat")),
    typedReplyKeptSession,
    freeRoutineKeptSession: free.status === "succeeded" && free.session === typedRun.session,
  };
}

async function stopDuringStatusReads(): Promise<NonNullable<Report["statusReads"]>> {
  control({ usage: true });
  const { agentId, thread } = await createAgent(app, "Status");
  const task = await runCauseEffect(
    app.agents.startTask({ agentId, text: "Stay open.", clientMessageId: crypto.randomUUID() }),
  );
  await waitFor("the turn of the open thread", () =>
    app.agents.listTasks(agentId).tasks.some(({ id, state, outcome }) => id === task.id && state === "idle" && outcome),
  );
  const readThreadsWithUsage = () =>
    (app.agents.getRuntimeSnapshot().threadContextStates ?? []).filter(
      ({ threadId, usage }) => threadId === task.threadId && usage,
    ).length;
  const threadsWithUsage = readThreadsWithUsage();
  const stoppedDuringReads = await waitFor(
    "Codex to stop during the status reads",
    () => {
      readThreadsWithUsage();
      return !codexRuns();
    },
    10_000,
  ).catch(() => false);
  control({});
  return { threadsWithUsage, stoppedDuringReads, next: await nextTurn(app, agentId, thread) };
}

control({});
let app = await startApp({ releaseAfterMs: 300, idleLimit: 1 });
const errors: Report["errors"] = [];
try {
  await runCauseEffect(app.agents.initialize());
  await waitFor("Codex to be ready", () => app.agents.getStatus().phase === "ready");

  const timeout = await createAgent(app, "Timeout");
  await waitFor("the idle release of the first session", () => requested("thread/unsubscribe", timeout.thread) >= 0);
  report.timeout = {
    thread: timeout.thread,
    released: true,
    next: await nextTurn(app, timeout.agentId, timeout.thread),
  };

  control({ terminals: true });
  const terminal = await createAgent(app, "Terminal");
  await waitFor("two terminal checks", () => count("thread/backgroundTerminals/list", terminal.thread) >= 2);
  const releasedWhileHeld = requested("thread/unsubscribe", terminal.thread) >= 0;
  const checksWhileHeld = count("thread/backgroundTerminals/list", terminal.thread);
  control({});
  await waitFor("the release after the terminal ended", () => requested("thread/unsubscribe", terminal.thread) >= 0);
  report.backgroundTerminal = { thread: terminal.thread, checksWhileHeld, releasedWhileHeld, releasedAfter: true };

  const raceFrom = protocol().length;
  control({ holdList: true });
  const race = await createAgent(app, "Race");
  await waitFor(
    "the terminal check of the race session",
    () => count("thread/backgroundTerminals/list", race.thread, raceFrom) > 0,
  );
  control({ holdList: true, holdTurns: true });
  const messageFrom = protocol().length;
  await runCauseEffect(app.agents.sendMessage({ agentId: race.agentId, text: "Message during the release." }));
  await waitFor("the turn during the release", () => count("turn/start", race.thread, messageFrom) > 0);
  control({ holdTurns: true });
  await waitFor("the terminal answer", () =>
    protocol()
      .slice(raceFrom)
      .some((line) => line.answered === "thread/backgroundTerminals/list" && line.threadId === race.thread),
  );
  control({});
  await waitFor("the race turn to end", () => idle(app, race.agentId));
  await waitFor(
    "the release after the race turn",
    () => requested("thread/unsubscribe", race.thread, messageFrom) >= 0,
  );
  const turnEnd = protocol()
    .slice(messageFrom)
    .findIndex((line) => line.sent === "turn/completed" && line.threadId === race.thread);
  report.race = {
    thread: race.thread,
    turnResumed: requested("thread/resume", race.thread, messageFrom) >= 0,
    releasedAfterTurnEnd: turnEnd >= 0 && requested("thread/unsubscribe", race.thread, messageFrom) > turnEnd,
  };
  errors.push(...app.errors);

  await runCauseEffect(app.agents.stop());
  app.database.close();
  app = await startApp({ releaseAfterMs: 10 * 60_000, idleLimit: 1 });
  await runCauseEffect(app.agents.initialize());
  await waitFor("Codex to be ready again", () => app.agents.getStatus().phase === "ready");
  const older = { agentId: timeout.agentId, thread: timeout.thread };
  const newer = { agentId: terminal.agentId, thread: terminal.thread };
  const limitFrom = protocol().length;
  await nextTurn(app, older.agentId, older.thread);
  await runCauseEffect(app.agents.skillsChanged(older.agentId, "automatic"));
  await nextTurn(app, newer.agentId, newer.thread);
  await waitFor(
    "the release of the older idle session",
    () => requested("thread/unsubscribe", older.thread, limitFrom) >= 0,
  );
  const newerKept = requested("thread/unsubscribe", newer.thread, limitFrom) < 0;
  const olderNext = await nextTurn(app, older.agentId, older.thread);
  await waitFor(
    "the release of the session that is now older",
    () => requested("thread/unsubscribe", newer.thread, limitFrom) >= 0,
  );
  report.limit = {
    older: older.thread,
    newer: newer.thread,
    olderReleasedAtOnce: true,
    newerKept,
    olderNext,
    newerReleasedAfterOlderTurn: true,
  };

  const voiceFrom = protocol().length;
  const call = await runCauseEffect(app.agents.startLiveVoice({ agentId: newer.agentId, sdp: "offer" }, null));
  await waitFor(
    "the idle chat to resume during speech",
    () => requested("thread/resume", newer.thread, voiceFrom) >= 0,
  );
  await runCauseEffect(app.agents.stopLiveVoice(call.sessionId));
  const turnsBeforeHangup = count("turn/start", newer.thread, voiceFrom);
  const next = await nextTurn(app, newer.agentId, newer.thread);
  report.voice = {
    resumedWhileSpeaking: count("thread/resume", newer.thread, voiceFrom) === 1,
    turnsBeforeHangup,
    reusedAfterHangup: next.sameSession && next.turnStarts === 1 && next.newThreads === 0 && !next.resumedBeforeTurn,
  };

  await waitFor(
    "the first chat to become idle after the live voice call",
    () => requested("thread/unsubscribe", older.thread, voiceFrom) >= 0,
  );
  const prepareAndSpeak = async () => {
    const from = protocol().length;
    await runCauseEffect(app.agents.prepareVoiceAgent(older.agentId));
    await runCauseEffect(app.agents.prepareVoiceAgent(older.agentId));
    return {
      resumes: count("thread/resume", older.thread, from),
      turnsWhilePreparing: count("turn/start", older.thread, from),
      next: await nextTurn(app, older.agentId, older.thread),
    };
  };
  report.transcribedVoice = await prepareAndSpeak();
  app.agents.responseStyleChanged();
  report.refreshedVoice = await prepareAndSpeak();

  report.fixedEffort = await moveToFixedEffort();

  const deleted = await createAgent(app, "Delete");
  const workspace = app.store.list().find((agent) => agent.id === deleted.agentId)?.workspacePath ?? "";
  const deleteFrom = protocol().length;
  await runCauseEffect(app.agents.deleteAgent(deleted.agentId));
  report.delete = {
    thread: deleted.thread,
    archivedBeforeReturn: protocol()
      .slice(deleteFrom)
      .some((line) => line.answered === "thread/archive" && line.threadId === deleted.thread),
    workspaceRemoved: workspace !== "" && !existsSync(workspace),
  };
  errors.push(...app.errors);

  await runCauseEffect(app.agents.stop());
  app.database.close();
  app = await startApp({ releaseAfterMs: 1_000, idleLimit: 1 });
  await runCauseEffect(app.agents.initialize());
  await waitFor("Codex to be ready for the threads", () => app.agents.getStatus().phase === "ready");
  report.heldRoutine = await runHeldRoutine();
  report.archivedThreads = await archiveThreads();
  errors.push(...app.errors);

  await runCauseEffect(app.agents.stop());
  app.database.close();
  app = await startApp({ releaseAfterMs: 300, idleLimit: 1 }, { afterMs: 2_000, checkMs: 100 });
  await runCauseEffect(app.agents.initialize());
  await waitFor("Codex to be ready for the status reads", () => app.agents.getStatus().phase === "ready");
  report.statusReads = await stopDuringStatusReads();
  errors.push(...app.errors);
  report.errors = errors;

  report.passed =
    resumedCleanly(report.timeout.next) &&
    servedAs(report.fixedEffort.withTerminal, ["local-plain", "none", false]) &&
    servedAs(report.fixedEffort.keptLoaded, ["local-plain", "none", true]) &&
    report.fixedEffort.refusedTurns === 0 &&
    servedAs(report.fixedEffort.moved, ["local-plain", null, true]) &&
    servedAs(report.fixedEffort.next, ["local-plain", null, false]) &&
    report.fixedEffort.back.model === "gpt-5.5" &&
    !report.backgroundTerminal.releasedWhileHeld &&
    report.backgroundTerminal.checksWhileHeld >= 2 &&
    !report.race.turnResumed &&
    report.race.releasedAfterTurnEnd &&
    report.limit.newerKept &&
    resumedCleanly(report.limit.olderNext) &&
    report.voice.resumedWhileSpeaking &&
    report.voice.turnsBeforeHangup === 0 &&
    report.voice.reusedAfterHangup &&
    [report.transcribedVoice, report.refreshedVoice].every(
      (voice) =>
        voice.resumes === 1 &&
        voice.turnsWhilePreparing === 0 &&
        voice.next.sameSession &&
        voice.next.turnStarts === 1 &&
        voice.next.newThreads === 0 &&
        !voice.next.resumedBeforeTurn,
    ) &&
    report.delete.archivedBeforeReturn &&
    report.delete.workspaceRemoved &&
    report.archivedThreads.archivedWhileAgentWorks &&
    report.archivedThreads.keptWithTerminal &&
    report.archivedThreads.savedWithTerminal &&
    report.archivedThreads.archivedAfterTerminal &&
    report.archivedThreads.keptWithSubagent &&
    report.archivedThreads.archivedAfterSubagent &&
    report.archivedThreads.savedAfterCodexExit &&
    report.archivedThreads.restored.sameSession &&
    report.archivedThreads.restored.unarchived &&
    !report.archivedThreads.restored.archivedAgain &&
    report.archivedThreads.restoredAfterRefusedArchive.sameSession &&
    !report.archivedThreads.restoredAfterRefusedArchive.archivedAgain &&
    report.archivedThreads.archivedAfterCodexStart &&
    report.archivedThreads.restoredBeforeCodexStartKept &&
    report.archivedThreads.continuedInOtherAppKept &&
    report.archivedThreads.openThreadKept &&
    Object.values(report.heldRoutine).every(Boolean) &&
    report.statusReads.threadsWithUsage === 1 &&
    report.statusReads.stoppedDuringReads &&
    resumedCleanly(report.statusReads.next) &&
    errors.length === 0;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  report.errors = [...errors, ...app.errors];
} finally {
  await runCauseEffect(app.agents.stop()).catch(() => {});
  app.database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
}
