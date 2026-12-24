import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentEvent, type RoutineModelChoice } from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { AgentClient, AgentProvider, DiagnosticOrigin } from "../src/backend/agent-client";
import type { AppServerNotification, AppServerRequest, ResponseDecoder } from "../src/backend/protocol";
import { providerSync } from "../src/backend/provider-client-effects";

const OUT = resolve(import.meta.dirname, "../.openbot-build/routine-model-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-routine-model-"));
const userData = join(root, "user-data");
const home = join(root, "home");
process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
process.env.OPENBOT_CODEX_PATH = join(root, "codex");
process.env.OPENBOT_CLAUDE_PATH = join(root, "claude");
mkdirSync(home, { recursive: true });
await writeFile(process.env.OPENBOT_CODEX_PATH, "#!/bin/sh\necho 'codex-cli 0.178.0'\n", { mode: 0o755 });
await writeFile(process.env.OPENBOT_CLAUDE_PATH, "#!/bin/sh\necho '2.1.326 (Claude Code)'\n", { mode: 0o755 });

const LONG_TIMER_MS = 60_000;
const longTimers = new Set<() => void>();
const realSetTimeout = globalThis.setTimeout;
Object.defineProperty(globalThis, "setTimeout", {
  configurable: true,
  writable: true,
  value: (handler: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) => {
    if (delay >= LONG_TIMER_MS) longTimers.add(() => handler(...args));
    return realSetTimeout(handler, delay, ...args);
  },
});

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");

const BIG = "gpt-6.3-astra";
const MIDDLE = "gpt-5.6-sol";
const SMALL = "gpt-6-luna";
const OPUS = "claude-opus-5-5";
const MODELS: Partial<Record<AgentProvider, string[]>> = {
  codex: [BIG, MIDDLE, SMALL],
  claude: [OPUS],
};
const EFFORTS = {
  defaultReasoningEffort: "medium",
  supportedReasoningEfforts: ["low", "medium", "high"].map((reasoningEffort) => ({ reasoningEffort })),
};

interface ClientEvents {
  notification: [notification: AppServerNotification];
  request: [request: AppServerRequest];
  exit: [error: Error];
  diagnostic: [message: string, origin?: DiagnosticOrigin];
}

interface Turn {
  provider: AgentProvider;
  model: string;
  effort: string;
  threadId: string;
  turnId: string;
  text: string;
  ended: string | null;
  finish(status: "completed" | "failed" | "interrupted", message?: string): void;
}

const turns: Turn[] = [];
const limited = new Set<string>();
const signedOut = new Set<AgentProvider>();
let holdText: string | null = null;
let limitTimers: Array<() => void> = [];
let sequence = 0;

class StandIn extends EventEmitter<ClientEvents> implements AgentClient {
  readonly contextCompaction = "events";
  running = false;

  constructor(readonly provider: AgentProvider) {
    super();
  }

  start(): void {
    this.running = true;
  }

  stop() {
    return Effect.sync(() => {
      this.running = false;
    });
  }

  crash(): void {
    this.running = false;
    this.emit("exit", new Error(`${this.provider} stopped.`));
  }

  runsTurn = (threadId: string, turnId: string) =>
    turns.some((turn) => turn.threadId === threadId && turn.turnId === turnId && turn.ended === null);

