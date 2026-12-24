import { existsSync } from "node:fs";
import { type AcpParams, type AcpPeer, logEntry, serveFakeAcpAgent } from "../acp-agent";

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
  for (const server of servers) {
    await callMcp(server, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "relay", version: "1.0.0" },
    });
    await callMcp(server, "tools/list", {});
  }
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

const FILE_PARTS = 4;
const readers = new Map<string, { kind: string; part: number }>();

const STEP_LIST_TEXTS: Readonly<Record<string, string>> = {
  CLOSEDSTEPS: "All steps are done.",
  CLOSEDWORKEDSTEPS: "I will mark it as done.",
  WORKEDSTEPS: "I marked OPS-12 as done.",
  RESULTSTEPS: "The plan was updated on 3 May.",
};
let stepLists = 0;

function updateSteps(peer: AcpPeer, sessionId: string, status: "in_progress" | "done"): void {
  stepLists += 1;
  const toolCallId = `steps-${stepLists}`;
  peer.update(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId,
    title: "Run update_steps",
    kind: "other",
    status: "in_progress",
    rawInput: { steps: [{ title: "Read the notes", status }] },
  });
  peer.update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
}

function readNotes(peer: AcpPeer, sessionId: string, text: string): string | null {
  const [, asked] = /READ (\w+)/u.exec(text) ?? [];
  const reader = readers.get(sessionId) ?? (asked ? { kind: asked, part: 0 } : undefined);
  if (!reader || !(asked || text.includes("Automatic continuation"))) return null;
  reader.part = asked ? 1 : reader.part + 1;
  readers.set(sessionId, reader);
  if (reader.kind.endsWith("STEPS")) {
    updateSteps(peer, sessionId, "in_progress");
    if (reader.kind === "OPENSTEPS" && asked) return "The user wants the notes. Now I will check part 2 of the file.";
    if (reader.kind.startsWith("CLOSED") && asked) return "The notes say hello.";
    if ((reader.kind === "WORKEDSTEPS" || reader.kind === "RESULTSTEPS") && asked) return "Part 1 is ready.";
    if (reader.kind.includes("WORKED"))
      peer.update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: `edit-${text.length}`,
        title: "Edit list",
        kind: "edit",
        status: "completed",
      });
    peer.say(sessionId, STEP_LIST_TEXTS[reader.kind] ?? "The notes say hello.");
    updateSteps(peer, sessionId, "done");
    return "";
  }
  const last = reader.part > FILE_PARTS;
  if (last && reader.kind === "EMPTY") return "";
  peer.say(sessionId, `Opening part ${reader.part}.`);
  peer.update(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId: `read-${reader.part}-${text.length}`,
    title: `Read part ${reader.part}`,
    kind: "read",
    status: "completed",
  });
  if (reader.kind === "PLAN")
    peer.update(sessionId, {
      sessionUpdate: "plan",
      entries: [{ content: "Read all parts", priority: "medium", status: last ? "completed" : "in_progress" }],
    });
  if (last) return "The notes say hello.";
  if (reader.kind === "QUOTE") return `The user says part ${reader.part}, so let me check the next part.`;
  if (reader.kind === "PRICE")
    return `The user asked for the price of part ${reader.part} and it is 42 EUR. Now I will check the next part.`;
  if (reader.kind === "RESULT") return `Part ${reader.part} costs 42 EUR. Now I will check the next part.`;
  return `The user wants the notes. Now I will check part ${reader.part + 1} of the file.`;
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
    if (text.includes("OpenBot finish check")) {
      const verdict = text.includes("The notes say hello.") ? "done" : "continue";
      peer.say(sessionId, JSON.stringify({ verdict, missing: "Read the next part." }));
      peer.reply(request, { stopReason: "end_turn" });
      return;
    }
    const [, reply, words = ""] = /(SAY|REFUSE):([\s\S]+)/u.exec(text) ?? [];
    if (reply === "REFUSE") {
      peer.fail(request, { code: -32603, message: "Internal error", data: { message: words } });
      return;
    }
    if (reply === "SAY") {
      peer.say(sessionId, `\n\n${words}\n`);
      peer.reply(request, { stopReason: "end_turn" });
      return;
    }
    logEntry({ method: "session/prompt", text });
    if (text.includes("DISPATCH"))
      peer.update(sessionId, {
        sessionUpdate: "plan",
        entries: [{ content: "Wait for the webhook result", priority: "medium", status: "in_progress" }],
      });
    const notes = sessionId ? readNotes(peer, sessionId, text) : null;
    if (notes !== null) {
      const kind = readers.get(sessionId ?? "")?.kind;
      if (kind === "FAIL" && notes.includes("part 4")) {
        peer.fail(request, { code: -32603, message: "The relay lost its job." });
        return;
      }
      const endTurn = () => {
        if (notes) peer.say(sessionId, notes);
        peer.reply(request, { stopReason: "end_turn" });
      };
      if ((kind === "LATER" || kind === "STOP") && !text.includes("READ")) whenReleased(endTurn);
      else endTurn();
      return;
    }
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
