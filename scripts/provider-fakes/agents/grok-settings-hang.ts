import { existsSync, readFileSync } from "node:fs";
import { type AcpError, type AcpPeer, type AcpRequest, logEntry, serveFakeAcpAgent } from "../acp-agent";

if (process.argv.includes("--version")) {
  process.stdout.write("grok 1.0.92\n");
  process.exit(0);
}
const MODELS = [
  { modelId: "grok-4.5", name: "Grok 4.5" },
  { modelId: "grok-4.6", name: "Grok 4.6" },
];
const hangs = () =>
  existsSync(process.env.FAKE_CONTROL ?? "") && readFileSync(process.env.FAKE_CONTROL ?? "", "utf8").includes("hang");
const REFUSALS: Readonly<Record<string, AcpError>> = {
  "case:grok-limit-429": {
    code: -32003,
    message: "Rate limited",
    data: "API error (status 429 Too Many Requests): resource-exhausted: Grok 4.6 usage limit reached.",
  },
  "case:grok-limit-402": {
    code: -32603,
    message: "Internal error",
    data: {
      message: "API error (status 402 Payment Required): usage-limit: Grok 4.6 usage limit reached.",
      http_status: 402,
    },
  },
  "case:grok-balance": {
    code: -32603,
    message: "Internal error",
    data: {
      message: "API error (status 402 Payment Required): Grok Build usage balance exhausted.",
      http_status: 402,
    },
  },
};
let count = 0;
const setup = (request: AcpRequest, peer: AcpPeer) => {
  const sessionId =
    request.method === "session/new" ? `grok-${process.pid}-${++count}` : (request.params.sessionId ?? "");
  logEntry({ event: request.method, sessionId });
  peer.reply(request, { sessionId, models: { availableModels: MODELS, currentModelId: "grok-4.5" } });
};
const settings = (request: AcpRequest, peer: AcpPeer) => {
  logEntry({ event: request.method, hang: hangs() });
  if (hangs()) return;
  peer.reply(request, {});
};
serveFakeAcpAgent({
  initialize: (request, peer) =>
    peer.reply(request, {
      protocolVersion: 1,
      agentInfo: { name: "grok", version: "1.0.92" },
      agentCapabilities: { loadSession: true },
      authMethods: [],
    }),
  "session/new": setup,
  "session/load": setup,
  "session/resume": setup,
  "session/set_model": settings,
  "session/set_config_option": settings,
  "session/prompt": (request, peer) => {
    const text = (request.params.prompt ?? []).map((block) => block.text ?? "").join("");
    const refusal = Object.entries(REFUSALS).find(([marker]) => text.includes(marker))?.[1];
    logEntry({ event: "prompt", sessionId: request.params.sessionId ?? "" });
    if (refusal) {
      peer.fail(request, refusal);
      return;
    }
    peer.say(request.params.sessionId ?? "", "grok ok");
    peer.reply(request, { stopReason: "end_turn" });
  },
});