  request<T>(method: string, params: unknown, decoder: ResponseDecoder<T>) {
    return providerSync(() => decoder(this.#answer(method, isDynamicRecord(params) ? params : {})));
  }

  notify(): void {}
  respond(): void {}
  respondError(): void {}

  #answer(method: string, params: DynamicRecord): unknown {
    switch (method) {
      case "account/read":
        if (signedOut.has(this.provider)) return { account: null, requiresOpenaiAuth: true };
        return { account: { type: this.provider === "codex" ? "chatgpt" : "claude", email: "person@example.com" } };
      case "account/rateLimits/read":
        return { rateLimits: null, rateLimitsByLimitId: null };
      case "model/list":
        return { data: (MODELS[this.provider] ?? []).map((model) => ({ model, displayName: model, ...EFFORTS })) };
      case "config/read":
        return { config: { mcp_servers: {} }, layers: [] };
      case "thread/start":
        return { thread: { id: `${this.provider}-session-${++sequence}` } };
      case "thread/resume":
        return { thread: { id: params.threadId } };
      case "turn/start":
        return this.#startTurn(params);
      case "turn/interrupt": {
        const turn = turns.find((candidate) => candidate.turnId === params.turnId);
        queueMicrotask(() => turn?.finish("interrupted"));
        return {};
      }
      default:
        return {};
    }
  }

  #startTurn(params: DynamicRecord) {
    const threadId = String(params.threadId);
    const turnId = `${this.provider}-turn-${++sequence}`;
    const text = JSON.stringify(params.input);
    const send = (method: string, body: DynamicRecord) =>
      this.emit("notification", { method, params: { threadId, ...body } });
    const turn: Turn = {
      provider: this.provider,
      model: String(params.model),
      effort: String(params.effort),
      threadId,
      turnId,
      text,
      ended: null,
      finish: (status, message) => {
        if (turn.ended) return;
        turn.ended = status;
        if (status === "completed") {
          const item = { type: "agentMessage", id: `message-${turnId}`, text: `Done on ${turn.model}.` };
          send("item/completed", { turnId, item: { ...item, phase: "final_answer" } });
        }
        const error = message ? { message, codexErrorInfo: "usageLimitExceeded", additionalDetails: null } : null;
        if (error) send("error", { turnId, error, willRetry: false });
        send("turn/completed", { turn: { id: turnId, status, ...(error ? { error } : {}) } });
      },
    };
    turns.push(turn);
    setTimeout(() => {
      send("turn/started", { turn: { id: turnId } });
      if (holdText !== null && currentMark(text) === holdText) return;
      if (limited.has(turn.model)) turn.finish("failed", "You've hit your usage limit. Try again later.");
      else turn.finish("completed");
    }, 1);
    return { turn: { id: turnId, status: "inProgress", items: [] } };
  }
}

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

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 6_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

const clients = new Map<AgentProvider, StandIn>();
const events: AgentEvent[] = [];

async function startService() {
  const database = new OpenBotDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, database);
  const service = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: "codex",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex" && provider !== "claude"),
    clientFactory: (provider) => {
      const client = new StandIn(provider);
      clients.set(provider, client);
      return client;
    },
  });
  service.on("event", (event) => events.push(event));
  await runCauseEffect(service.initialize());
  await waitFor("the models of both providers", () =>
    [BIG, OPUS].every((id) => service.listModels().some((model) => model.id === id)),
  );
  return { database, store, service };
}

interface Check {
  name: string;
  passed: boolean;
  detail?: unknown;
}

const report: { passed: boolean; checks: Check[]; error?: string } = { passed: false, checks: [] };
let { database, store, service } = await startService();
const agentId = (
  await runCauseEffect(
    service.createAgentProfile({ name: "Chief", description: "Runs routines.", avatarSeed: "chief", avatarHue: null }),
  )
).id;
await runCauseEffect(
  service.updateAgent({ agentId, provider: "codex", model: BIG, reasoningEffort: "high", access: "full" }),
);
const agent = () => {
  const found = store.list().find((candidate) => candidate.id === agentId);
  assert.ok(found, "The agent exists.");
  return found;
};

function createRoutine(name: string) {
  return service.createRoutine({
    agentId,
    name,
    instruction: `${name}: check for changes.`,
    active: true,
    timezone: "UTC",
    schedule: { kind: "daily", time: "03:00" },
  }).id;
}

const setModel = (routineId: string, model: RoutineModelChoice | null) =>
  service.setRoutineModel({ agentId, routineId, model });
const runOf = (routineId: string, runId: string) =>
  service.listRoutineRuns({ agentId, routineId, limit: 20 }).find((run) => run.id === runId);
const turnsSince = (from: number, name: string) => turns.slice(from).filter((turn) => currentMark(turn.text) === name);

function currentMark(text: string): string | undefined {
  return text.match(/FOLLOW|PINNED|OLDCHAT|CHAT-[A-Z-]+/g)?.at(-1);
}

async function start(routineId: string) {
  return (await runCauseEffect(service.testRoutine({ agentId, routineId }))).id;
}

async function run(routineId: string, name: string) {
  const from = turns.length;
  const runId = await start(routineId);
  const ended = await waitFor(`the end of ${name}`, () => {
    const status = runOf(routineId, runId)?.status;
    return status && !["queued", "running"].includes(status) ? status : null;
  });
  assert.equal(ended, "succeeded", `${name} succeeded: ${JSON.stringify(runOf(routineId, runId)?.error)}`);
  return turnsSince(from, name).map(({ provider, model, effort }) => `${provider} ${model} ${effort}`);
}

async function chat(text: string) {
  const from = turns.length;
  await runCauseEffect(service.sendMessage({ agentId, text, attachmentDraftIds: [] }));
  return waitFor(`the chat turn of ${text}`, () => turnsSince(from, text)[0]);
}

