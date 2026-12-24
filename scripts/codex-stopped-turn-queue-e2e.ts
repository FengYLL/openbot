import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentTask } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { getRecord, getString, isRecord } from "../src/backend/protocol";
import { completeLines } from "./complete-lines";

const OUT = resolve(import.meta.dirname, "../.openbot-build/codex-stopped-turn-queue-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-stopped-turn-queue-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const logPath = join(root, "protocol.jsonl");
const controlPath = join(root, "control.json");
const fakeCodex = join(root, "codex");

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
  process.stdout.write("codex-cli 0.178.0\\n");
  process.exit(0);
}
const log = (entry) => fs.appendFileSync(process.env.OPENBOT_FAKE_CODEX_LOG, JSON.stringify(entry) + "\\n");
const control = () => JSON.parse(fs.readFileSync(process.env.OPENBOT_FAKE_CODEX_CONTROL, "utf8"));
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
let items = 0;
const held = new Map();
const toolTurns = new Map();
let lateSent = 0;
process.stdout.on("error", (error) => { if (error.code === "EPIPE") process.exit(0); throw error; });
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const textOf = (input) => (input || []).filter((part) => part.type === "text").map((part) => part.text).join("\\n");
const finishTurn = (threadId, turnId, text, status) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text, phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status } } });
};
setInterval(() => {
  const late = control().late ?? 0;
  if (late <= lateSent) return;
  lateSent = late;
  for (const [turnId, turn] of held) {
    if (turn.mode !== "ignoresStop" || !turn.stopped) continue;
    held.delete(turnId);
    write({ method: "turn/completed", params: { threadId: turn.threadId, turn: { id: turnId, status: "interrupted" } } });
  }
}, 50).unref();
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
    case "thread/start":
    case "thread/resume": {
      const threadId = message.method === "thread/start" ? "thread-" + process.pid + "-" + (++threads) : params.threadId;
      return write({ id: message.id, result: { thread: { id: threadId, turns: [] } } });
    }
    case "thread/backgroundTerminals/list": {
      const data = [...held.values()].some((turn) => turn.threadId === params.threadId && turn.command)
        ? [{ itemId: "command-1", processId: "2026" }] : [];
      return write({ id: message.id, result: { data } });
    }
    case "thread/backgroundTerminals/terminate": return write({ id: message.id, result: {} });
    case "turn/steer": return write({ id: message.id, result: { turnId: params.expectedTurnId } });
    case "thread/name/set": return write({ id: message.id, result: {} });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + process.pid + "-" + (++turns);
      const threadId = params.threadId;
      const text = textOf(params.input);
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
      const item = { type: "userMessage", id: "user-" + (++items), content: params.input };
      write({ method: "item/started", params: { threadId, turnId, item } });
      write({ method: "item/completed", params: { threadId, turnId, item } });
      const call = text.match(/<<CALL (.*?)>>/);
      if (call) {
        const { tool, arguments: args } = JSON.parse(call[1]);
        const id = "tool-" + turnId;
        toolTurns.set(id, { threadId, turnId });
        write({ id, method: "item/tool/call", params: { threadId, turnId, callId: id, namespace: "openbot", tool, arguments: args } });
        return;
      }
      const mode = text.includes("Check the mix levels.") ? "answers" : text.includes("Render the video.") ? "busy" : text.includes("Make the audio.") ? "ignoresStop" : "answers";
      if (mode === "answers") {
        setTimeout(() => finishTurn(threadId, turnId, "Answered: " + text.split("\\n").pop(), "completed"), 30);
        return;
      }
      const command = text.includes("Wait for a command.");
      held.set(turnId, { threadId, mode, stopped: false, command });
      if (command) {
        const item = { type: "commandExecution", id: "command-1", source: "unifiedExecStartup", processId: "2026", command: "sleep 60", status: "inProgress" };
        write({ method: "item/started", params: { threadId, turnId, item } });
      }
      return;
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      const turn = held.get(params.turnId);
      if (!turn) return;
      if (turn.mode === "ignoresStop") {
        turn.stopped = true;
        return;
      }
      held.delete(params.turnId);
      return finishTurn(params.threadId, params.turnId, "Stopped.", "interrupted");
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
      log({ method: message.method ?? null, id: message.id ?? null, params: message.params ?? null });
      if (message.method && message.id !== undefined) answer(message);
      const toolTurn = message.method ? undefined : toolTurns.get(message.id);
      if (toolTurn) {
        log({ toolResult: message.result });
        finishTurn(toolTurn.threadId, toolTurn.turnId, "Looked it up.", "completed");
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

type Ending = "render-ends" | "late-turn-end";

interface CaseReport {
  ending: Ending;
  stoppedTurnId: string;
  holdWhileBlocked: unknown;
  queuedWhileBlocked: string | undefined;
  renderStillWorking: boolean;
  queuedStartedMs: number | null;
  holdAfter: unknown;
  replacedCodex: boolean;
  passed: boolean;
}

interface RoutineReport {
  holdWhileBlocked: unknown;
  ranInOwnThread: boolean;
  startedMs: number | null;
  renderStillWorking: boolean;
  passed: boolean;
}

interface HistoryArguments {
  taskId?: string;
  query?: string;
  messageId?: unknown;
  offset?: unknown;
}

interface UnstartedThreadsReport {
  waiting: unknown;
  stopped: string[];
  restored: string[];
  followUp: string[];
  passed: boolean;
}

const report: {
  unstartedThreads?: UnstartedThreadsReport;
  stopDuringSteerMs?: number;
  cases: CaseReport[];
  routineRun?: RoutineReport;
  passed: boolean;
  error?: string;
} = {
  cases: [],
  passed: false,
};

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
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

async function waitFor<T>(
  label: string,
  read: () => T | null | undefined | false | Promise<T | null | undefined | false>,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function loggedRequests(method: string) {
  return completeLines(readFileSync(logPath, "utf8"))
    .filter(Boolean)
    .map((line): unknown => JSON.parse(line))
    .filter((entry) => isRecord(entry) && getString(entry, "method") === method);
}

function codexStarts(): number {
  return loggedRequests("initialize").length;
}

function startedThreads(): string[] {
  return loggedRequests("turn/start").flatMap((entry) => {
    const threadId = getString(getRecord(entry, "params"), "threadId");
    return threadId ? [threadId] : [];
  });
}

let late = 0;
await writeFile(controlPath, JSON.stringify({ late }));
await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
  busyMessageMode: () => "queue",
});

