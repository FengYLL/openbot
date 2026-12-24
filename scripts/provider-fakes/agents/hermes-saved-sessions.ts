import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logEntry, serveFakeAcpAgent } from "../acp-agent";

const store = process.env.FAKE_STORE ?? "";
const args = process.argv.slice(2);
const command = args.indexOf("sessions");

if (command >= 0) {
  const sessionId = args[command + 2] ?? "";
  const path = join(store, sessionId);
  logEntry({ event: "command", args });
  if (!existsSync(path)) {
    process.stdout.write(`No session '${sessionId}'. Run: hermes sessions list to find the id.\n`);
    process.exit(1);
  }
  if (readFileSync(path, "utf8").includes("BUSY")) {
    writeFileSync(path, "");
    process.stdout.write(
      `Cannot delete active session: session '${sessionId}' (or a delegate child) has an active turn lease or compression lock\n`,
    );
    process.exit(1);
  }
  rmSync(path);
  process.stdout.write(`Deleted session '${sessionId}'.\n`);
  process.exit(0);
}

mkdirSync(store, { recursive: true });
let sessions = 0;
serveFakeAcpAgent({
  initialize: (request, peer) =>
    peer.reply(request, {
      protocolVersion: 1,
      agentInfo: { name: "hermes-agent", version: "1.0.3" },
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { close: {}, resume: {}, ...(process.env.FAKE_DELETES ? { delete: {} } : {}) },
      },
    }),
  "session/new": (request, peer) => {
    sessions += 1;
    const sessionId = `local-${process.pid}-${sessions}`;
    writeFileSync(join(store, sessionId), "");
    logEntry({ event: "created", sessionId });
    peer.reply(request, {
      sessionId,
      models: { availableModels: [{ modelId: "scripted", name: "Scripted" }], currentModelId: "scripted" },
    });
  },
  "session/delete": (request, peer) => {
    rmSync(join(store, request.params.sessionId ?? ""), { force: true });
    peer.reply(request, {});
  },
  "session/prompt": (request, peer) => {
    const text = (request.params.prompt ?? []).map((block) => block.text ?? "").join(" ");
    writeFileSync(join(store, request.params.sessionId ?? ""), text);
    if (text.includes("FAIL")) {
      peer.fail(request, { code: -32603, message: "Internal error" });
      return;
    }
    peer.say(request.params.sessionId, "Done.");
    peer.reply(request, { stopReason: "end_turn" });
  },
});
