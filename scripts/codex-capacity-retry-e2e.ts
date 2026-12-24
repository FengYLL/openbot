import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { agentProviderName } from "@openbot/contracts/agent-providers";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { TRANSLATED_LOCALES } from "@openbot/i18n";
import { sourceText } from "@openbot/i18n/source";
import { teeLogLines } from "@openbot/logging";
import type { CauseCode } from "@openbot/telemetry";
import { userErrorMessage } from "@openbot/user-errors";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { getString, isRecord } from "../src/backend/protocol";
import { completeLines } from "./complete-lines";

const OUT = resolve(import.meta.dirname, "../.openbot-build/codex-capacity-retry-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-capacity-retry-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const logPath = join(root, "protocol.jsonl");
const controlPath = join(root, "control.json");
const fakeCodex = join(root, "codex");
const AT_CAPACITY = "Selected model is at capacity. Please try a different model.";
const DISCONNECTED = "stream disconnected before completion: Connection reset by peer (os error 54)";
const NOTICE = sourceText("error.backend.providerModelAtCapacity");
const RETRYING = sourceText("error.backend.providerRetrying", { attempts: "3" });
const NETWORK = sourceText("error.backend.providerRetryingNetwork", { attempts: "3" });
const NETWORK_AGAIN = sourceText("error.backend.providerRetryingNetwork", { attempts: "4" });
const TIMEOUT = sourceText("error.backend.providerRetryingTimeout", { attempts: "3" });
const RATE_LIMITED = sourceText("error.backend.providerRetryingRateLimited", { attempts: "3" });
const SERVER_ERROR = sourceText("error.backend.providerRetryingServerError", { attempts: "3" });
const SIGN_IN = sourceText("error.backend.providerRetryingSignIn", { attempts: "3" });
const SECRET = `sk-proj-${"a1B2c3D4".repeat(5)}`;
const PROVIDER = agentProviderName("codex");
const RECOVERED = sourceText("status.provider.retryRecovered", { provider: PROVIDER });
const COMMAND_RUNS = sourceText("status.agent.commandRunning", { program: "npm" });
const REVIEWING = sourceText("status.agent.toolResultReviewing");
const UNREACHABLE_AGAIN = sourceText("status.provider.retryUnreachableAgain", { provider: PROVIDER });
const STATUS_KINDS: Record<string, string> = {
  network: "unreachable",
  timeout: "server error",
  rate_limit: "server error",
  provider_unavailable: "server error",
};

interface Retry {
  info: "disconnected" | "overloaded" | "badRequest";
  details: string | null;
  status?: number;
}
const failed = (details: string | null, status?: number): Retry => ({
  info: "disconnected",
  details,
  ...(status === undefined ? {} : { status }),
});
const thrice = (retry: Retry): Retry[] => [retry, retry, retry];
const capacity: Retry = { info: "disconnected", details: AT_CAPACITY };
const reset: Retry = { info: "disconnected", details: DISCONNECTED };
type Work = "output" | "image" | "command" | "commandOutput" | "commandEnds" | "poll";
type Step = Retry | "waiting" | Work;
const WORK: ReadonlySet<unknown> = new Set<Work>([
  "output",
  "image",
  "command",
  "commandOutput",
  "commandEnds",
  "poll",
]);
const isRetry = (step: Step): step is Retry | "waiting" => !WORK.has(step);

function expectedProgress(retries: Step[], retryLogLines: string[]): string[] {
  const progress: string[] = [];
  const logged = [...retryLogLines];
  let shown = false;
  for (const [index, step] of retries.entries()) {
    if (!isRetry(step)) {
      if (shown) progress.push("recovered");
      shown = false;
      continue;
    }
    const line = logged.shift() ?? "";
    if (line.includes('"atCapacity":true')) continue;
    shown = true;
    const cause = /"causeCode":"(\w+)"/u.exec(line)?.[1] ?? "none";
    if (step === "waiting") progress.push(UNREACHABLE_AGAIN);
    else progress.push(`retry ${index + 2}/5 ${STATUS_KINDS[cause] ?? "neutral"}`);
  }
  return progress;
}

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
  process.stdout.write("codex-cli 0.167.2\\n");
  process.exit(0);
}
const log = (entry) => fs.appendFileSync(process.env.OPENBOT_FAKE_CODEX_LOG, JSON.stringify(entry) + "\\n");
const control = () => JSON.parse(fs.readFileSync(process.env.OPENBOT_FAKE_CODEX_CONTROL, "utf8"));
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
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
    case "thread/start":
    case "thread/resume": {
      const threadId = message.method === "thread/start" ? "thread-" + (++threads) : params.threadId;
      return write({ id: message.id, result: { thread: { id: threadId, turns: [] } } });
    }
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const { retries } = control();
      const turnId = "turn-" + (++turns);
      const threadId = params.threadId;
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
      for (const [index, retry] of retries.entries()) {
        if (retry === "output") {
          write({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId: "message-" + turnId, delta: "Done." } });
          continue;
        }
        if (retry === "image") {
          write({ method: "item/started", params: { threadId, turnId, item: { type: "imageGeneration", id: "image-" + turnId + "-" + index, status: "in_progress", revisedPrompt: null, result: "" } } });
          continue;
        }
        const commandItem = { type: "commandExecution", id: "command-" + turnId, command: "npm run build", cwd: "/", processId: "7", status: "inProgress", commandActions: [], aggregatedOutput: null, exitCode: null };
        if (retry === "command") {
          write({ method: "item/started", params: { threadId, turnId, item: commandItem } });
          continue;
        }
        if (retry === "commandOutput") {
          write({ method: "item/commandExecution/outputDelta", params: { threadId, turnId, itemId: commandItem.id, delta: "step" } });
          continue;
        }
        if (retry === "commandEnds") {
          write({ method: "item/completed", params: { threadId, turnId, item: { ...commandItem, status: "completed", aggregatedOutput: "built", exitCode: 0 } } });
          continue;
        }
        if (retry === "poll") {
          write({ method: "item/commandExecution/terminalInteraction", params: { threadId, turnId, itemId: commandItem.id, processId: "7", stdin: "" } });
          write({ method: "thread/tokenUsage/updated", params: { threadId, turnId, tokenUsage: { total: { totalTokens: 2, inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, reasoningOutputTokens: 0 }, last: { totalTokens: 2, inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, reasoningOutputTokens: 0 }, modelContextWindow: 200000 } } });
          continue;
        }
        if (retry === "waiting") {
          write({ method: "error", params: { error: { message: "Reconnecting... waiting for network", codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: null } }, additionalDetails: "Connection failed: error sending request" }, willRetry: true, threadId, turnId } });
          continue;
        }
        const error = {
          message: "Reconnecting... " + (index + 2) + "/5",
          codexErrorInfo:
            retry.info === "overloaded" ? "serverOverloaded" : retry.info === "badRequest" ? "badRequest" : { responseStreamDisconnected: { httpStatusCode: retry.status ?? null } },
          additionalDetails: retry.details,
        };
        write({ method: "error", params: { error, willRetry: true, threadId, turnId } });
      }
      const wait = setInterval(() => {
        if (control().release !== true) return;
        clearInterval(wait);
        const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
        write({ method: "item/completed", params: { threadId, turnId, item } });
        write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
      }, 20);
      return;
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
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
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface CaseReport {
  name: string;
  retries: Step[];
  statusDuringRetries: string;
  finalStatus: string;
  turnStarts: number;
  errorEvents: { code: string; message: string }[];
  activityProgress: string[];
  outputAndNotices: string[];
  retryLogLines: string[];
  warningCauses: string[];
  passed: boolean;
}

