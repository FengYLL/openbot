import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { defaultProviderModel, type McpServerConfig } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n";
import { teeLogLines } from "@openbot/logging";
import { ProviderStoppedError } from "../src/backend/agent-client";
import { ClaudeAgentClient } from "../src/backend/claude-client";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { getRecord, getString } from "../src/backend/protocol";

const OUT = resolve(import.meta.dirname, "../.openbot-build/claude-routine-no-sandbox-e2e");
const SANDBOX_ERROR =
  "Sandbox required but unavailable: feature gate off. Set sandbox.failIfUnavailable=false to run without it.";
const SANDBOX_LOG = "Claude cannot start its sandbox for a Workspace only thread.";
const OTHER_ERROR = "panic: Segmentation fault at address 0x40";
const MODEL = defaultProviderModel("claude");
const VERSION = "2.1.327";

const standInClaude = (stderr: string) => `#!${process.execPath}
if (process.argv.includes("--version")) {
  process.stdout.write(${JSON.stringify(`${VERSION} (Claude Code)\n`)});
  process.exit(0);
}
process.stderr.write(${JSON.stringify(`${stderr}\n`)}, () => process.exit(1));
`;

const commandClaude = `#!${process.execPath}
if (process.argv.includes("--version")) {
  process.stdout.write(${JSON.stringify(`${VERSION} (Claude Code)\n`)});
  process.exit(0);
}
const { randomUUID } = require("node:crypto");
const flag = process.argv.findIndex((arg) => arg === "--session-id" || arg.startsWith("--session-id="));
const given = process.argv[flag] === "--session-id" ? process.argv[flag + 1] : process.argv[flag]?.split("=")[1];
const session_id = flag < 0 ? randomUUID() : given;
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const frame = (message) => write({ ...message, uuid: randomUUID(), parent_tool_use_id: null, session_id });
const reply = (content, stop_reason) => frame({ type: "assistant", message: { id: "msg_" + randomUUID(), type: "message",
  role: "assistant", model: ${JSON.stringify(MODEL)}, content: [content], stop_reason, usage: { input_tokens: 1, output_tokens: 1 } } });
const turn = (message) => {
  const { content } = message.message;
  const { output, failed } = JSON.parse(typeof content === "string" ? content : content.find((part) => part.type === "text").text);
  const id = "toolu_" + randomUUID();
  reply({ type: "tool_use", id, name: "Bash", input: { command: "connect" } }, "tool_use");
  frame({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: output, is_error: failed }] } });
  reply({ type: "text", text: "Done." }, "end_turn");
  frame({ type: "result", subtype: "success", is_error: false, result: "Done.", duration_ms: 1, duration_api_ms: 1, num_turns: 1,
    total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, permission_denials: [] });
};
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.type === "control_request")
    write({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
  else if (message.type === "user") turn(message);
}).on("close", () => process.exit(0));
`;

