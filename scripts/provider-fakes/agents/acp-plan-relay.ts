import { existsSync } from "node:fs";
import { type AcpParams, logEntry, serveFakeAcpAgent } from "../acp-agent";

if (process.argv.includes("--version")) {
  process.stdout.write(`${process.env.FAKE_VERSION ?? "1.0.0"}\n`);
  process.exit(0);
}

type McpServers = NonNullable<AcpParams["mcpServers"]>;

const RELEASE_POLL_MS = 50;
const sessionServers = new Map<string, McpServers>();

async function callMcp({ url, headers = [] }: McpServers[number], method: string, params: unknown): Promise<void> {
  if (!url) return;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...Object.fromEntries(headers.map(({ name, value }) => [name, value])),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  await response.text();
}

async function connectMcpServers(sessionId: string, servers: McpServers = []): Promise<void> {
  sessionServers.set(sessionId, servers);
  for (const server of servers)
    await callMcp(server, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "relay", version: "1.0.0" },
    });
}

async function askTeammates(sessionId: string, requests: readonly (readonly [string, string])[]): Promise<void> {
  const server = sessionServers.get(sessionId)?.find(({ name }) => name === "openbot");
  if (!server) return;
  for (const [recipient, text] of requests)
    await callMcp(server, "tools/call", {
      name: "send_message",
      arguments: { recipientAgentIds: [recipient], text, expectsReply: true },
    });
}

function whenReleased(run: () => void): void {
  if (existsSync(process.env.FAKE_RELEASE ?? "")) run();
  else setTimeout(() => whenReleased(run), RELEASE_POLL_MS);
}

let sessions = 0;
serveFakeAcpAgent({
  initialize: (request, peer) =>
    peer.reply(request, {
      protocolVersion: 1,
      agentInfo: { name: "relay", version: "1.0.0" },
      agentCapabilities: { loadSession: true },
    }),
  "session/new": (request, peer) => {
    sessions += 1;
    const sessionId = `s-${process.pid}-${sessions}`;
    void connectMcpServers(sessionId, request.params.mcpServers).then(() =>
      peer.reply(request, {
        sessionId,
        models: { availableModels: [{ modelId: "relay", name: "Relay" }], currentModelId: "relay" },
      }),
    );
  },
  "session/load": (request, peer) =>
    void connectMcpServers(request.params.sessionId ?? "", request.params.mcpServers).then(() =>
      peer.reply(request, {}),
    ),
  "session/prompt": (request, peer) => {
    const sessionId = request.params.sessionId;
    const text = (request.params.prompt ?? [])
      .filter((block) => block.type === "text")
      .map((block) => block.text ?? "")
      .join(" ");
    logEntry({ method: "session/prompt", text });
    if (text.includes("DISPATCH"))
      peer.update(sessionId, {
        sessionUpdate: "plan",
        entries: [{ content: "Wait for the webhook result", priority: "medium", status: "in_progress" }],
      });
    const [, quick, slow] = /TEAM (\S+) (\S+)/u.exec(text) ?? [];
    const finish = () => {
      if (text.includes("ANSWER") || (quick && slow)) peer.say(sessionId, "Done.");
      peer.reply(request, { stopReason: "end_turn" });
    };
    if (sessionId && quick && slow)
      void askTeammates(sessionId, [
        [quick, "ANSWER now"],
        [slow, "HOLD, then ANSWER"],
      ]).then(finish);
    else if (text.includes("HOLD")) whenReleased(finish);
    else finish();
  },
});
