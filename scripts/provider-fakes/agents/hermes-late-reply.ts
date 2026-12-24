import type { AcpPeer } from "../acp-agent";
import { logEntry, serveFakeAcpAgent } from "../acp-agent";

const LATE_MS = 500;
const RESULTS: Readonly<Record<string, string>> = {
  DELEGATE: '{"status": "dispatched", "mode": "background", "count": 1, "delegation_id": "deleg_1"}',
  COMMAND: "terminal result\n- **output:** Background process started\n- **notify_on_complete:** True\n- **pid:** 1",
  INLINE: "Delegation results: 1 task in 8.41s",
};

let activePeer: AcpPeer | null = null;
let sessions = 0;
let ids = 0;
let ownTurn: { sessionId: string | undefined; messageId: string } | null = null;

function nextId(kind: string): string {
  ids += 1;
  return `${kind}-${ids}`;
}

const pause = (ms: number) => new Promise((next) => setTimeout(next, ms));

function chunk(peer: AcpPeer, sessionId: string | undefined, messageId: string, text: string): void {
  peer.update(sessionId, { sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } });
}

async function lateTurn(peer: AcpPeer, sessionId: string | undefined, shownId: string): Promise<void> {
  await pause(LATE_MS);
  peer.say(sessionId, "A Hermes service notice.");
  chunk(peer, sessionId, shownId, "The end of the shown reply.");
  await pause(LATE_MS);
  const messageId = nextId("late");
  chunk(peer, sessionId, messageId, "The subagent finished. ");
  await pause(LATE_MS);
  chunk(peer, sessionId, messageId, "The project has 42 files.");
}

async function stoppedTurn(peer: AcpPeer, sessionId: string | undefined): Promise<void> {
  await pause(LATE_MS);
  const messageId = nextId("late");
  ownTurn = { sessionId, messageId };
  chunk(peer, sessionId, messageId, "Late work ");
}

async function goOnAfterStop(peer: AcpPeer): Promise<void> {
  if (!ownTurn) return;
  const { sessionId, messageId } = ownTurn;
  chunk(peer, sessionId, messageId, "goes on. ");
  const toolCallId = nextId("call");
  peer.update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: "terminal: ls", kind: "execute" });
  chunk(peer, sessionId, nextId("late"), "A second message.");
  const answer = await peer.ask("session/request_permission", {
    sessionId,
    toolCall: { toolCallId: nextId("edit-approval"), title: "Write a file", kind: "edit" },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
  });
  logEntry({ event: "permission", answer: JSON.stringify(answer) });
}

serveFakeAcpAgent(
  {
    initialize: (request, peer) =>
      peer.reply(request, {
        protocolVersion: 1,
        agentInfo: { name: process.env.FAKE_AGENT_NAME ?? "hermes-agent", version: "1.0.3" },
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, list: {} } },
      }),
    "session/new": (request, peer) => {
      sessions += 1;
      peer.reply(request, {
        sessionId: `s-${process.pid}-${sessions}`,
        models: { availableModels: [{ modelId: "scripted", name: "Scripted" }], currentModelId: "scripted" },
      });
    },
    "session/prompt": (request, peer) => {
      activePeer = peer;
      const { sessionId } = request.params;
      const words = (request.params.prompt ?? []).flatMap((block) => (block.text ?? "").split(/\s+/u));
      const work = Object.keys(RESULTS).find((word) => words.includes(word));
      const messageId = nextId("reply");
      if (work) {
        const toolCallId = nextId("call");
        peer.update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: `tool: ${work}`, kind: "execute" });
        peer.update(sessionId, {
          sessionUpdate: "tool_call_update",
          toolCallId,
          status: "completed",
          content: [{ type: "content", content: { type: "text", text: RESULTS[work] ?? "" } }],
        });
      }
      if (words.includes("PING") && ownTurn) chunk(peer, sessionId, ownTurn.messageId, "The rest of the late work. ");
      chunk(peer, sessionId, messageId, words.includes("PING") ? "PONG" : "Started.");
      peer.reply(request, { stopReason: "end_turn" });
      if (words.includes("LATE")) void lateTurn(peer, sessionId, messageId);
      if (words.includes("STOP")) void stoppedTurn(peer, sessionId);
    },
  },
  {
    onRequest: (request) => logEntry({ event: request.method }),
    onNotification: (method, params) => {
      logEntry({ event: method, session: params.sessionId });
      if (method === "session/cancel" && activePeer) void goOnAfterStop(activePeer);
    },
  },
);
