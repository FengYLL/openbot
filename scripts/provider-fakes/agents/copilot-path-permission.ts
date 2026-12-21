import { logEntry, serveFakeAcpAgent } from "../acp-agent";

const UNTRUSTED_PATHS_TITLE = "Access paths outside trusted directories";
const MODELS = { availableModels: [{ modelId: "copilot-fake", name: "Copilot Fake" }], currentModelId: "copilot-fake" };

const calls: {
  toolCallId: string;
  command: string;
  paths?: string;
  title?: string;
  withoutAllowAlways?: true;
}[] = JSON.parse(process.env.FAKE_TOOL_CALLS ?? "[]");
let sessions = 0;

function selectedOption(reply: unknown): string {
  if (typeof reply !== "object" || reply === null || !("outcome" in reply)) return "none";
  const outcome = reply.outcome;
  if (typeof outcome !== "object" || outcome === null) return "none";
  return "optionId" in outcome && typeof outcome.optionId === "string" ? outcome.optionId : "cancelled";
}

serveFakeAcpAgent({
  initialize: (request, peer) =>
    peer.reply(request, {
      protocolVersion: 1,
      agentInfo: { name: "GitHub Copilot", version: "1.0.129" },
      agentCapabilities: { loadSession: true, sessionCapabilities: { close: {}, list: {} } },
      authMethods: [],
    }),
  "session/new": (request, peer) => {
    sessions += 1;
    peer.reply(request, { sessionId: `copilot-${process.pid}-${sessions}`, models: MODELS });
  },
  "session/prompt": async (request, peer) => {
    const sessionId = request.params.sessionId ?? "";
    for (const call of calls) {
      peer.update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: call.toolCallId,
        title: call.command,
        kind: "execute",
        status: "pending",
        rawInput: { command: call.command },
      });
      if (call.paths !== undefined) {
        const readReply = await peer.ask("session/request_permission", {
          sessionId,
          toolCall: {
            toolCallId: call.toolCallId,
            title: call.title ?? UNTRUSTED_PATHS_TITLE,
            kind: "read",
            status: "pending",
            rawInput: { path: call.paths },
            locations: [{ path: call.paths }],
          },
          options: [
            { optionId: "allow_once", name: "Allow", kind: "allow_once" },
            ...(call.withoutAllowAlways
              ? []
              : [{ optionId: "allow_always", name: "Always allow", kind: "allow_always" }]),
            { optionId: "reject_once", name: "Deny", kind: "reject_once" },
          ],
        });
        logEntry({ event: "permission", text: call.toolCallId, kind: "read", outcome: selectedOption(readReply) });
      }
      const executeReply = await peer.ask("session/request_permission", {
        sessionId,
        toolCall: {
          toolCallId: call.toolCallId,
          title: call.command,
          kind: "execute",
          status: "pending",
          rawInput: { command: call.command },
        },
        options: [
          { optionId: "allow_once", name: "Allow", kind: "allow_once" },
          { optionId: "reject_once", name: "Deny", kind: "reject_once" },
        ],
      });
      logEntry({ event: "permission", text: call.toolCallId, kind: "execute", outcome: selectedOption(executeReply) });
      peer.update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: call.toolCallId, status: "completed" });
    }
    peer.say(sessionId, "done");
    peer.reply(request, { stopReason: "end_turn" });
  },
});