async function check(name: string, body: () => Promise<unknown>) {
  const startedAt = performance.now();
  try {
    const detail = await body();
    report.checks.push({ name, passed: true, detail });
    process.stdout.write(`ok   ${name} (${Math.round(performance.now() - startedAt)} ms)\n`);
  } catch (error) {
    report.checks.push({ name, passed: false, detail: String(error) });
    process.stdout.write(`FAIL ${name}\n${error instanceof Error ? error.stack : String(error)}\n`);
    throw error;
  }
}

try {
  const follow = createRoutine("FOLLOW");
  const pinned = createRoutine("PINNED");

  await check("a routine with no model follows each change of the agent's model", async () => {
    assert.deepEqual(await run(follow, "FOLLOW"), [`codex ${BIG} high`]);
    await runCauseEffect(service.updateAgent({ agentId, model: MIDDLE, reasoningEffort: "medium" }));
    assert.deepEqual(await run(follow, "FOLLOW"), [`codex ${MIDDLE} medium`]);
    assert.deepEqual(service.listRoutineModels({ agentId }), []);
  });

  await check("a routine with its own model keeps it when the agent's model changes", async () => {
    setModel(pinned, { provider: "codex", model: SMALL, reasoningEffort: "low" });
    assert.deepEqual(await run(pinned, "PINNED"), [`codex ${SMALL} low`]);
    assert.equal(agent().model, MIDDLE, "The run does not change the agent's model.");
    await runCauseEffect(service.updateAgent({ agentId, model: BIG, reasoningEffort: "high" }));
    assert.deepEqual(await run(pinned, "PINNED"), [`codex ${SMALL} low`]);
    assert.deepEqual(await run(follow, "FOLLOW"), [`codex ${BIG} high`]);
    assert.equal((await chat("CHAT-ONE")).model, BIG);
    const counted = database.connection
      .prepare("SELECT DISTINCT model FROM agent_usage_activity WHERE model = ?")
      .all(SMALL);
    assert.equal(counted.length, 1, "The usage of the routine's messages names its own model.");
    for (const { provider, model, turnId } of turns.filter((turn) => turn.ended === "completed")) {
      const row = database.connection
        .prepare("SELECT provider, model FROM agent_usage_activity WHERE kind = 'turn' AND turn_id = ?")
        .get(turnId);
      assert.deepEqual({ ...row }, { provider, model }, "The usage of a turn names the model that ran.");
    }
  });

  await check("a routine without its own model again follows the agent", async () => {
    setModel(pinned, null);
    assert.deepEqual(await run(pinned, "PINNED"), [`codex ${BIG} high`]);
  });

  await check("a routine on another provider runs beside the agent's chat, and stops there", async () => {
    setModel(pinned, { provider: "claude", model: OPUS, reasoningEffort: "medium" });
    assert.deepEqual(await run(pinned, "PINNED"), [`claude ${OPUS} medium`]);
    holdText = "PINNED";
    const from = turns.length;
    const runId = await start(pinned);
    const held = await waitFor("the held run", () => turnsSince(from, "PINNED")[0]);
    const beside = await chat("CHAT-BESIDE");
    await waitFor("the chat answer", () => beside.ended === "completed");
    assert.deepEqual([beside.provider, beside.model, held.ended], ["codex", BIG, null]);
    await waitFor("the running run", () => runOf(pinned, runId)?.status === "running");
    await runCauseEffect(service.stopRoutineRun({ agentId, routineId: pinned, runId }));
    await waitFor("the stop of the run", () => held.ended === "interrupted");
    holdText = null;
    assert.equal(agent().provider, "codex");
  });

  await check("a run stops on the model it started with, also when a person changes the model during it", async () => {
    for (const [before, after, provider] of [
      [null, { provider: "claude", model: OPUS, reasoningEffort: "medium" }, "codex"],
      [{ provider: "claude", model: OPUS, reasoningEffort: "medium" }, null, "claude"],
    ] as const) {
      setModel(pinned, before);
      holdText = "PINNED";
      const from = turns.length;
      const runId = await start(pinned);
      const held = await waitFor("the held run", () => turnsSince(from, "PINNED")[0]);
      await waitFor("the running run", () => runOf(pinned, runId)?.status === "running");
      setModel(pinned, after);
      await runCauseEffect(service.stopRoutineRun({ agentId, routineId: pinned, runId }));
      await waitFor("the stop of the run", () => held.ended === "interrupted");
      assert.equal(held.provider, provider);
      holdText = null;
    }
    setModel(pinned, { provider: "claude", model: OPUS, reasoningEffort: "medium" });
  });

  await check("a change of the agent's provider keeps the session of a routine with its own model", async () => {
    const sessionOf = () => turns.filter((turn) => currentMark(turn.text) === "PINNED").at(-1)?.threadId;
    await run(pinned, "PINNED");
    const before = sessionOf();
    await runCauseEffect(service.updateAgent({ agentId, provider: "claude", model: OPUS, reasoningEffort: "high" }));
    await runCauseEffect(service.updateAgent({ agentId, provider: "codex", model: BIG, reasoningEffort: "high" }));
    await run(pinned, "PINNED");
    assert.equal(sessionOf(), before);
  });

  await check("a routine that an older client keeps in the main chat runs on its own model", async () => {
    const old = service.createRoutine(
      {
        agentId,
        name: "OLDCHAT",
        instruction: "OLDCHAT: check for changes.",
        active: true,
        timezone: "UTC",
        schedule: { kind: "daily", time: "04:00" },
        runIn: "chat",
      },
      { legacyChat: true },
    ).id;
    assert.ok(service.mainChatRoutineIds(agentId).has(old));
    setModel(old, { provider: "codex", model: SMALL, reasoningEffort: "low" });
    assert.deepEqual(await run(old, "OLDCHAT"), [`codex ${SMALL} low`]);
    await runCauseEffect(service.deleteRoutine({ agentId, routineId: old }));
  });

  await check("a provider exit ends only the runs of that provider", async () => {
    holdText = "PINNED";
    const from = turns.length;
    const runId = await start(pinned);
    const held = await waitFor("the held run", () => turnsSince(from, "PINNED")[0]);
    await waitFor("the running run", () => runOf(pinned, runId)?.status === "running");
    clients.get("codex")?.crash();
    await new Promise((done) => setTimeout(done, 200));
    assert.equal(runOf(pinned, runId)?.status, "running", "The Codex exit leaves the Claude run.");
    held.finish("completed");
    await waitFor("the end of the run", () => runOf(pinned, runId)?.status === "succeeded");
    const second = await start(pinned);
    await waitFor("the second held run", () => runOf(pinned, second)?.status === "running");
    holdText = null;
    clients.get("claude")?.crash();
    await waitFor("the end of the run of the stopped provider", () => {
      const status = runOf(pinned, second)?.status;
      return status !== "running" && status !== "queued";
    });
    return runOf(pinned, second)?.status;
  });

  await check("a limit on the routine's model moves only that run to a backup model", async () => {
    setModel(pinned, { provider: "codex", model: SMALL, reasoningEffort: "low" });
    await runCauseEffect(
      service.updateAgent({
        agentId,
        backupModels: { automatic: true, order: [{ provider: "claude", model: OPUS, reasoningEffort: "medium" }] },
      }),
    );
    limited.add(SMALL);
    longTimers.clear();
    assert.deepEqual(await run(pinned, "PINNED"), [`codex ${SMALL} low`, `claude ${OPUS} medium`]);
    limitTimers = [...longTimers];
    assert.deepEqual([agent().provider, agent().model], ["codex", BIG], "The agent stays on its own model.");
    const backupRun = service.listRoutineRuns({ agentId, routineId: pinned, limit: 1 })[0];
    const counted = database.connection
      .prepare("SELECT provider, model FROM agent_usage_activity WHERE activity_id = ?")
      .get(`message:${backupRun?.deliveryId}`);
    assert.equal(counted?.model, OPUS, "The usage names the backup model that ran.");
    assert.equal((await chat("CHAT-AFTER-LIMIT")).model, BIG, "The chat does not wait for the routine's limit.");
    assert.deepEqual(await run(pinned, "PINNED"), [`claude ${OPUS} medium`], "The next run starts on the backup.");
  });

  await check("with no backup model, the run waits at the limit and the chat continues", async () => {
    await runCauseEffect(service.updateAgent({ agentId, backupModels: null }));
    const from = turns.length;
    const runId = await start(pinned);
    assert.equal((await chat("CHAT-WHILE-WAITING")).model, BIG);
    assert.equal(runOf(pinned, runId)?.status, "queued");
    assert.deepEqual(turnsSince(from, "PINNED"), []);
    await waitFor("no work that holds a restart", () => {
      const work = service.workBeforeRestart();
      return !work.includes("queued-delivery") && !work.includes("routine-run");
    });
    setModel(pinned, { provider: "codex", model: MIDDLE, reasoningEffort: "low" });
    await waitFor("the run on the new model", () => runOf(pinned, runId)?.status === "succeeded");
    assert.deepEqual(
      turnsSince(from, "PINNED").map((turn) => turn.model),
      [MIDDLE],
    );
  });

  await check("a run that waits at the limit of its model starts when the limit ends", async () => {
    setModel(pinned, { provider: "codex", model: SMALL, reasoningEffort: "low" });
    const from = turns.length;
    const runId = await start(pinned);
    await chat("CHAT-AT-LIMIT");
    assert.equal(runOf(pinned, runId)?.status, "queued");
    limited.delete(SMALL);
    for (const wake of limitTimers) wake();
    await waitFor("the run after the limit", () => runOf(pinned, runId)?.status === "succeeded");
    assert.deepEqual(
      turnsSince(from, "PINNED").map((turn) => turn.model),
      [SMALL],
    );
    setModel(pinned, { provider: "codex", model: MIDDLE, reasoningEffort: "low" });
    const notices = events.filter((event) => event.type === "usage-limit-reached");
    assert.deepEqual(notices, [], "The agent's chat shows no limit of a model that only a routine uses.");
  });

  await check("a sign-out moves only the runs on that provider to a backup model", async () => {
    const waits = (provider: AgentProvider) =>
      waitFor(`${provider} to need a sign-in`, () =>
        service.getStatus().providers?.some((row) => row.id === provider && row.state === "sign-in-required"),
      );
    setModel(pinned, { provider: "claude", model: OPUS, reasoningEffort: "medium" });
    await runCauseEffect(
      service.updateAgent({
        agentId,
        backupModels: { automatic: true, order: [{ provider: "codex", model: MIDDLE, reasoningEffort: "medium" }] },
      }),
    );
    signedOut.add("claude");
    clients.get("claude")?.crash();
    await waits("claude");
    assert.deepEqual(await run(pinned, "PINNED"), [`codex ${MIDDLE} medium`]);
    assert.equal(agent().model, BIG, "The agent stays on its own model.");
    signedOut.delete("claude");
    await runCauseEffect(service.refreshProvider("claude"));
    await waitFor("Claude to be ready", () =>
      service.getStatus().providers?.some((row) => row.id === "claude" && row.state === "available"),
    );
    assert.deepEqual(await run(pinned, "PINNED"), [`claude ${OPUS} medium`]);
    await runCauseEffect(service.updateAgent({ agentId, backupModels: null }));
    setModel(pinned, { provider: "codex", model: MIDDLE, reasoningEffort: "low" });
  });

  await check("a model that no provider offers, and another agent's routine, are refused", async () => {
    assert.throws(
      () => setModel(pinned, { provider: "codex", model: "gpt-none" }),
      new RegExp(sourceText("error.agent.modelUnavailable").slice(0, 20)),
    );
    assert.throws(() => service.setRoutineModel({ agentId, routineId: "routine-of-nobody", model: null }));
    assert.equal(service.listRoutineModels({ agentId })[0]?.model.model, MIDDLE);
  });

  await check("a duplicate agent gets the models of its routines", async () => {
    const copy = await runCauseEffect(service.duplicateAgent(agentId));
    assert.deepEqual(
      service.listRoutineModels({ agentId: copy.id }).map(({ model }) => model),
      [{ provider: "codex", model: MIDDLE, providerAccountId: "default", reasoningEffort: "low" }],
    );
    await runCauseEffect(service.deleteAgent(copy.id));
  });

  await check("the model stays after a restart and goes with its routine", async () => {
    await runCauseEffect(service.stop());
    database.close();
    ({ database, store, service } = await startService());
    assert.deepEqual(await run(pinned, "PINNED"), [`codex ${MIDDLE} low`]);
    await runCauseEffect(service.deleteRoutine({ agentId, routineId: pinned }));
    assert.deepEqual(service.listRoutineModels({ agentId }), []);
  });
  report.passed = true;
} catch (error) {
  report.error = String(error);
  process.stdout.write(
    `${JSON.stringify(
      events.filter((event) => event.type === "error"),
      null,
      1,
    ).slice(0, 2_000)}\n`,
  );
} finally {
  await runCauseEffect(service.stop()).catch(() => undefined);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
}
process.stdout.write(`${report.passed ? "Passed" : "Failed"}: ${join(OUT, "report.json")}\n`);
process.exit(report.passed ? 0 : 1);
