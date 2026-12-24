import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { plugin } from "bun";
import type { AgentClient } from "../src/backend/agent-client";
import type { ProcessLaunch } from "../src/backend/process-launch";
import { providerSync } from "../src/backend/provider-client-effects";
import type { ProcessLauncherEvent } from "../src/main/process-launcher-protocol";
import {
  idleAgentBrowser,
  installFakeAgent,
  waitForProvider,
  writeProviderReport,
  xorCipher,
} from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/windows-blocked-start-e2e");
const MODEL = "fake/empty";
const MINUTE_MS = 60_000;
const RAW_ERROR = "spawn UNKNOWN";
const START_PATHS = {
  pi: "deepseek",
  "acp-launcher": "acp",
  "acp-direct": "acp",
  "acp-chat-launcher": "acp",
  "acp-chat-direct": "acp",
} as const;
type StartPath = keyof typeof START_PATHS;
type Block = "short" | "lasting" | "other-error" | "other-platform";
const CASES: readonly { path: StartPath; block: Block }[] = [
  { path: "pi", block: "short" },
  { path: "pi", block: "lasting" },
  { path: "pi", block: "other-error" },
  { path: "pi", block: "other-platform" },
  { path: "acp-launcher", block: "short" },
  { path: "acp-launcher", block: "lasting" },
  { path: "acp-launcher", block: "other-error" },
  { path: "acp-direct", block: "short" },
  { path: "acp-direct", block: "lasting" },
  { path: "acp-chat-launcher", block: "short" },
  { path: "acp-chat-launcher", block: "lasting" },
  { path: "acp-chat-direct", block: "short" },
  { path: "acp-chat-direct", block: "lasting" },
];

interface Settled {
  status: string;
  error: string | null;
}

interface CaseResult {
  chat: Settled;
  shownErrors: string[];
  routine: Settled;
  routineRuns: number;
  retryMinutes: number[];
  request?: Settled;
  note?: string;
  channel?: string | null;
}

const retryDelays: number[] = [];

function shortenRoutineRetries(): void {
  const realSetTimeout = globalThis.setTimeout;
  const shortened = (handler: () => void, delay?: number, ...values: unknown[]) => {
    const isRetry = new Error("stack").stack?.includes("routine-start-retry") === true;
    if (isRetry && delay !== undefined) retryDelays.push(delay / MINUTE_MS);
    return realSetTimeout(handler, isRetry ? 50 : delay, ...values);
  };
  globalThis.setTimeout = Object.assign(shortened, realSetTimeout);
}

function reportWindowsToBlockCheck(): void {
  const platform = process.platform;
  Object.defineProperty(process, "platform", {
    configurable: true,
    get: () => (new Error("stack").stack?.includes("windows-file-block") ? "win32" : platform),
  });
}