const STOPPED_TURN_SLACK_MS = 4_000;
const NOTICE = "The agent stopped.";

async function checkUnstartedThreads(): Promise<void> {
  const agent = await runCauseEffect(
    agents.createAgent({
      name: "Threads",
      description: "Runs many threads.",
      avatarSeed: "threads",
      avatarHue: null,
      initialMessage: "Check the mix levels.",
    }),
  );
  const agentId = agent.id;
  await waitFor("threads: the main chat is idle", async () => {
    const chat = await runCauseEffect(agents.readConversation(agentId));
    return !chat.activeTurnId && chat.messages.some((message) => message.author === "assistant");
  });
  const sender = { id: "member-1", name: "Robin" };
  const start = (text: string) => runCauseEffect(agents.startTask({ agentId, text }, sender));
  const state = (taskId: string) => agents.listTasks(agentId).tasks.find((task) => task.id === taskId);
  const userRows = (taskId: string) =>
    agents.readTask(agentId, taskId).messages.filter((message) => message.author === "user");
  const texts = (taskId: string) => agents.readTask(agentId, taskId).messages.map((message) => message.text);
  const storedTexts = (threadId: string) =>
    database.readLatestConversation(agentId, threadId).messages.map((message) => message.text);
  const callTool = async (tool: "history_read" | "history_search", args: HistoryArguments) => {
    const results = () =>
      completeLines(readFileSync(logPath, "utf8"))
        .filter(Boolean)
        .map((line): unknown => JSON.parse(line))
        .flatMap((entry) => (isRecord(entry) && isRecord(entry.toolResult) ? [entry.toolResult] : []));
    const before = results().length;
    await runCauseEffect(
      agents.sendMessage({ agentId, text: `<<CALL ${JSON.stringify({ tool, arguments: args })}>>` }),
    );
    const result = await waitFor(`threads: ${tool}`, () => results()[before]);
    const [item] = Array.isArray(result.contentItems) ? result.contentItems : [];
    const parsed = JSON.parse(getString(item, "text") ?? "null");
    assert.ok(isRecord(parsed), `${tool} gave no result`);
    return parsed;
  };
  const list = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);

  const running: AgentTask[] = [];
  for (let index = 0; index < 4; index += 1) running.push(await start(`Render the video. Job ${index}.`));
  await waitFor("threads: four threads run", () => running.every((task) => state(task.id)?.activeTurnId));
  const long = `Zirconium plan. ${"A long message that the user wrote. ".repeat(90)}End.`;
  const stopped = await start(long);
  const archived = await start("First archived request.");
  await runCauseEffect(agents.sendMessage({ agentId, taskId: archived.id, text: "Second archived request." }, sender));
  const trashed = await start("Request that the user deletes.");
  assert.equal(state(stopped.id)?.state, "queued");

  const read = await callTool("history_read", { taskId: stopped.id });
  const [waiting] = list(read.waiting);
  assert.equal(list(read.messages).length, 0);
  assert.ok(waiting && getString(waiting, "text")?.startsWith("Zirconium plan."), "The waiting message is not shown.");
  assert.equal(waiting.totalCharacters, long.length);
  const rest = await callTool("history_read", {
    taskId: stopped.id,
    messageId: waiting.messageId,
    offset: waiting.nextOffset,
  });
  assert.ok(getString(list(rest.waiting)[0], "text")?.endsWith("End."), "The rest of a long message is not shown.");
  const found = await callTool("history_search", { query: "zirconium", taskId: stopped.id });
  assert.equal(list(found.waiting).length, 1, "A search of the thread does not find the waiting message.");
  const foundInAll = await callTool("history_search", { query: "second archived" });
  assert.equal(list(foundInAll.waiting)[0]?.taskId, archived.id, "A search of all chats misses the waiting message.");
  const threads = list((await callTool("history_search", {})).threads);
  assert.equal(threads.find((thread) => thread.taskId === archived.id)?.waitingMessages, 2);

  await runCauseEffect(agents.stopTask({ agentId, taskId: stopped.id }));
  assert.deepEqual(texts(stopped.id), [long, NOTICE], "Stop lost the waiting message.");
  assert.deepEqual(storedTexts(stopped.threadId), [long, NOTICE], "The stopped message is not saved.");
  assert.equal(userRows(stopped.id)[0]?.delivery?.status, "interrupted");
  assert.equal(userRows(stopped.id)[0]?.senderMember?.id, sender.id, "The stopped message lost its sender.");
  assert.equal(state(stopped.id)?.state, "idle");

  await runCauseEffect(agents.closeTask({ agentId, taskId: archived.id }));
  assert.equal(state(archived.id)?.state, "closed");
  agents.reopenTask({ agentId, taskId: archived.id });
  const kept = ["First archived request.", "Second archived request.", NOTICE];
  assert.deepEqual(texts(archived.id), kept, "Archive lost a waiting message.");

  const deleted = await start("Request in a thread that the user deletes.");
  await runCauseEffect(agents.deleteTask({ agentId, taskId: deleted.id }));
  assert.equal(state(deleted.id), undefined);
  assert.deepEqual(storedTexts(deleted.threadId), [], "A deleted thread kept its waiting message.");

  const queuedId = state(trashed.id)?.queuedMessages[0]?.deliveryId;
  assert.ok(queuedId);
  await runCauseEffect(agents.cancelQueuedMessage(agentId, queuedId));
  assert.deepEqual(texts(trashed.id), [], "A deleted queued message shows in the thread.");

  const [first] = running;
  assert.ok(first);
  await runCauseEffect(agents.sendMessage({ agentId, taskId: first.id, text: "Follow-up request." }, sender));
  for (const task of running) await runCauseEffect(agents.stopTask({ agentId, taskId: task.id }));
  await waitFor("threads: the running threads stop", () => running.every((task) => state(task.id)?.state === "idle"));
  const followUp = texts(first.id);
  assert.equal(followUp.filter((text) => text === "Follow-up request.").length, 1, "Stop lost the follow-up.");
  assert.ok(followUp.indexOf("Follow-up request.") > followUp.indexOf("Render the video. Job 0."));

  const startsBefore = loggedRequests("turn/start").length;
  const after = await callTool("history_read", { taskId: archived.id });
  assert.deepEqual(
    list(after.messages).map((message) => [message.text, message.status]),
    [
      [NOTICE, undefined],
      ["Second archived request.", "notStarted"],
      ["First archived request.", "notStarted"],
    ],
  );
  assert.equal(loggedRequests("turn/start").length, startsBefore + 1, "A stopped message ran after Restore.");
  assert.deepEqual(texts(archived.id), kept);

  await runCauseEffect(agents.sendMessage({ agentId, taskId: archived.id, text: "Check the mix levels." }, sender));
  await waitFor("threads: the restored thread answers", () => state(archived.id)?.outcome === "completed");
  const prompt = JSON.stringify(loggedRequests("turn/start").at(-1));
  assert.ok(prompt.includes("First archived request."), "The agent does not know the stopped message.");
  assert.equal(prompt.split("This message was stopped before you got it.").length - 1, 2);

  report.unstartedThreads = {
    waiting: { totalCharacters: waiting.totalCharacters, nextOffset: waiting.nextOffset },
    stopped: texts(stopped.id).map((text) => text.slice(0, 40)),
    restored: texts(archived.id),
    followUp,
    passed: true,
  };
}
const activeTurn = async (agentId: string) => (await runCauseEffect(agents.readConversation(agentId))).activeTurnId;

