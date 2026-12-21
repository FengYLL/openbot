import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { serveFakeAcpAgent } from "../acp-agent";

if (process.argv.includes("--version")) {
  process.stdout.write("1.5.18\n");
  process.exit(0);
}

const MODELS = ["gemini-4-carbon", "gemini-4-argon"];
const emptySessions = Number(process.env.FAKE_ANTIGRAVITY_EMPTY_SESSIONS ?? "0");
const sessionLog = process.env.FAKE_ANTIGRAVITY_SESSION_LOG ?? "";

const failureFile = process.env.FAKE_ANTIGRAVITY_FAILURE_FILE ?? "";
const argument = (flag: string) => process.argv.find((arg) => arg.startsWith(flag))?.slice(flag.length) ?? "";

function modelLoadFailures(): string[] {
  try {
    return readFileSync(failureFile, "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

function writeCliLog(failures: readonly string[]): void {
  const folder = join(argument("--gemini-dir="), argument("--app-data-dir="), "log");
  const pid = process.env.FAKE_ANTIGRAVITY_LOG_PID ?? String(process.pid);
  mkdirSync(folder, { recursive: true });
  for (const failure of failures) {
    appendFileSync(
      join(folder, `acp-server-20261221_225446-${pid}.log`),
      `E1221 22:54:46.801046     132 server.go:947] failed to get model config: ${failure}\n`,
    );
  }
}

let count = 0;
serveFakeAcpAgent({
  initialize: (request, peer) =>
    peer.reply(request, {
      protocolVersion: 1,
      agentInfo: { name: "Antigravity ACP Server", version: "1.5.18" },
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
      authMethods: [],
    }),
  "session/new": (request, peer) => {
    count += 1;
    if (sessionLog) appendFileSync(sessionLog, "session/new\n");
    const failures = modelLoadFailures();
    if (failures.length > 0) writeCliLog(failures);
    const ids = count <= emptySessions || failures.length > 0 ? [] : MODELS;
    peer.reply(request, {
      sessionId: `agy-${process.pid}-${count}`,
      models: { availableModels: ids.map((modelId) => ({ modelId, name: modelId })), currentModelId: ids[0] ?? "" },
    });
  },
  "session/prompt": (request, peer) => peer.reply(request, { stopReason: "end_turn" }),
});
