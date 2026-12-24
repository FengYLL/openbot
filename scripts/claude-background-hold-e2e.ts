import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentEvent, defaultProviderModel } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { teeLogLines } from "@openbot/logging";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { AgentClient, DiagnosticOrigin, QuietBackgroundRelease } from "../src/backend/agent-client";
import type { ClaudeCliInfo } from "../src/backend/cli";
import { lowMemoryStopText } from "../src/backend/host-memory";
import type { AppServerNotification, AppServerRequest, RequestId, ResponseDecoder } from "../src/backend/protocol";
import { providerSync } from "../src/backend/provider-client-effects";
import type { ReadProviderHistory } from "../src/backend/provider-history";
import { DesktopMemory } from "../src/main/desktop-memory";
import { completeLines } from "./complete-lines";
import { readTurnMetric } from "./provider-turn-report";

const OUT = resolve(import.meta.dirname, "../.openbot-build/claude-background-hold-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-claude-background-hold-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const processLog = join(root, "claude-processes.jsonl");
const claudeExecutable = join(root, "claude");
const CLAUDE_MODEL = defaultProviderModel("claude");

process.env.HOME = home;
process.env.OPENBOT_CLAUDE_PATH = claudeExecutable;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { ClaudeAgentClient } = await import("../src/backend/claude-client");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");

const STAND_IN_CLAUDE = `#!${process.execPath}
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("2.1.302 (Claude Code)\\n");
  process.exit(0);
}
const option = (name) => {
  const index = args.findIndex((arg) => arg === name || arg.startsWith(name + "="));
  if (index < 0) return null;
  return args[index] === name ? (args[index + 1] ?? null) : args[index].slice(name.length + 1);
};
const resume = option("--resume");
const sessionId = resume ?? option("--session-id") ?? randomUUID();
const log = (entry) => fs.appendFileSync(${JSON.stringify(processLog)}, JSON.stringify({ pid: process.pid, ...entry }) + "\\n");
log({ event: "start", resume, sessionId });
let exited = false;
const exit = (reason) => {
  if (exited) return;
  exited = true;
  log({ event: "exit", reason });
  process.exit(0);
};
process.on("SIGTERM", () => exit("SIGTERM"));
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const answer = (text, id = "msg_" + process.pid + "_" + randomUUID()) => {
  write({ type: "assistant", message: { id, type: "message", role: "assistant", model: ${JSON.stringify(CLAUDE_MODEL)},
    content: [{ type: "text", text }], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } },
    parent_tool_use_id: null, session_id: sessionId, uuid: randomUUID() });
};
const result = (text, modelUsage) =>
  write({ type: "result", subtype: "success", is_error: false, result: text, session_id: sessionId, uuid: randomUUID(),
    duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 },
    permission_denials: [], modelUsage });
const turn = (background) => {
  const text = background ? "Started." : "Done.";
  answer(text);
  if (background)
    write({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "bg-" + process.pid, task_type: "local_bash" }],
      session_id: sessionId, uuid: randomUUID() });
  result(text);
};
const trigger = (name) => fs.existsSync(${JSON.stringify(root)} + "/" + name + "-" + process.pid);
let taskEnded = false;
let answered = false;
setInterval(() => {
  if (!taskEnded && trigger("finish")) {
    taskEnded = true;
    write({ type: "system", subtype: "task_notification", task_id: "bg-" + process.pid, status: "completed",
      summary: "Done.", output_file: "", session_id: sessionId, uuid: randomUUID() });
    write({ type: "system", subtype: "background_tasks_changed", tasks: [], session_id: sessionId, uuid: randomUUID() });
    log({ event: "task-ended" });
  }
  if (taskEnded && !answered && trigger("answer")) {
    answered = true;
    const text = fs.readFileSync(${JSON.stringify(root)} + "/answer-" + process.pid, "utf8") || "Background work done.";
    const messageId = "msg_" + process.pid + "_" + randomUUID();
    const stream = (event) => write({ type: "stream_event", event, parent_tool_use_id: null, session_id: sessionId, uuid: randomUUID() });
    stream({ type: "message_start", message: { id: messageId, model: ${JSON.stringify(CLAUDE_MODEL)} } });
    stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    for (const part of [text.slice(0, 2), text.slice(2)]) stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: part } });
    answer(text, messageId);
    result(text, { [${JSON.stringify(CLAUDE_MODEL)}]: { inputTokens: 1, outputTokens: 1,
      cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0 } });
    log({ event: "answered" });
  }
}, 25).unref();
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
    else if (message.type === "user") {
      log({ event: "user", line });
      turn(!line.includes("without background work"));
    }
  }
});
process.stdin.on("end", () => exit("stdin"));
`;

interface ClientEvents {
  notification: [notification: AppServerNotification];
  request: [request: AppServerRequest];
  exit: [error: Error];
  diagnostic: [message: string, origin?: DiagnosticOrigin];
}

let quietForMs: number | null = null;
let quietReleases = 0;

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

  holdsBackgroundWork(threadId: string) {
    return this.#real.holdsBackgroundWork(threadId);
  }

  releaseThread(externalThreadId: string, resumes?: boolean) {
    return this.#real.releaseThread(externalThreadId, resumes);
  }

  forgetBackgroundStop(externalThreadId: string) {
    this.#real.forgetBackgroundStop(externalThreadId);
  }

  releaseIdleThreads() {
    return this.#real.releaseIdleThreads();
  }

  releaseQuietBackgroundThreads(options?: QuietBackgroundRelease) {
    return this.#real
      .releaseQuietBackgroundThreads({ ...options, quietForMs: quietForMs ?? undefined })
      .pipe(Effect.ensuring(Effect.sync(() => quietReleases++)));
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

const PRESSURE = { normal: 1, warning: 2, critical: 4 } as const;
let pressure: number = PRESSURE.normal;
let clock = 0;
const memoryErrors: string[] = [];
const memory = new DesktopMemory({
  onError: (message) => memoryErrors.push(message),
  readPressure: Effect.sync(() => pressure),
  now: () => clock,
});
async function sample(next: keyof typeof PRESSURE, secondsLater = 5): Promise<void> {
  pressure = PRESSURE[next];
  clock += secondsLater * 1_000;
  await Effect.runPromise(memory.tick());
}

interface Step {
  name: string;
  quietReleases: number;
  live: number[];
  passed: boolean;
}
const report: {
  steps: Step[];
  resumedSession?: string;
  backgroundRequests?: number | null;
  passed: boolean;
  error?: string;
} = {
  steps: [],
  passed: false,
};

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

interface ProcessEntry {
  pid: number;
  event: "start" | "exit" | "task-ended" | "answered" | "user";
  line?: string;
  resume?: string | null;
  sessionId?: string;
}
function entries(): ProcessEntry[] {
  try {
    return completeLines(readFileSync(processLog, "utf8"))
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}
const starts = () => entries().filter((entry) => entry.event === "start");
function live(): number[] {
  const exited = new Set(entries().flatMap((entry) => (entry.event === "exit" ? [entry.pid] : [])));
  return starts()
    .map((entry) => entry.pid)
    .filter((pid) => !exited.has(pid));
}

function step(name: string, check: () => void): void {
  const entry: Step = { name, quietReleases, live: live(), passed: false };
  report.steps.push(entry);
  check();
  entry.passed = true;
}

await writeFile(claudeExecutable, STAND_IN_CLAUDE, { mode: 0o755 });
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const claudeClients: ClaudeStandIn[] = [];
const lines: string[] = [];
const stopCapture = teeLogLines(["provider-turn"], (line) => lines.push(line));
const idleRelease = { checkMs: 50, afterMs: 60 * 60_000 };
const agents = new AgentService({
  providerIdleRelease: idleRelease,
  store,
  mailbox,
  browser,
  hostMemory: memory,
  preferredProvider: "claude",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "claude"),
  clientFactory: (_provider, cli) => {
    const client = new ClaudeStandIn(cli);
    claudeClients.push(client);
    return client;
  },
});

const notices: string[] = [];
agents.on("event", (event) => {
  if (event.type === "error" && event.code === "host_memory_low") notices.push(event.message);
});

const idle = (agentId: string) =>
  !agents.listQueue(agentId).deliveries.some((delivery) => ["queued", "starting", "running"].includes(delivery.status));

try {
  await runCauseEffect(agents.initialize());
  const agent = await runCauseEffect(
    agents.createAgent({
      name: "Background hold",
      description: "Checks the low-memory limit of the background-work hold.",
      avatarSeed: "background-hold",
      avatarHue: null,
      initialMessage: "Start a background task.",
      provider: "claude",
      model: CLAUDE_MODEL,
    }),
  );
  await waitFor("the first turn to start the stand-in", () => starts().length === 1);
  await waitFor("the first turn to end", () => idle(agent.id));
  const first = starts()[0];
  assert.ok(first?.sessionId, "The stand-in logged no session.");
  const standIn = claudeClients.at(-1);
  assert.ok(standIn, "The service made no Claude client.");

  await runCauseEffect(standIn.releaseIdleThreads());
  step("the background task holds the process", () => {
    assert.deepEqual(live(), [first.pid], "The idle release must not close a thread with background work.");
  });

  await runCauseEffect(agents.refreshAllAgentRuntimes("after-background-work"));
  step("an added MCP server waits for the background work", () => {
    assert.deepEqual(live(), [first.pid], "An MCP addition must not close a thread with background work (#15198).");
    assert.equal(standIn.canReleaseProcess(), false, "The client must still hold the background work.");
  });

  await sample("normal");
  step("normal memory asks for no quiet release and sets no turn limit", () => {
    assert.equal(quietReleases, 0);
    assert.equal(memory.turnLimit(), null);
    assert.deepEqual(live(), [first.pid]);
  });

  quietForMs = 0;
  await sample("warning");
  await sample("warning", 8 * 60 * 60);
  const warned = await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: "Go on at a warning." }));
  const warnedId = warned.deliveries[0]?.id;
  assert.ok(warnedId, "No delivery for the message at a warning.");
  await waitFor(
    "the turn at a warning to end",
    () => mailbox.getDelivery(warnedId)?.delivery.status === "completed" && idle(agent.id),
  );
  step("a memory warning of 8 hours stops no work and holds no message", () => {
    assert.equal(quietReleases, 0);
    assert.deepEqual(notices, []);
    assert.deepEqual(live(), [first.pid]);
  });

  quietForMs = null;
  await sample("critical");
  await waitFor("the first critical sample's quiet release", () => quietReleases === 1);
  step("work quiet for less than 30 minutes stays", () => {
    assert.deepEqual(live(), [first.pid], "Recent background work must keep its process.");
  });

  quietForMs = 0;
  await sample("critical");
  await waitFor("the stand-in to exit", () => live().length === 0);
  step("quiet background work closes at critical memory and starts no turn", () => {
    assert.equal(starts().length, 1, "The release starts no process.");
  });

  idleRelease.afterMs = 0;
  await waitFor("the idle Claude client to stop", () => !standIn.running);
  idleRelease.afterMs = 60 * 60_000;

  const receipt = await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: "Go on." }));
  const deliveryId = receipt.deliveries[0]?.id;
  assert.ok(deliveryId, "No delivery for the next message.");
  await waitFor("the low-memory notice", () => notices.length > 0);
  step("a message waits at critical memory and the notice names this computer", () => {
    assert.deepEqual(notices, [sourceText("error.agent.lowMemoryComputer")]);
    assert.equal(mailbox.getDelivery(deliveryId)?.delivery.status, "queued");
    assert.equal(starts().length, 1, "No process starts while memory is critical.");
    assert.equal(
      lowMemoryStopText(memory, "Claude"),
      sourceText("error.provider.lowMemoryStoppedComputer", { provider: "Claude" }),
    );
  });

  await sample("warning", 25);
  step("the message waits until memory is below critical for 30 seconds", () => {
    assert.equal(memory.level(), "critical");
    assert.equal(mailbox.getDelivery(deliveryId)?.delivery.status, "queued");
  });

  await sample("warning");
  const status = await waitFor("the next turn to end", () => {
    const value = mailbox.getDelivery(deliveryId)?.delivery.status;
    return value === "completed" || value === "failed" || value === "interrupted" ? value : null;
  });
  assert.equal(status, "completed", mailbox.getDelivery(deliveryId)?.delivery.error ?? status);
  const resumed = starts().at(-1);
  step("the next turn resumes the session", () => {
    assert.equal(memory.level(), "ok", "The message starts at a warning, before memory is normal.");
    assert.equal(starts().length, 2, "The next turn starts one new process.");
    assert.equal(resumed?.resume, first.sessionId, "The new process resumes the saved session.");
  });
  if (resumed?.resume) report.resumedSession = resumed.resume;
  step("the next message tells the agent which work stopped, and why", () => {
    const line = entries().find((entry) => entry.pid === resumed?.pid && entry.event === "user")?.line ?? "";
    assert.ok(line.includes("because this computer was low on memory"), line);
    assert.ok(line.includes(`bg-${first.pid}`), "The note must name the stopped command.");
    assert.ok(line.includes("Go on."), "The note must join the user's message.");
  });

  const worker = resumed?.pid;
  assert.ok(worker, "The resumed process has no pid.");
  const other = await runCauseEffect(
    agents.createAgent({
      name: "Other agent",
      description: "Ends a turn while the first agent waits for its own turn.",
      avatarSeed: "other-agent",
      avatarHue: null,
      initialMessage: "Reply without background work.",
      provider: "claude",
      model: CLAUDE_MODEL,
    }),
  );
  await waitFor("the second agent's process", () => starts().length === 3);
  await waitFor("the second agent's first turn to end", () => idle(other.id));
  writeFileSync(join(root, `finish-${worker}`), "");
  await waitFor("the background task to end", () =>
    entries().some((entry) => entry.pid === worker && entry.event === "task-ended"),
  );
  const otherReceipt = await runCauseEffect(
    agents.sendMessage({ agentId: other.id, text: "Again without background work." }),
  );
  const otherDelivery = otherReceipt.deliveries[0]?.id;
  assert.ok(otherDelivery, "No delivery for the second agent's message.");
  await waitFor("the second agent's turn to end", () => {
    const value = mailbox.getDelivery(otherDelivery)?.delivery.status;
    return value === "completed" || value === "failed" || value === "interrupted" ? value : null;
  });
  step("finished background work keeps its thread until its own turn", () => {
    assert.ok(live().includes(worker), "The idle limit closed the thread before its own turn (#6557).");
  });
  const beforeAnswer = lines.length;
  writeFileSync(join(root, `answer-${worker}`), "");
  await waitFor("the agent's own answer to show", async () =>
    JSON.stringify((await runCauseEffect(agents.readConversation(agent.id))).messages).includes(
      "Background work done.",
    ),
  );
  step("the agent's own answer shows", () => {
    assert.ok(live().includes(worker), "The thread that answered stays open.");
  });
  const background = await waitFor("the background turn measurement", () => readTurnMetric(lines[beforeAnswer] ?? ""));
  step("the first assistant message opens the background turn and counts once", () => {
    report.backgroundRequests = background.modelRequests;
    assert.equal(background.modelRequests, 1);
  });

  const wakeAnswer = async (name: string, text: string) => {
    const before = starts().length;
    const waker = await runCauseEffect(
      agents.createAgent({
        name,
        description: "Ends its background work with one answer.",
        avatarSeed: name.toLowerCase().replaceAll(" ", "-"),
        avatarHue: null,
        initialMessage: "Start a background task.",
        provider: "claude",
        model: CLAUDE_MODEL,
      }),
    );
    const pid = (await waitFor(`${name}'s process`, () => starts()[before])).pid;
    const completed: Extract<AgentEvent, { type: "turn-completed" }>[] = [];
    let shownWhileRunning = false;
    const watch = (event: AgentEvent) => {
      if (event.type === "turn-completed" && event.agentId === waker.id) completed.push(event);
      if (JSON.stringify(event).includes(text.trim())) shownWhileRunning = true;
    };
    await waitFor(`${name}'s first turn`, () => idle(waker.id) && entries().some((entry) => entry.pid === pid));
    await waitFor(`${name}'s first answer`, async () =>
      (await runCauseEffect(agents.readConversation(waker.id))).messages.some((message) => message.text === "Started."),
    );
    agents.on("event", watch);
    writeFileSync(join(root, `finish-${pid}`), "");
    await waitFor(`${name}'s background task to end`, () =>
      entries().some((entry) => entry.pid === pid && entry.event === "task-ended"),
    );
    writeFileSync(join(root, `next-${pid}`), text);
    renameSync(join(root, `next-${pid}`), join(root, `answer-${pid}`));
    const turn = await waitFor(`${name}'s own turn`, () => completed.find((event) => event.origin === "unknown"));
    agents.off("event", watch);
    const { messages } = await runCauseEffect(agents.readConversation(waker.id));
    return {
      shown: messages.some((message) => message.text.trim() === text.trim()),
      shownWhileRunning,
      quiet: turn.quiet === true,
    };
  };
  const placeholder = await wakeAnswer("Placeholder wake", "\n\nNo response requested.");
  const reaction = await wakeAnswer("Reaction wake", "👍");
  step("a wake that answers only the placeholder shows nothing and is quiet", () =>
    assert.deepEqual(placeholder, { shown: false, shownWhileRunning: false, quiet: true }),
  );
  step("a wake that answers with no words still shows", () => {
    assert.equal(reaction.shown, true);
    assert.equal(reaction.quiet, false);
  });

  const startWorker = async (name: string) => {
    const before = starts().length;
    const created = await runCauseEffect(
      agents.createAgent({
        name,
        description: "Loses its background work when OpenBot closes its process.",
        avatarSeed: name.toLowerCase().replaceAll(" ", "-"),
        avatarHue: null,
        initialMessage: "Start a background task.",
        provider: "claude",
        model: CLAUDE_MODEL,
      }),
    );
    const process = await waitFor(`${name}'s process`, () => starts()[before]);
    await waitFor(`${name}'s first turn`, () => idle(created.id));
    return { agentId: created.id, ...process };
  };
  const nextPrompt = async (agentId: string, taskId?: string) => {
    const text = `Continue ${randomUUID()} without background work.`;
    const sent = await runCauseEffect(agents.sendMessage({ agentId, text, ...(taskId ? { taskId } : {}) }));
    const id = sent.deliveries[0]?.id;
    assert.ok(id, "No delivery for the message after the stop.");
    await waitFor("the turn after the stop", () => mailbox.getDelivery(id)?.delivery.status === "completed");
    const entry = entries().find((candidate) => candidate.event === "user" && candidate.line?.includes(text));
    assert.ok(entry?.line, "The stand-in got no message after the stop.");
    return { line: entry.line, resume: starts().find(({ pid }) => pid === entry.pid)?.resume };
  };
  const LOST_WORK = "openbot_lost_background_work";
  const checkStop = async (name: string, cause: string, close: (pid: number) => Promise<unknown> | boolean) => {
    const lostWorker = await startWorker(name);
    const before = starts().length;
    await close(lostWorker.pid);
    await waitFor(`${name}'s process to close`, () => !live().includes(lostWorker.pid));
    const started = starts().length - before;
    const told = await nextPrompt(lostWorker.agentId);
    const after = await nextPrompt(lostWorker.agentId);
    step(`${name}: the next message tells the agent once which work stopped, and why`, () => {
      assert.equal(started, 0, "The stop starts no turn.");
      assert.equal(told.resume, lostWorker.sessionId, "The next message resumes the same session.");
      assert.ok(told.line.includes(cause), told.line);
      assert.equal(told.line.split(`<${LOST_WORK}>`).length, 2, "The message has one note.");
      assert.ok(told.line.includes(`bg-${lostWorker.pid}`), "The note must name the stopped command.");
      assert.ok(!after.line.includes(LOST_WORK), "The note comes only once.");
    });
  };
  await checkStop("Changed tools", "MCP servers or tools that you can use changed", () =>
    runCauseEffect(agents.refreshAllAgentRuntimes("now")),
  );
  await checkStop("Provider restart", "OpenBot stopped or restarted Claude Code", () =>
    runCauseEffect(agents.restartProvider("claude")),
  );

  await checkStop("Clean exit", "exited unexpectedly", (pid) => process.kill(pid, "SIGTERM"));

  const threadOwner = await startWorker("Thread owner");
  const thread = await runCauseEffect(
    agents.startTask({ agentId: threadOwner.agentId, text: "Start a background task in a thread." }),
  );
  const threadSession = await waitFor("the thread's session", () =>
    store.database.listProviderSessions(thread.threadId).find((session) => session.state === "active"),
  );
  const threadProcess = await waitFor("the thread's process", () =>
    starts().find((entry) => entry.sessionId === threadSession.externalSessionId),
  );
  await waitFor("the thread's first turn", () => {
    const conversation = agents.readTask(threadOwner.agentId, thread.id);
    return conversation.activeTurnId === null && JSON.stringify(conversation.messages).includes("Started.");
  });
  await runCauseEffect(agents.refreshAllAgentRuntimes("now"));
  await waitFor("the thread's process to close", () => !live().includes(threadProcess.pid));
  const threadPrompt = await nextPrompt(threadOwner.agentId, thread.id);
  step("a thread of the user gets its own note", () => {
    assert.ok(threadPrompt.line.includes(`bg-${threadProcess.pid}`), threadPrompt.line);
    assert.ok(
      !threadPrompt.line.includes(`bg-${threadOwner.pid}`),
      "The main chat's work is not in the thread's note.",
    );
  });

  await sample("critical");
  await sample("normal");
  step("normal memory ends the hold at once", () => {
    assert.equal(memory.level(), "ok");
  });
  await sample("warning");
  step("a warning after normal memory does not bring the hold back", () => {
    assert.equal(memory.level(), "ok");
  });
  await sample("normal", 61);
  step("the memory reading reports no error", () => {
    assert.deepEqual(memoryErrors, []);
    assert.equal(lowMemoryStopText(memory, "Claude"), null, "The shortage ends after a minute.");
  });
  report.passed = report.steps.every((entry) => entry.passed);
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  stopCapture();
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  for (const entry of report.steps) process.stdout.write(`${entry.passed ? "PASS" : "FAIL"} ${entry.name}\n`);
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
