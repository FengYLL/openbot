import { spawn } from "node:child_process";
import { serveFakeAcpAgent } from "../acp-agent";

const MODEL = "opencode/big-pickle";

let count = 0;
serveFakeAcpAgent({
  initialize: (request, peer) =>
    peer.reply(request, { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] }),
  "session/new": (request, peer) => {
    if (process.env.FAKE_OPENCODE_PROMPT === "signed-out")
      return peer.fail(request, { code: -32000, message: "Authentication required" });
    count += 1;
    peer.reply(request, {
      sessionId: `s-${process.pid}-${count}`,
      models: { availableModels: [{ modelId: MODEL, name: "Big Pickle" }], currentModelId: MODEL },
    });
  },
  "session/prompt": (request, peer) => {
    if (process.env.FAKE_OPENCODE_PROMPT === "empty") return peer.reply(request, { stopReason: "end_turn" });
    if (process.env.FAKE_OPENCODE_PROMPT === "exit") return process.exit(1);
    if (process.env.FAKE_OPENCODE_PROMPT === "exit-with-open-output") {
      spawn("sleep", ["0.7"], { stdio: ["ignore", "inherit", "ignore"], detached: true }).unref();
      return void setTimeout(() => process.exit(1), 50);
    }
    peer.fail(request, {
      code: -32603,
      message: process.env.FAKE_OPENCODE_ERROR_MESSAGE ?? "Internal error: Internal service failure",
      data: {
        errorName: process.env.FAKE_OPENCODE_ERROR_NAME ?? "UnknownError",
        ...(process.env.FAKE_OPENCODE_RETRY_AFTER_MS
          ? { retryAfterMs: Number(process.env.FAKE_OPENCODE_RETRY_AFTER_MS) }
          : {}),
        ...(process.env.FAKE_OPENCODE_ERROR_STATUS ? { status: Number(process.env.FAKE_OPENCODE_ERROR_STATUS) } : {}),
      },
    });
  },
});