async function runCase(path: StartPath, block: Block): Promise<CaseResult> {
  const root = await mkdtemp(join(tmpdir(), `openbot-windows-blocked-${path}-`));
  const processPerChat = path.startsWith("acp-chat");
  const executable = join(root, "bin", path === "pi" ? "pi" : processPerChat ? "hermes" : "relay");
  const provider = START_PATHS[path];
  Object.assign(process.env, {
    HOME: join(root, "home"),
    OPENBOT_PI_PATH: executable,
    PI_CODING_AGENT_DIR: join(root, "pi-agent"),
  });
  await installFakeAgent(executable, path === "pi" ? "pi-empty-answer" : "custom-acp", {
    FAKE_LOG: join(root, "fake.jsonl"),
    FAKE_DIR: root,
    ...(processPerChat ? { FAKE_NAME: "hermes-agent", FAKE_VERSION: "0.22.0" } : {}),
  });
  shortenRoutineRetries();
  if (block !== "other-platform") reportWindowsToBlockCheck();

  plugin({
    name: "electron-without-an-app",
    setup(build) {
      build.module("electron", () => ({ exports: { utilityProcess: {} }, loader: "object" }));
    },
  });
  const { AgentService } = await import("../src/backend/agent-service");
  const { AgentStore } = await import("../src/backend/agent-store");
  const { runCauseEffect } = await import("../src/backend/effect-boundary");
  const { MailboxStore } = await import("../src/backend/mailbox-store");
  const { OpenBotDatabase } = await import("../src/backend/openbot-database");
  const { PiRpc } = await import("../src/backend/pi-rpc");
  const { NO_PROVIDER_CREDENTIALS, requireProviderDriver } = await import("../src/backend/provider-drivers");
  const { CustomAgentStore } = await import("../src/main/custom-agent-store");
  const { ProcessLauncher } = await import("../src/main/process-launcher");

  const code = block === "other-error" ? "EIO" : "UNKNOWN";
  let blocked = false;
  let permittedStarts = processPerChat ? 1 : 0;
  const nodeError = () => Object.assign(new Error(`spawn ${code}`), { errno: -4094, code, syscall: "spawn" });

  const realStart = PiRpc.prototype.start;
  PiRpc.prototype.start = function (...values) {
    if (blocked) throw nodeError();
    return realStart.apply(this, values);
  };
  const directLauncher = new ProcessLauncher(() => {
    throw new Error("This check starts programs without a launcher process.");
  });
  const refusingLauncher = new ProcessLauncher(() => {
    let listener: (event: ProcessLauncherEvent) => void = () => {};
    return {
      send: (request) => {
        if (request.kind !== "spawn") return;
        setImmediate(() =>
          listener({ kind: "error", id: request.id, message: `spawn ${code}`, code, spawnFailed: true }),
        );
      },
      onEvent: (accept) => {
        listener = accept;
        setImmediate(() => accept({ kind: "ready" }));
      },
      onExit: () => {},
      kill: () => {},
    };
  });
  const launchProcess: ProcessLaunch = (options) => {
    if (!blocked || options.command !== executable) return directLauncher.launch(options);
    if (permittedStarts > 0) {
      permittedStarts -= 1;
      return directLauncher.launch(options);
    }
    if (path.endsWith("direct")) throw nodeError();
    return refusingLauncher.launch(options);
  };

  const customAgents = new CustomAgentStore({ path: join(root, "custom-agents.json"), cipher: xorCipher });
  await runCauseEffect(customAgents.load());
  if (provider === "acp")
    await runCauseEffect(
      customAgents.save({
        id: "relay",
        name: "Relay",
        command: executable,
        args: [],
        env: [{ name: "FAKE_WORD", value: "Windows" }],
        usagePrompt: null,
      }),
    );
  const userData = join(root, "user-data");
  const database = new OpenBotDatabase(userData);
  const store = new AgentStore(userData, join(root, "home"), database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const answers = new Map<string, object>([
    ["account/read", { account: { type: provider, email: null } }],
    ["account/rateLimits/read", { rateLimits: null, rateLimitsByLimitId: null }],
    ["model/list", { data: [{ model: MODEL, displayName: "Fake" }] }],
  ]);
  const agents = new AgentService({
    store,
    mailbox,
    browser: idleAgentBrowser,
    preferredProvider: provider,
    offProviders: AGENT_PROVIDERS.filter((id) => id !== provider),
    credentials: { ...NO_PROVIDER_CREDENTIALS, launchProcess, customAgents: () => customAgents.configs() },
    ...(path === "pi"
      ? {
          clientFactory: (_provider, cli) => {
            const client: AgentClient = requireProviderDriver(provider).createClient(cli, 10_000, {
              apiKey: () => "fake-key",
              customProviders: () => [],
              mcpServers: () => [],
            });
            const request = client.request.bind(client);
            return Object.assign(client, {
              request: ((method, params, decoder, timeoutMs) => {
                const answer = answers.get(method);
                return answer ? providerSync(() => decoder(answer)) : request(method, params, decoder, timeoutMs);
              }) satisfies AgentClient["request"],
            });
          },
        }
      : {}),
  });
  const shownErrors: string[] = [];
  agents.on("event", (event) => {
    if (event.type === "error") shownErrors.push(event.message);
  });
  const queue = (agentId: string) => mailbox.listQueue(agentId).deliveries;
  const idle = (agentId: string) =>
    queue(agentId).every((delivery) => !["queued", "starting", "running"].includes(delivery.status));
  const settled = (agentId: string, text: string) =>
    waitForProvider(`the message "${text}"`, () => {
      const delivery = queue(agentId).find((item) => item.text === text);
      return delivery && ["completed", "failed"].includes(delivery.status)
        ? { status: delivery.status, error: delivery.error ?? null }
        : null;
    });
  const createAgent = (name: string, initialMessage: string) =>
    runCauseEffect(
      agents.createAgent({
        name,
        description: "Checks a blocked start.",
        avatarSeed: name.toLowerCase(),
        avatarHue: null,
        initialMessage,
      }),
    );
  try {
    await runCauseEffect(agents.initialize());
    const asker = await createAgent("Asker", "PLAIN hello");
    await waitForProvider("the first turn", () => idle(asker.id));
    const shownBefore = shownErrors.length;
    blocked = true;
    const worker = await createAgent("Worker", "PLAIN start");
    const chat = await settled(worker.id, "PLAIN start");
    const shownInChat = shownErrors.slice(shownBefore);

    const routine = agents.createRoutine({
      agentId: worker.id,
      name: "Report",
      instruction: "PLAIN report",
      active: true,
      timezone: "UTC",
      schedule: { kind: "daily", time: "09:00" },
      missedPolicy: "run-once",
    });
    database.connection
      .prepare("UPDATE projection_routine_triggers SET next_run_at = ? WHERE routine_id = ?")
      .run(new Date(Date.now() - 1_000).toISOString(), routine.id);
    agents.armRoutines();
    const runs = () => agents.listRoutineRuns({ agentId: worker.id, routineId: routine.id });
    if (block === "short") {
      await waitForProvider("the second try", () => retryDelays.length === 2, 30_000, 1);
      blocked = false;
    }
    const run = await waitForProvider("the routine run", () =>
      runs().find((item) => ["succeeded", "failed"].includes(item.status)),
    );
    const result: CaseResult = {
      chat,
      shownErrors: shownInChat,
      routine: { status: run.status, error: run.error ?? null },
      routineRuns: runs().length,
      retryMinutes: [...retryDelays],
    };
    if (block === "short") return result;

    await runCauseEffect(
      mailbox.enqueue({
        sender: { kind: "agent", agentId: asker.id },
        recipientAgentIds: [worker.id],
        text: "PLAIN request",
        replyToMessageId: null,
        expectsReply: true,
      }),
    );
    await runCauseEffect(agents.sendMessage({ agentId: worker.id, text: "PLAIN wake" }));
    result.request = await settled(worker.id, "PLAIN request");
    result.note = (
      await waitForProvider("the note", () => queue(asker.id).find((item) => item.text.includes("OpenBot note")))
    ).text;

    const channelId = randomUUID();
    const person = { id: "person", name: "Person" };
    await runCauseEffect(
      agents.channels.command(
        {
          type: "save",
          operationId: randomUUID(),
          channelId,
          draft: {
            name: "Launch",
            title: "Prepare the launch",
            instructions: "",
            members: [{ agentId: asker.id }, { agentId: worker.id }],
            leadAgentId: asker.id,
          },
        },
        person,
      ),
    );
    await runCauseEffect(
      agents.channels.command(
        {
          type: "send",
          operationId: randomUUID(),
          channelId,
          text: "PLAIN channel work",
          recipientAgentId: worker.id,
          replyToMessageId: null,
          attachmentDraftIds: [],
        },
        person,
      ),
    );
    const task = await waitForProvider("the channel task", () =>
      agents.channels.store.tasks(channelId).find((item) => item.state === "failed"),
    );
    result.channel = task.error;
    return result;
  } finally {
    await runCauseEffect(agents.stop()).catch(() => {});
    database.close();
    await rm(root, { recursive: true, force: true });
  }
}

function check(path: StartPath, block: Block, result: CaseResult, log: string): void {
  const provider = path === "pi" ? "DeepSeek" : "Relay";
  const text = sourceText("error.provider.windowsBlockedStart", { provider });
  if (block === "other-error" || block === "other-platform") {
    assert.notEqual(result.chat.error, text);
    assert.equal(result.routine.status, "failed");
    assert.deepEqual(result.retryMinutes, [], "Only the Windows block waits and tries again.");
    assert.match(result.note ?? "", /Unblock: The user must fix the cause/u);
    return;
  }
  assert.deepEqual(result.chat, { status: "failed", error: text });
  assert.deepEqual(result.shownErrors, [text]);
  assert.equal(result.routineRuns, 1);
  assert.ok(log.includes(`"cause":"${RAW_ERROR}"`), "The log keeps the raw error.");
  if (block === "short") {
    assert.deepEqual(result.routine, { status: "succeeded", error: null });
    assert.deepEqual(result.retryMinutes, [5, 15]);
    return;
  }
  assert.deepEqual(result.routine, { status: "failed", error: text });
  assert.deepEqual(result.retryMinutes, [5, 15, 30]);
  assert.deepEqual(result.request, { status: "failed", error: text });
  assert.ok(result.note?.includes(text), "The note names the block.");
  assert.match(result.note ?? "", /Unblock: The failure can be temporary\. Send the request again one time/u);
  assert.equal(result.channel, text);
  assert.ok(!JSON.stringify(result).includes(RAW_ERROR), "No text shows the raw error.");
}

const requested = CASES.find(({ path, block }) => process.argv[2] === `--case=${path}/${block}`);
if (requested) {
  process.stdout.write(`\nCASE ${JSON.stringify(await runCase(requested.path, requested.block))}\n`);
  process.exit(0);
}
const waiting = [...CASES];
const results: Record<string, { passed: boolean; result?: CaseResult; failure?: string }> = {};
await Promise.all(
  Array.from({ length: 5 }, async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const name = `${next.path}/${next.block}`;
      let result: CaseResult | undefined;
      try {
        const { stdout, stderr } = await promisify(execFile)(
          process.execPath,
          [import.meta.filename, `--case=${name}`],
          { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 },
        );
        const line = stdout.split("\n").find((candidate) => candidate.startsWith("CASE "));
        assert.ok(line, "The case wrote no result.");
        const parsed: CaseResult = JSON.parse(line.slice("CASE ".length));
        result = parsed;
        check(next.path, next.block, parsed, stdout + stderr);
        results[name] = { passed: true, result };
      } catch (error) {
        const failure = error instanceof Error ? error.message.slice(0, 1_500) : String(error);
        results[name] = { passed: false, failure, ...(result ? { result } : {}) };
      }
    }
  }),
);
const passed = CASES.every(({ path, block }) => results[`${path}/${block}`]?.passed === true);
await writeProviderReport(OUT, { passed, results });
for (const [name, { passed: ok, failure }] of Object.entries(results))
  process.stdout.write(`${ok ? "PASS" : "FAIL"} ${name}${failure ? `\n${failure}` : ""}\n`);
if (!passed) process.exitCode = 1;