const COMMAND_OUTPUTS: { output: string; failed?: boolean; warnings: number }[] = [
  { output: "ssh: connect to host 10.147.17.5 port 22: Operation not permitted", failed: true, warnings: 1 },
  { output: "ssh: connect to host 10.147.17.5 port 22: Network is unreachable\r\nexit code: 255", warnings: 1 },
  { output: "ssh: Could not resolve hostname db.example.com: Temporary failure in name resolution", warnings: 1 },
  { output: "nc: connectx to 10.147.17.5 port 5432 (tcp) failed: Operation not permitted", warnings: 1 },
  { output: "nc: connect to 10.147.17.5 port 5432 (tcp) failed: Network is unreachable", warnings: 1 },
  {
    output: 'nc: getaddrinfo for host "db.example.com" port 5432: Temporary failure in name resolution',
    warnings: 1,
  },
  {
    output: 'psql: error: connection to server at "10.147.17.5", port 5432 failed: Operation not permitted',
    warnings: 1,
  },
  {
    output: 'psql: error: connection to server at "db" (10.147.17.5), port 5432 failed: Network is unreachable',
    warnings: 1,
  },
  {
    output:
      'psql: error: could not translate host name "db.example.com" to address: Temporary failure in name resolution',
    warnings: 1,
  },
  { output: "Error: connect EPERM 10.147.17.5:5432 - Local (0.0.0.0:0)", warnings: 1 },
  { output: "Error: connect ENETUNREACH 10.147.17.5:5432 - Local (0.0.0.0:0)", warnings: 1 },
  { output: "OSError: [Errno 101] Network is unreachable", warnings: 1 },
  {
    output:
      "connect EPERM 127.0.0.1:5432 - Local (0.0.0.0:0)\nssh: connect to host 10.147.17.5 port 22: Operation not permitted",
    warnings: 1,
  },
  { output: "Error: connect EPERM 127.0.0.1:5432 - Local (0.0.0.0:0)", failed: true, warnings: 0 },
  { output: "Error: connect EPERM ::1:5432 - Local (:::0)", warnings: 0 },
  { output: "ssh: connect to host localhost port 22: Operation not permitted", failed: true, warnings: 0 },
  { output: "nc: connectx to 127.0.0.1 port 5432 (tcp) failed: Operation not permitted", warnings: 0 },
  {
    output: 'psql: error: connection to server at "localhost" (::1), port 5432 failed: Operation not permitted',
    warnings: 0,
  },
  { output: "ssh: connect to host 10.147.17.5 port 22: Connection refused", failed: true, warnings: 0 },
  { output: "touch: cannot touch '/etc/hosts': Read-only file system\nexit code: 1", warnings: 0 },
  { output: "rm: cannot remove 'file': Operation not permitted", failed: true, warnings: 0 },
];

const root = await mkdtemp(join(tmpdir(), "openbot-claude-routine-no-sandbox-"));
const workspace = join(root, "workspace");
await mkdir(workspace, { recursive: true });
const sandboxClaude = join(root, "claude-no-sandbox");
const otherClaude = join(root, "claude-other-failure");
await writeFile(sandboxClaude, standInClaude(SANDBOX_ERROR), { mode: 0o755 });
const connectingClaude = join(root, "claude-connects");
await writeFile(connectingClaude, commandClaude, { mode: 0o755 });
await writeFile(otherClaude, standInClaude(OTHER_ERROR), { mode: 0o755 });

const failedThreads = new Set<string>();
const sandboxFailures = new Map<string, () => void>();
const sandboxFailed = (threadId: string) =>
  new Promise<void>((done) => {
    if (failedThreads.has(threadId)) done();
    else sandboxFailures.set(threadId, done);
  });
const stopTee = teeLogLines(["claude-query"], (line) => {
  if (!line.includes(SANDBOX_LOG)) return;
  const threadId = /"threadId":"([^"]+)"/.exec(line)?.[1];
  if (!threadId) return;
  failedThreads.add(threadId);
  sandboxFailures.get(threadId)?.();
});
const nextTurnOfEventLoop = () => new Promise((done) => setImmediate(done));

const startThread = (client: ClaudeAgentClient, persistSession: boolean) =>
  runCauseEffect(
    client.request(
      "thread/start",
      { cwd: workspace, model: MODEL, workspaceOnly: true, persistSession, ephemeral: false },
      (value) => {
        const id = getString(getRecord(value, "thread"), "id");
        if (!id) throw new Error("thread/start returned no thread id.");
        return id;
      },
    ),
  );

const startTurn = (client: ClaudeAgentClient, threadId: string, text = "Run the routine.") =>
  runCauseEffect(client.request("turn/start", { threadId, input: [{ type: "text", text }] }, (value) => value));

