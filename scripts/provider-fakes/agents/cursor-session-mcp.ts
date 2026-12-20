import { spawn } from "node:child_process";
import { type AcpPeer, type AcpRequest, logEntry, serveFakeAcpAgent } from "../acp-agent";

const MODEL = { value: "gpt-5.6-sol[context=272k,reasoning=medium,fast=false]", name: "GPT-5.6 Sol" };

let count = 0;

const sessionSetup = () => ({
  configOptions: [
    { id: "model", name: "Model", category: "model", type: "select", currentValue: MODEL.value, options: [MODEL] },
  ],
  models: { availableModels: [{ modelId: MODEL.value, name: MODEL.name }], currentModelId: MODEL.value },
});

function startServers(request: AcpRequest, sessionId: string): void {
  for (const server of request.params.mcpServers ?? []) {
    if (!server.command) continue;
    const child = spawn(server.command, server.args ?? [], { stdio: "ignore" });
    logEntry({ method: request.method, sessionId, server: server.name, pid: child.pid ?? null, agentPid: process.pid });
  }
}

function openSession(request: AcpRequest, peer: AcpPeer, sessionId: string, created: boolean): void {
  startServers(request, sessionId);
  peer.reply(request, created ? { sessionId, ...sessionSetup() } : sessionSetup());
}

serveFakeAcpAgent({
  initialize: (request, peer) =>
    peer.reply(request, {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
      authMethods: [],
    }),
  "session/new": (request, peer) => {
    count += 1;
    openSession(request, peer, `s-${process.pid}-${count}`, true);
  },
  "session/load": (request, peer) => openSession(request, peer, request.params.sessionId ?? "", false),
  "session/close": (request, peer) =>
    peer.fail(request, { code: -32601, message: '"Method not found": session/close' }),
  "session/set_config_option": (request, peer) => peer.reply(request, { configOptions: sessionSetup().configOptions }),
  "session/prompt": (request, peer) => {
    peer.say(request.params.sessionId, "OK");
    peer.reply(request, { stopReason: "end_turn" });
  },
});