const report: { notice: string; cases: CaseReport[]; passed: boolean; error?: string } = {
  notice: NOTICE,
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

function turnStarts(threadId: string): number {
  return completeLines(readFileSync(logPath, "utf8"))
    .filter(Boolean)
    .map((line): unknown => JSON.parse(line))
    .filter(
      (entry) =>
        isRecord(entry) &&
        getString(entry, "method") === "turn/start" &&
        isRecord(entry.params) &&
        getString(entry.params, "threadId") === threadId,
    ).length;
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
});
const errorEvents: { agentId: string | null; code: string; message: string }[] = [];
const outputAndNotices: { agentId: string; entry: string }[] = [];
const activityProgress: { agentId: string; entry: string }[] = [];
const retryStarts = new Map<string, number>();
agents.on("event", (event) => {
  if (event.type === "turn-progress") {
    const retry = event.retry;
    const start = retryStarts.get(event.agentId);
    if (retry && start === undefined) retryStarts.set(event.agentId, retry.startedAt);
    if (!retry) retryStarts.delete(event.agentId);
    const counts = retry
      ? { provider: PROVIDER, attempt: retry.attempt, maxAttempts: retry.maxAttempts }
      : { provider: PROVIDER, attempt: 0, maxAttempts: 0 };
    const kinds = new Map([
      [sourceText("status.provider.retryUnreachable", counts), "unreachable"],
      [sourceText("status.provider.retryServerError", counts), "server error"],
      [sourceText("status.provider.retryNow", { provider: PROVIDER }), "neutral"],
    ]);
    const keptStart = start === undefined || retry?.startedAt === start;
    const kind = kinds.get(event.detail) ?? event.detail;
    const entry = retry
      ? `retry ${retry.attempt}/${retry.maxAttempts} ${kind}${keptStart ? "" : " new start"}`
      : event.detail === RECOVERED
        ? "recovered"
        : event.detail;
    activityProgress.push({ agentId: event.agentId, entry });
  }
  if (event.type === "error") {
    errorEvents.push({ agentId: event.agentId ?? null, code: event.code, message: event.message });
    if (event.agentId) outputAndNotices.push({ agentId: event.agentId, entry: event.message });
  }
  if (event.type === "conversation-delta") outputAndNotices.push({ agentId: event.agentId, entry: "output" });
});
const warningCauses: { agentId: string | undefined; causeCode: string }[] = [];
agents.on("failure", (failure) => {
  if (failure.code === "agent_warning") warningCauses.push({ agentId: failure.agentId, causeCode: failure.causeCode });
});
const logLines: string[] = [];
const stopLog = teeLogLines(["turn-lifecycle"], (line) => logLines.push(line));