const errorText = async (run: () => Promise<unknown>): Promise<string | null> => {
  try {
    await run();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

const startFailedSession = async (client: ClaudeAgentClient, persistSession: boolean) => {
  const threadId = await startThread(client, persistSession);
  await sandboxFailed(threadId);
  await nextTurnOfEventLoop();
  return threadId;
};

const sandboxClient = new ClaudeAgentClient({ executable: sandboxClaude, version: VERSION });
sandboxClient.start();
const routineThread = await startFailedSession(sandboxClient, false);
const routineError = await errorText(() => startTurn(sandboxClient, routineThread));
const routineClientRunning = sandboxClient.running;
const chatThread = await startFailedSession(sandboxClient, true);
const chatError = await errorText(() => startTurn(sandboxClient, chatThread));
await runCauseEffect(sandboxClient.releaseThread(routineThread));
const releasedError = await errorText(() => startTurn(sandboxClient, routineThread));
await runCauseEffect(sandboxClient.stop());

const otherClient = new ClaudeAgentClient({ executable: otherClaude, version: VERSION });
const otherExit = new Promise<string>((done) => otherClient.once("exit", (error) => done(error.message)));
otherClient.start();
const otherThread = await startThread(otherClient, false);
const otherExitMessage = await otherExit;
const otherClientRunning = otherClient.running;
const isRetryableStop = async (method: string) =>
  runCauseEffect(otherClient.request(method, { threadId: otherThread }, (value) => value)).then(
    () => false,
    (error: unknown) => error instanceof ProviderStoppedError,
  );
const stoppedThreadStart = await isRetryableStop("thread/start");
const stoppedThreadResume = await isRetryableStop("thread/resume");
const stoppedTurnStart = await isRetryableStop("turn/start");
const stoppedSteer = await isRetryableStop("turn/steer");
await runCauseEffect(otherClient.stop());

const connectingClient = new ClaudeAgentClient({ executable: connectingClaude, version: VERSION });
let connectionWarnings = 0;
let turnCompleted = () => {};
connectingClient.on("notification", (notification) => {
  const warning = getString(getRecord(notification, "params"), "message");
  if (notification.method === "warning" && warning === sourceText("error.agent.claudeSandboxConnectionBlocked"))
    connectionWarnings += 1;
  if (notification.method === "turn/completed") turnCompleted();
});
connectingClient.start();
const connectingThread = await startThread(connectingClient, true);
const connections: { output: string; expected: number; warnings: number }[] = [];
for (const { output, failed = false, warnings } of COMMAND_OUTPUTS) {
  connectionWarnings = 0;
  const completed = new Promise<void>((done) => {
    turnCompleted = done;
  });
  await startTurn(connectingClient, connectingThread, JSON.stringify({ output, failed }));
  await completed;
  connections.push({ output, expected: warnings, warnings: connectionWarnings });
}
await runCauseEffect(connectingClient.stop());

const app: McpServerConfig = {
  id: "reports",
  name: "reports",
  transport: "http",
  enabled: true,
  command: "",
  args: [],
  env: [],
  envPassthrough: [],
  workingDirectory: "",
  url: "http://127.0.0.1:9/mcp",
  headers: [],
};
const appClient = new ClaudeAgentClient(
  { executable: otherClaude, version: VERSION },
  undefined,
  undefined,
  30_000,
  () => [app],
);
const appExit = new Promise<string>((done) => appClient.once("exit", (error) => done(error.message)));
appClient.start();
const appStartFailure = await startThread(appClient, false)
  .then(async (threadId) => {
    await appExit;
    await startTurn(appClient, threadId);
    return null;
  })
  .catch((error: unknown) => error);
const appExitMessage = await appExit;
await runCauseEffect(appClient.stop());

stopTee();
await rm(root, { recursive: true, force: true });

const checks = {
  routineTurnShowsNoSandboxText: routineError === sourceText("error.agent.claudeNoSandbox"),
  routineClientKeepsRunning: routineClientRunning,
  keptChatSessionOpensAgain: chatError === null,
  releasedRoutineSessionIsForgotten: releasedError === `Unknown Claude thread: ${routineThread}`,
  otherStartupFailureStopsClient: !otherClientRunning && otherExitMessage.length > 0,
  stoppedBeforeStartCanRetry: stoppedThreadStart && stoppedThreadResume && stoppedTurnStart,
  stoppedSteerCannotRetry: !stoppedSteer,
  stoppedBeforeStartWithAppCanRetry: appStartFailure instanceof ProviderStoppedError,
  startupFailureWithAppIsReported: appExitMessage.includes(OTHER_ERROR),
  blockedConnectionsWarnOnce: connections.every(({ expected, warnings }) => warnings === expected),
};
const report = { routineError, chatError, releasedError, otherExitMessage, connections, checks };
await mkdir(OUT, { recursive: true });
await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
const failed = Object.entries(checks).filter(([, passed]) => !passed);
if (failed.length) {
  process.stderr.write(`Failed checks: ${failed.map(([name]) => name).join(", ")}\n`);
  process.exit(1);
}
process.exit(0);