try {
  await runCauseEffect(agents.initialize());
  for (const ending of ["render-ends", "late-turn-end"] as const) {
    const renderer = await runCauseEffect(
      agents.createAgent({
        name: `Renderer ${ending}`,
        description: "Runs a long render job.",
        avatarSeed: `renderer-${ending}`,
        avatarHue: null,
        initialMessage: "Render the video.",
      }),
    );
    const renderTurn = await waitFor(`${ending}: render turn`, () => activeTurn(renderer.id));
    const audio = await runCauseEffect(
      agents.createAgent({
        name: `Audio ${ending}`,
        description: "Makes the audio.",
        avatarSeed: `audio-${ending}`,
        avatarHue: null,
        initialMessage: "Make the audio.",
      }),
    );
    const stoppedTurnId = await waitFor(`${ending}: audio turn`, () => activeTurn(audio.id));
    const receipt = await runCauseEffect(agents.sendMessage({ agentId: audio.id, text: `Queued request ${ending}.` }));
    const queuedId = receipt.deliveries[0]?.id;
    assert(queuedId, `${ending}: the queued message has no delivery`);
    const startsBefore = codexStarts();
    await runCauseEffect(agents.interrupt(audio.id, stoppedTurnId));
    await waitFor(`${ending}: the stopped turn ends in OpenBot`, async () => (await activeTurn(audio.id)) === null);
    const blocked = await waitFor(`${ending}: the queue shows the hold`, () => agents.listQueue(audio.id).hold, 15_000);
    await new Promise((done) => setTimeout(done, 12_000));
    const blockedQueue = agents.listQueue(audio.id);
    const result: CaseReport = {
      ending,
      stoppedTurnId,
      holdWhileBlocked: blockedQueue.hold ?? null,
      queuedWhileBlocked: blockedQueue.deliveries.find((delivery) => delivery.id === queuedId)?.status,
      renderStillWorking: (await activeTurn(renderer.id)) === renderTurn,
      queuedStartedMs: null,
      holdAfter: null,
      replacedCodex: false,
      passed: false,
    };
    report.cases.push(result);
    assert.deepEqual(blocked, { reason: "provider-restart", provider: "codex" }, `${ending}: wrong hold`);
    assert.deepEqual(result.holdWhileBlocked, blocked, `${ending}: the hold went away while blocked`);
    assert.equal(result.queuedWhileBlocked, "queued", `${ending}: the message did not wait`);
    assert.ok(result.renderStillWorking, `${ending}: the render job stopped`);
    const freedAt = Date.now();
    if (ending === "render-ends") {
      await runCauseEffect(agents.interrupt(renderer.id, renderTurn));
    } else {
      late += 1;
      await writeFile(controlPath, JSON.stringify({ late }));
    }
    await waitFor(
      `${ending}: the queued message runs`,
      () => agents.listQueue(audio.id).deliveries.find((delivery) => delivery.id === queuedId)?.status === "completed",
      20_000,
    );
    result.queuedStartedMs = Date.now() - freedAt;
    result.holdAfter = agents.listQueue(audio.id).hold ?? null;
    result.replacedCodex = codexStarts() > startsBefore;
    const audioThread = store.activeProviderSession(audio.id)?.externalSessionId;
    assert.equal(result.holdAfter, null, `${ending}: the hold stays`);
    assert.ok(audioThread && startedThreads().at(-1) === audioThread, `${ending}: the agent lost its thread`);
    if (ending === "late-turn-end") {
      assert.equal(result.replacedCodex, false, `${ending}: Codex restarted while the render ran`);
      assert.equal(await activeTurn(renderer.id), renderTurn, `${ending}: the render job stopped`);
      await runCauseEffect(agents.interrupt(renderer.id, renderTurn));
    }
    result.passed = true;
  }
  const renderer = await runCauseEffect(
    agents.createAgent({
      name: "Renderer routine",
      description: "Runs a long render job.",
      avatarSeed: "renderer-routine",
      avatarHue: null,
      initialMessage: "Render the video.",
    }),
  );
  const renderTurn = await waitFor("routine: render turn", () => activeTurn(renderer.id));
  const audio = await runCauseEffect(
    agents.createAgent({
      name: "Audio routine",
      description: "Makes the audio.",
      avatarSeed: "audio-routine",
      avatarHue: null,
      initialMessage: "Make the audio.",
    }),
  );
  const stoppedTurnId = await waitFor("routine: audio turn", () => activeTurn(audio.id));
  const audioThread = store.activeProviderSession(audio.id)?.externalSessionId;
  assert.ok(audioThread, "routine: the agent has no thread");
  await runCauseEffect(agents.interrupt(audio.id, stoppedTurnId));
  await waitFor("routine: the stopped turn ends in OpenBot", async () => (await activeTurn(audio.id)) === null);
  const routine = agents.createRoutine({
    agentId: audio.id,
    name: "Mix check",
    instruction: "Check the mix levels.",
    active: false,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
    runIn: "chat",
  });
  const routineRun: RoutineReport = {
    holdWhileBlocked: null,
    ranInOwnThread: false,
    startedMs: null,
    renderStillWorking: false,
    passed: false,
  };
  report.routineRun = routineRun;
  const queuedAt = Date.now();
  const run = await runCauseEffect(agents.testRoutine({ agentId: audio.id, routineId: routine.id }));
  const runId = run.deliveryId;
  assert.ok(runId, "routine: the run has no delivery");
  routineRun.holdWhileBlocked = agents.listQueue(audio.id).hold ?? null;
  await waitFor(
    "routine: the run ends while the chat is blocked",
    () => mailbox.getDelivery(runId)?.delivery.status === "completed",
    STOPPED_TURN_SLACK_MS,
  );
  routineRun.startedMs = Date.now() - queuedAt;
  routineRun.ranInOwnThread = startedThreads().at(-1) !== audioThread;
  routineRun.renderStillWorking = (await activeTurn(renderer.id)) === renderTurn;
  assert.equal(routineRun.holdWhileBlocked, null, "routine: the run shows the stopped-turn hold");
  assert.ok(routineRun.ranInOwnThread, "routine: the run used the blocked thread");
  assert.ok(routineRun.renderStillWorking, "routine: the render job stopped");
  await runCauseEffect(agents.interrupt(renderer.id, renderTurn));
  routineRun.passed = true;
  await checkUnstartedThreads();
  const waiting = await runCauseEffect(
    agents.createAgent({
      name: "Command",
      description: "Runs a command.",
      avatarSeed: "command",
      avatarHue: null,
      initialMessage: "Make the audio. Wait for a command.",
    }),
  );
  const turn = await waitFor("the command turn", () => activeTurn(waiting.id));
  const pending = await runCauseEffect(agents.sendMessage({ agentId: waiting.id, text: "Check the command." }));
  const deliveryId = pending.deliveries[0]?.id;
  assert.ok(deliveryId);
  await runCauseEffect(agents.steerQueuedMessage({ agentId: waiting.id, deliveryId, expectedTurnId: turn }));
  const interrupted = () =>
    loggedRequests("turn/interrupt").filter((entry) => getString(getRecord(entry, "params"), "turnId") === turn).length;
  await waitFor("the command interrupt", () => interrupted() > 0);
  const started = Date.now();
  await runCauseEffect(agents.interrupt(waiting.id, turn));
  await waitFor("Stop during a message", async () => (await activeTurn(waiting.id)) === null);
  report.stopDuringSteerMs = Date.now() - started;
  assert.ok(report.stopDuringSteerMs < 10_000 + STOPPED_TURN_SLACK_MS, "Stop waited for two interrupt deadlines.");
  assert.equal(interrupted(), 1);
  assert.equal(
    loggedRequests("thread/backgroundTerminals/terminate").filter(
      (entry) => getString(getRecord(entry, "params"), "processId") === "2026",
    ).length,
    1,
  );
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