try {
  await runCauseEffect(agents.initialize());

  for (const message of [RETRYING, NETWORK, TIMEOUT, RATE_LIMITED, SERVER_ERROR, SIGN_IN]) {
    const shown = TRANSLATED_LOCALES.map((locale) => userErrorMessage(message, "FALLBACK", locale));
    assert.equal(shown[TRANSLATED_LOCALES.indexOf("en")], message);
    assert.equal(new Set(shown).size, TRANSLATED_LOCALES.length, `A language does not translate: ${message}`);
    for (const text of shown) {
      assert.ok(text.includes("3") && text.length <= 300, `The notice is not complete: ${text}`);
      assert.equal(userErrorMessage(text, "FALLBACK"), text, `The app replaces this notice: ${text}`);
    }
  }

  const cases: {
    name: string;
    retries: Step[];
    notices: string[];
    causes: CauseCode[];
    order?: string[];
    activity?: string[];
  }[] = [
    {
      name: "model at capacity",
      retries: [capacity, capacity, capacity],
      notices: [NOTICE],
      causes: ["provider_unavailable"],
    },
    {
      name: "server overloaded info",
      retries: [{ info: "overloaded", details: null }],
      notices: [NOTICE],
      causes: ["provider_unavailable"],
    },
    { name: "connection reset", retries: [reset, reset], notices: [], causes: [] },
    {
      name: "capacity, then connection resets",
      retries: [capacity, reset, reset],
      notices: [NOTICE, NETWORK],
      causes: ["provider_unavailable", "network"],
    },
    {
      name: "connection resets, output, connection resets",
      retries: [reset, reset, reset, "output", reset, reset, reset],
      notices: [NETWORK, NETWORK_AGAIN],
      causes: ["network", "network"],
    },
    {
      name: "single connection resets with output between them",
      retries: [reset, "output", reset, "output", reset],
      notices: [NETWORK],
      causes: ["network"],
    },
    {
      name: "output, then capacity",
      retries: ["output", capacity],
      notices: [NOTICE],
      causes: ["provider_unavailable"],
      order: ["output", NOTICE],
    },
    { name: "request_timeout", retries: thrice(failed("request_timeout")), notices: [TIMEOUT], causes: ["timeout"] },
    {
      name: "idle timeout in a dropped stream",
      retries: thrice(failed("stream disconnected before completion: idle timeout waiting for SSE")),
      notices: [TIMEOUT],
      causes: ["timeout"],
    },
    {
      name: "429 in the text",
      retries: thrice(failed("unexpected status 429 Too Many Requests: slow down")),
      notices: [RATE_LIMITED],
      causes: ["rate_limit"],
    },
    {
      name: "429 only in the status",
      retries: thrice(failed(DISCONNECTED, 429)),
      notices: [RATE_LIMITED],
      causes: ["rate_limit"],
    },
    {
      name: "502",
      retries: thrice(
        failed("unexpected status 502 Bad Gateway, url: https://chatgpt.com/backend-api/codex/responses"),
      ),
      notices: [SERVER_ERROR],
      causes: ["provider_unavailable"],
    },
    ...[
      "The server had an error while processing your request. Sorry about that!",
      "An error occurred while processing your request. You can retry your request, or contact us through our help center at help.openai.com if the error persists.",
      "response.failed event received",
    ].map((text) => ({
      name: `server error in the stream: ${text.slice(0, 24)}`,
      retries: thrice(failed(`stream disconnected before completion: ${text}`)),
      notices: [SERVER_ERROR],
      causes: ["provider_unavailable" as const],
    })),
    ...[
      "stream closed before response.completed",
      "Transport error: network error: error decoding response body",
      "websocket closed by server before response.completed",
    ].map((text) => ({
      name: `lost connection: ${text.slice(0, 24)}`,
      retries: thrice(failed(`stream disconnected before completion: ${text}`)),
      notices: [NETWORK],
      causes: ["network" as const],
    })),
    {
      name: "connection refused",
      retries: thrice(failed("Connection failed: error sending request")),
      notices: [NETWORK],
      causes: ["network"],
    },
    {
      name: "unknown server text in the stream",
      retries: thrice(failed("stream disconnected before completion: The answer had an odd shape.")),
      notices: [RETRYING],
      causes: ["unknown"],
    },
    {
      name: "401 with a key in the text",
      retries: thrice(failed(`unexpected status 401 Unauthorized: key ${SECRET}`)),
      notices: [SIGN_IN],
      causes: ["authentication"],
    },
    {
      name: "unknown cause",
      retries: thrice({ info: "badRequest", details: "The answer had an odd shape." }),
      notices: [RETRYING],
      causes: ["unknown"],
    },
    { name: "a generated image ends the retry status", retries: [reset, "image"], notices: [], causes: [] },
    {
      name: "a poll of a running command ends the retry status",
      retries: ["command", reset, "commandOutput", "poll"],
      notices: [],
      causes: [],
      activity: [COMMAND_RUNS, "retry 3/5 unreachable", "recovered"],
    },
    {
      name: "a command that ends keeps the retry status",
      retries: ["command", reset, "commandEnds", reset, "output"],
      notices: [],
      causes: [],
      activity: [COMMAND_RUNS, "retry 3/5 unreachable", `retry 3/5 ${REVIEWING}`, "retry 5/5 unreachable", "recovered"],
    },
    {
      name: "a command that ends keeps the status of a retry with no count",
      retries: ["command", "waiting", "commandEnds", "output"],
      notices: [],
      causes: [],
      activity: [COMMAND_RUNS, UNREACHABLE_AGAIN, REVIEWING, UNREACHABLE_AGAIN, "recovered"],
    },
    { name: "waiting for the network, with no count", retries: ["waiting", "output"], notices: [], causes: [] },
    {
      name: "different causes, the last one shows",
      retries: [reset, failed("unexpected status 502 Bad Gateway"), failed("request timed out")],
      notices: [TIMEOUT],
      causes: ["timeout"],
    },
  ];

  for (const [index, entry] of cases.entries()) {
    await writeFile(controlPath, JSON.stringify({ retries: entry.retries, release: null }));
    const firstLogLine = logLines.length;
    const agent = await runCauseEffect(
      agents.createAgent({
        name: `Capacity ${index + 1}`,
        description: "Checks the Codex retry notice.",
        avatarSeed: `capacity-${index}`,
        avatarHue: null,
        initialMessage: "First message.",
      }),
    );
    const agentEvents = () => errorEvents.filter((event) => event.agentId === agent.id);
    const retryLines = () =>
      logLines.slice(firstLogLine).filter((line) => line.includes("A provider retries a request."));
    await waitFor("all retries", () => retryLines().length === entry.retries.filter(isRetry).length);
    const running = agents
      .listQueue(agent.id)
      .deliveries.find((item) => item.status !== "completed" && item.status !== "failed");
    const statusDuringRetries = running?.status ?? "ended";
    await writeFile(controlPath, JSON.stringify({ retries: entry.retries, release: true }));
    const delivery = await waitFor("the message to end", () =>
      agents.listQueue(agent.id).deliveries.find((item) => item.status === "completed" || item.status === "failed"),
    );
    const result: CaseReport = {
      name: entry.name,
      retries: entry.retries,
      statusDuringRetries,
      finalStatus: delivery.status,
      turnStarts: turnStarts(store.activeProviderSession(agent.id)?.externalSessionId ?? "missing"),
      errorEvents: agentEvents().map(({ code, message }) => ({ code, message })),
      activityProgress: activityProgress.filter((item) => item.agentId === agent.id).map((item) => item.entry),
      outputAndNotices: outputAndNotices.filter((item) => item.agentId === agent.id).map((item) => item.entry),
      retryLogLines: retryLines(),
      warningCauses: warningCauses.filter((item) => item.agentId === agent.id).map((item) => item.causeCode),
      passed: false,
    };
    report.cases.push(result);
    assert.notEqual(result.statusDuringRetries, "ended", `${entry.name}: the turn ended before the check`);
    assert.equal(result.finalStatus, "completed", `${entry.name}: the turn did not complete`);
    assert.equal(result.turnStarts, 1, `${entry.name}: OpenBot started the turn again`);
    assert.deepEqual(
      result.retryLogLines.map((line) => line.includes('"atCapacity":true')),
      entry.retries
        .filter(isRetry)
        .map((retry) => retry === capacity || (retry !== "waiting" && retry.info === "overloaded")),
      `${entry.name}: the log has the wrong cause`,
    );
    assert.deepEqual(
      result.errorEvents,
      entry.notices.map((message) => ({ code: "agent_warning", message })),
      `${entry.name}: the wrong notices showed`,
    );
    assert.deepEqual(result.warningCauses, entry.causes, `${entry.name}: the diagnostics have the wrong cause`);
    assert.ok(
      result.retryLogLines.every((line) => line.includes('"causeCode":') && line.includes('"message":')),
      `${entry.name}: the log has no cause`,
    );
    assert.ok(!result.retryLogLines.join("\n").includes(SECRET), `${entry.name}: the log shows a key`);
    assert.deepEqual(
      result.activityProgress,
      entry.activity ?? expectedProgress(entry.retries, result.retryLogLines),
      `${entry.name}: the activity line showed the wrong retry status`,
    );
    if (entry.order)
      assert.deepEqual(result.outputAndNotices, entry.order, `${entry.name}: the output came after the notice`);
    result.passed = true;
  }
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  stopLog();
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
