import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { decodeMcpManagementState } from "@openbot/contracts/openbot-mcp";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { z } from "zod";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { McpToolArguments } from "../src/backend/mcp-probe";
import { parseCreateAgent } from "../src/main/ipc/agent-inputs";
import { completeLines } from "./complete-lines";

const OUT = resolve(import.meta.dirname, "../.openbot-build/agent-delete-tool-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-delete-tool-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");
const promptLog = join(root, "prompts.jsonl");
const heldLog = join(root, "held-releases.jsonl");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

const { AgentLifecycleFailed, AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");
const { SidebarLayoutStore } = await import("../src/backend/sidebar-layout-store");
const { LibraryFoldersStore } = await import("../src/backend/library-folders-store");
const { callMcpServerTool } = await import("../src/backend/mcp-probe");
const { NO_MCP_TOOL_RUNTIMES } = await import("../src/backend/mcp-provider-shapes");
const { OpenBotMcpServer } = await import("../src/main/openbot-mcp-server");

const CALL_MARK = "DELETE-CALL";
const HOLD_MARK = "HOLD-RELEASE";
const PERSON = { id: "local", name: "Alex" };
const MEMBER = { id: "member-remote", name: "Sam" };
const REFUSAL = "Only a person's message";
const agentRows = z.object({
  agents: z.array(z.looseObject({ id: z.string(), status: z.string().optional(), deleting: z.boolean().optional() })),
});

const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const LOG = ${JSON.stringify(fakeLog)};
const PROMPTS = ${JSON.stringify(promptLog)};
const HELD_LOG = ${JSON.stringify(heldLog)};
const heldThreads = new Set();
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const waiting = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const log = (entry) => appendFileSync(LOG, JSON.stringify(entry) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const finish = (threadId, turnId) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-6-luna", displayName: "GPT-6 Luna" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe":
      if (heldThreads.has(params.threadId)) return appendFileSync(HELD_LOG, JSON.stringify({ threadId: params.threadId, at: Date.now() }) + "\\n");
      return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + (++turns);
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      appendFileSync(PROMPTS, JSON.stringify(text) + "\\n");
      if (text.includes(${JSON.stringify(HOLD_MARK)})) heldThreads.add(params.threadId);
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const calls = text.includes(${JSON.stringify(CALL_MARK)}) ? [...text.matchAll(/<<ARGS([\\s\\S]*?)ARGS>>/g)] : [];
      const match = calls.at(-1);
      if (!match) return setTimeout(() => finish(params.threadId, turnId), 20);
      const id = "tool-" + turnId;
      waiting.set(id, { threadId: params.threadId, turnId });
      const { __tool, ...args } = JSON.parse(match[1].replace(/\\\\"/g, '"'));
      return write({
        id,
        method: "item/tool/call",
        params: {
          threadId: params.threadId,
          turnId,
          callId: "call-" + turnId,
          namespace: "openbot",
          tool: "tool_call",
          arguments: { name: "openbot." + __tool, arguments: args },
        },
      });
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    }
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) answer(message);
      else if (!message.method && waiting.has(message.id)) {
        const turn = waiting.get(message.id);
        waiting.delete(message.id);
        log({ turnId: turn.turnId, result: message.result ?? null, error: message.error ?? null });
        finish(turn.threadId, turn.turnId);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface ToolLog {
  turnId: string;
  result: { success: boolean; contentItems: { type: string; text: string }[] } | null;
  error: unknown;
}

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
  shareTab: () => undefined,
  unshareThread: () => undefined,
  agentTab: () => null,
};

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function toolLogs(): ToolLog[] {
  let text = "";
  try {
    text = readFileSync(fakeLog, "utf8");
  } catch {
    return [];
  }
  return completeLines(text)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition });
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

const report: {
  calls: { name: string; turnId: string; success: boolean | null; text: string }[];
  checks: { name: string; passed: boolean }[];
  passed: boolean;
  error?: string;
} = { calls: [], checks: [], passed: false };

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
const library = new LibraryFoldersStore(join(userData, "library-folders.json"));
const agents = new AgentService({
  store,
  mailbox,
  browser,
  sidebarLayout: sidebar,
  libraryFolders: {
    getSnapshot: () => library.getSnapshot(),
    placeInPath: (agentId, names, fileIds, context) => library.placeInPath(agentId, names, fileIds, context),
    mutate: (action, context) => library.mutate(action, context),
    removeAgent: (agentId) => library.removeAgent(agentId),
    fileAgents: () => Effect.succeed(new Map<string, string | null>()),
    fileWorkflows: () => Effect.succeed(new Map()),
  },
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
  timezone: () => "UTC",
  channelRemotePerson: (personId) => personId === MEMBER.id,
  approvalAutomation: {
    autoApproves: () => true,
    set: () => Effect.succeed({ defaultAutoApprove: true, autoApproveOverrides: {} }),
  },
});

const approvals: { requestId: string | number; reason: string | null }[] = [];
const queueEvents: { agentId: string; senders: string[] }[] = [];
agents.on("event", (event) => {
  if (event.type === "approval") approvals.push({ requestId: event.approval.requestId, reason: event.approval.reason });
  if (event.type === "queue-changed")
    queueEvents.push({
      agentId: event.snapshot.agentId,
      senders: event.snapshot.deliveries.map((delivery) =>
        delivery.sender.kind === "agent" ? delivery.sender.agentId : delivery.sender.kind,
      ),
    });
});

const queuedSenders = (agentId: string) =>
  agents
    .listQueue(agentId)
    .deliveries.filter((delivery) => delivery.status === "queued")
    .map((delivery) => (delivery.sender.kind === "agent" ? delivery.sender.agentId : delivery.sender.kind));

function idle(agentId: string) {
  return waitFor("the chat turn to end", () =>
    agents
      .listQueue(agentId)
      .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
  );
}

async function logged(name: string, before: number) {
  const entry = await waitFor(`${name} tool result`, () => toolLogs()[before]);
  const text = entry.result?.contentItems.map((item) => item.text).join("\n") ?? JSON.stringify(entry.error);
  report.calls.push({ name, turnId: entry.turnId, success: entry.result?.success === true, text });
  return { success: entry.result?.success === true, text };
}

const toolText = (tool: string, args: McpToolArguments) =>
  `${CALL_MARK} <<ARGS${JSON.stringify({ __tool: tool, ...args })}ARGS>>`;
const callText = (agentIds: string[]) => toolText("delete_agent", { agentIds });

async function callTool(tool: string, agentId: string, args: McpToolArguments) {
  const before = toolLogs().length;
  await runCauseEffect(agents.sendMessage({ agentId, text: toolText(tool, args) }, PERSON));
  const result = await logged(tool, before);
  await idle(agentId);
  return result;
}

async function openOutsideAccess(agentId: string) {
  const server = new OpenBotMcpServer(join(root, "mcp"), { agents, mailbox, turnAnswer: () => null });
  const issued = await Effect.runPromise(
    server.manage({
      action: "create",
      name: "outside",
      agentIds: [agentId],
      actions: ["tasks"],
      resourceIds: [],
      runsPerHour: 10,
    }),
  );
  const { connection } = decodeMcpManagementState(issued);
  assert.ok(connection);
  return {
    call: async (tool: string, args: McpToolArguments) => {
      const response = await runCauseEffect(
        callMcpServerTool(
          {
            id: "outside",
            name: "outside",
            transport: "http",
            enabled: true,
            url: connection.url,
            headers: [{ key: "Authorization", value: `Bearer ${connection.apiKey}` }],
            command: "",
            args: [],
            env: [],
            envPassthrough: [],
            workingDirectory: "",
          },
          tool,
          args,
          NO_MCP_TOOL_RUNTIMES,
        ),
      );
      if ("error" in response) throw new Error(response.error);
      return response.result;
    },
    stop: () => Effect.runPromise(server.stop()),
  };
}

async function callFromChat(name: string, agentId: string, agentIds: string[], sender = PERSON) {
  const before = toolLogs().length;
  await runCauseEffect(agents.sendMessage({ agentId, text: callText(agentIds) }, sender));
  const result = await logged(name, before);
  await idle(agentId);
  return result;
}

async function callFromRoutine(name: string, agentId: string, agentIds: string[]) {
  const before = toolLogs().length;
  const routine = agents.createRoutine({
    agentId,
    name,
    instruction: callText(agentIds),
    active: false,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
  });
  await runCauseEffect(agents.testRoutine({ agentId, routineId: routine.id }));
  const result = await logged(name, before);
  await idle(agentId);
  return result;
}

function heldReleases(): { threadId: string; at: number }[] {
  try {
    return readFileSync(heldLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

let outside: Awaited<ReturnType<typeof openOutsideAccess>> | null = null;
const exists = (agentId: string) => agents.listAgents().some((agent) => agent.id === agentId);

try {
  await runCauseEffect(sidebar.initialize());
  await runCauseEffect(library.initialize());
  await runCauseEffect(agents.initialize());
  const chief = await runCauseEffect(
    agents.createAgent({
      name: "Chief",
      description: "Chief organizes the team.",
      avatarSeed: "chief",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await idle(chief.id);
  const profile = (name: string) =>
    runCauseEffect(
      agents.createAgentProfile({
        name,
        description: name,
        avatarSeed: name.toLowerCase().replace(" ", "-"),
        avatarHue: null,
      }),
    );
  const editorA = await profile("Editor A");
  const editorB = await profile("Editor B");
  const keeper = await profile("Keeper");
  const twinB = await profile("Editor B");
  const asker = await profile("Asker");
  const reader = await profile("Reader");
  const setup = parseCreateAgent({
    setupGuide: true,
    name: "OpenBot",
    description: "Research",
    avatarSeed: "openbot:face:243",
    avatarHue: null,
    initialMessage: "Welcome.",
  });
  const failed = await Effect.runPromise(
    Effect.result(
      agents.createAgent(
        setup,
        () => Effect.fail(new AgentLifecycleFailed({ operation: "setup", cause: new Error("Cannot finish setup.") })),
        undefined,
        PERSON,
        true,
      ),
    ),
  );
  pass(
    "An unfinished setup leaves no protected agent",
    failed._tag === "Failure" && !agents.listAgents().some((agent) => agent.setupGuide),
  );
  const guide = await runCauseEffect(agents.createAgent(setup, undefined, undefined, PERSON, true));
  await idle(guide.id);
  assert.equal(guide.title, "");
  assert.equal(guide.setupGuide, true);
  const messages = mailbox.conversationMessages(guide.id);
  const before = store.get(guide.id);
  await assert.rejects(runCauseEffect(store.deleteAgent(guide.id)), {
    message: sourceText("error.agent.setupGuideProtected"),
  });
  await assert.rejects(runCauseEffect(agents.deleteAgent(guide.id)), {
    message: sourceText("error.agent.setupGuideProtected"),
  });
  assert.deepEqual(store.get(guide.id), before);
  assert.deepEqual(mailbox.conversationMessages(guide.id), messages);
  const protectedCall = await callFromChat("delete the setup agent", chief.id, [editorA.id, guide.id]);
  pass(
    "A request that includes the setup agent deletes nothing and shows no approval card",
    !protectedCall.success &&
      protectedCall.text.includes(sourceText("error.agent.setupGuideProtected")) &&
      exists(guide.id) &&
      exists(editorA.id) &&
      approvals.length === 0,
    protectedCall.text,
  );
  const ids = new Set(agents.listAgents().map((agent) => agent.id));
  const folderContext = { agentIds: ids, fileAgent: () => undefined };
  await runCauseEffect(
    library.mutate({ type: "create", id: "folder-a", agentId: editorA.id, name: "Drafts" }, folderContext),
  );
  await runCauseEffect(
    library.mutate({ type: "create", id: "folder-k", agentId: keeper.id, name: "Notes" }, folderContext),
  );
  await runCauseEffect(sidebar.mutate({ type: "create", name: "Editors", agentId: editorA.id }, ids));
  const sectionId = sidebar.getSnapshot().agentAssignments[editorA.id];
  assert.ok(sectionId, "Editor A is in the Editors section.");
  await runCauseEffect(sidebar.mutate({ type: "assign", agentId: keeper.id, sectionId }, ids));
  const targets = [editorA.id, editorB.id];

  const fromRoutine = await callFromRoutine("delete from a routine run", chief.id, targets);
  pass(
    "A routine run cannot delete an agent",
    !fromRoutine.success && fromRoutine.text.includes(REFUSAL),
    fromRoutine.text,
  );
  const fromMember = await callFromChat("delete from a team member", chief.id, targets, MEMBER);
  pass(
    "A team member's message cannot delete an agent",
    !fromMember.success && fromMember.text.includes(REFUSAL),
    fromMember.text,
  );
  const self = await callFromChat("delete itself", chief.id, [editorA.id, chief.id]);
  pass("An agent cannot delete itself", !self.success && self.text.includes("cannot delete yourself"), self.text);
  const unknown = await callFromChat("delete an unknown agent", chief.id, [editorA.id, "agent-missing"]);
  pass(
    "An unknown id fails and names the id",
    !unknown.success && unknown.text.includes("agent-missing"),
    unknown.text,
  );
  pass("No refused call showed an approval card", approvals.length === 0, JSON.stringify(approvals));
  pass(
    "The refused calls deleted nothing",
    [chief.id, editorA.id, editorB.id, keeper.id, twinB.id].every(exists),
    JSON.stringify(agents.listAgents().map((agent) => agent.name)),
  );

  const declinedCall = callFromChat("delete declined", chief.id, targets);
  const declinedCard = await waitFor("the first card", () => approvals[0]);
  await runCauseEffect(agents.respondToApproval({ requestId: declinedCard.requestId, decision: "decline" }));
  const declined = await declinedCall;
  pass(
    "A deletion waits for the owner's card, which names the agents, also with Full access",
    declinedCard.reason ===
      sourceText("status.agent.deleteAgentsWithProviderHistory", { agents: `Editor A, Editor B (${editorB.id})` }),
    String(declinedCard.reason),
  );
  pass(
    "A declined card deletes nothing",
    declined.success && declined.text.includes('"declined"') && exists(editorA.id) && exists(editorB.id),
    declined.text,
  );

  await runCauseEffect(
    mailbox.enqueue({
      sender: { kind: "agent", agentId: editorA.id },
      recipientAgentIds: [keeper.id],
      text: "A late answer from Editor A.",
      expectsReply: false,
    }),
  );
  await runCauseEffect(
    mailbox.enqueue({ sender: { kind: "user" }, recipientAgentIds: [keeper.id], text: "Keep this." }),
  );
  pass(
    "Before the deletion, a message from Editor A waits in Keeper's queue",
    queuedSenders(keeper.id).includes(editorA.id),
    JSON.stringify(queuedSenders(keeper.id)),
  );
  const request = await runCauseEffect(
    mailbox.enqueue({
      sender: { kind: "agent", agentId: asker.id },
      recipientAgentIds: [twinB.id],
      text: "A request that waits for a thread.",
    }),
  );
  const thread = await runCauseEffect(agents.startTask({ agentId: twinB.id, text: "Ask Editor A." }));
  const brief = await runCauseEffect(
    mailbox.enqueue({
      sender: { kind: "agent", agentId: twinB.id },
      recipientAgentIds: [twinB.id],
      text: "Answer the request.",
      taskId: thread.id,
      heldRequestIds: [request.messageId],
    }),
  );
  for (const delivery of [...request.deliveries, ...brief.deliveries]) {
    await runCauseEffect(mailbox.markStarting(delivery.id));
    await runCauseEffect(mailbox.markTerminal(delivery.id, "completed"));
  }
  await waitFor("the thread turn to end", () => !mailbox.taskWork(twinB.id).has(thread.id));
  await runCauseEffect(
    mailbox.enqueue({
      sender: { kind: "agent", agentId: editorA.id },
      recipientAgentIds: [twinB.id],
      text: "The answer for the thread.",
      taskId: thread.id,
      expectsReply: false,
    }),
  );
  const releasedRequest = () =>
    agents
      .listQueue(twinB.id)
      .deliveries.some((delivery) => delivery.sender.kind === "agent" && delivery.sender.agentId === twinB.id);
  pass("Before the deletion, the thread holds the request for Editor A's answer", !releasedRequest());
  await runCauseEffect(agents.sendMessage({ agentId: reader.id, text: "Hello." }, PERSON));
  await idle(reader.id);
  const question = await runCauseEffect(
    mailbox.enqueue({
      sender: { kind: "agent", agentId: reader.id },
      recipientAgentIds: [editorB.id],
      text: "A question for Editor B.",
    }),
  );
  for (const delivery of question.deliveries) {
    await runCauseEffect(mailbox.markStarting(delivery.id));
    await runCauseEffect(mailbox.markTerminal(delivery.id, "completed"));
  }
  const unread = await runCauseEffect(
    mailbox.enqueue({
      sender: { kind: "agent", agentId: editorB.id },
      recipientAgentIds: [reader.id],
      text: "UNREAD-REPLY of Editor B.",
      replyToMessageId: question.messageId,
      expectsReply: false,
    }),
  );
  const unreadId = unread.deliveries[0]?.id ?? "";
  await runCauseEffect(mailbox.markStarting(unreadId));
  await runCauseEffect(mailbox.markTerminal(unreadId, "failed", "The provider did not start."));
  pass(
    "Before the deletion, Reader has an unread reply of Editor B",
    mailbox.unreadReplies(reader.id, null).length === 1,
  );
  const queueEventsBefore = queueEvents.length;

  const acceptedCall = callFromChat("delete accepted", chief.id, targets);
  const card = await waitFor("the second card", () => approvals[1]);
  const byMember = await Effect.runPromise(
    Effect.result(agents.respondToApproval({ requestId: card.requestId, decision: "accept" }, { owner: false })),
  );
  pass("A member cannot answer the card", byMember._tag === "Failure" && exists(editorA.id), JSON.stringify(byMember));
  await runCauseEffect(agents.respondToApproval({ requestId: card.requestId, decision: "accept" }));
  const accepted = await acceptedCall;
  const result = JSON.parse(accepted.text);
  pass(
    "After the owner accepts, the agents are deleted",
    accepted.success && result.status === "deleted" && result.deleted === 2 && result.failed === 0,
    accepted.text,
  );
  pass("The deleted agents are not listed", !exists(editorA.id) && !exists(editorB.id));
  pass("The other agents stay", exists(chief.id) && exists(keeper.id) && exists(twinB.id));
  pass(
    "The deleted agent's queued message leaves Keeper's queue, and the person's message stays",
    !queuedSenders(keeper.id).includes(editorA.id) && queuedSenders(keeper.id).includes("user"),
    JSON.stringify(queuedSenders(keeper.id)),
  );
  pass(
    "Keeper's queue is sent again without the deleted agent's message",
    queueEvents
      .slice(queueEventsBefore)
      .some((event) => event.agentId === keeper.id && !event.senders.includes(editorA.id)),
    JSON.stringify(queueEvents.slice(queueEventsBefore)),
  );
  await waitFor("the held request to go back to the main chat", releasedRequest);
  pass("The thread that waited for the deleted agent gives its request back", releasedRequest());
  pass(
    "The unread reply of the deleted agent stays in the chat as failed",
    mailbox.unreadReplies(reader.id, null).length === 0 && mailbox.getDelivery(unreadId)?.delivery.status === "failed",
  );
  await runCauseEffect(agents.sendMessage({ agentId: reader.id, text: "READER-NEXT" }, PERSON));
  await idle(reader.id);
  const nextPrompt = readFileSync(promptLog, "utf8")
    .split("\n")
    .find((line) => line.includes("READER-NEXT"));
  pass(
    "The next turn does not get the unread reply of the deleted agent",
    nextPrompt !== undefined && !nextPrompt.includes("UNREAD-REPLY"),
    nextPrompt,
  );
  const layout = sidebar.getSnapshot();
  pass(
    "The sidebar no longer places the deleted agents, and keeps the others",
    !(editorA.id in layout.agentAssignments) &&
      !layout.agentOrder.includes(editorA.id) &&
      !layout.agentOrder.includes(editorB.id) &&
      layout.agentAssignments[keeper.id] === sectionId,
    JSON.stringify(layout),
  );
  const folders = library.getSnapshot().folders;
  pass(
    "The Library no longer has folders of the deleted agents, and keeps the others",
    !folders.some((folder) => folder.agentId === editorA.id) &&
      folders.some((folder) => folder.id === "folder-k" && folder.agentId === keeper.id),
    JSON.stringify(folders),
  );

  const held = await profile("Held Release");
  await runCauseEffect(agents.sendMessage({ agentId: held.id, text: `${HOLD_MARK} Hello.` }, PERSON));
  await idle(held.id);
  const heldTask = await runCauseEffect(agents.startTask({ agentId: held.id, text: `${HOLD_MARK} Task.` }, PERSON));
  await waitFor("the held task to end", () =>
    agents.listTasks(held.id).tasks.some((task) => task.id === heldTask.id && task.state === "idle"),
  );
  const listedRow = async () => {
    const { text } = await callTool("list_agents", chief.id, {});
    return agentRows.parse(JSON.parse(text)).agents.find((row) => row.id === held.id);
  };
  outside = await openOutsideAccess(held.id);
  const outsideAgents = outside;
  const outsideRow = async () =>
    agentRows
      .parse((await outsideAgents.call("list_agents", {})).structuredContent)
      .agents.find((row) => row.id === held.id);
  const rowBefore = await listedRow();
  const outsideBefore = await outsideRow();
  pass(
    "An agent that nobody deletes has no deleting mark",
    rowBefore?.status === "ready" && outsideBefore !== undefined && !("deleting" in outsideBefore),
    JSON.stringify({ rowBefore, outsideBefore }),
  );
  const deleteStarted = Date.now();
  let deleteMs = 0;
  const deletion = runCauseEffect(agents.deleteAgent(held.id)).then(() => {
    deleteMs = Date.now() - deleteStarted;
  });
  await waitFor("the provider to hold the delete", () => heldReleases().some((entry) => entry.at >= deleteStarted));
  const rowDuring = await listedRow();
  const readDuring = await callTool("read_agent", chief.id, { agentId: held.id });
  const sentDuring = await callTool("send_message", chief.id, {
    recipientAgentIds: [held.id],
    text: "Please check this.",
    expectsReply: false,
  });
  const outsideDuring = await outsideRow();
  assert.equal(deleteMs, 0, "The delete still ran during the tool calls.");
  pass(
    "list_agents and read_agent show that an agent is being deleted while send_message refuses it",
    rowDuring?.status === "deleting" &&
      JSON.parse(readDuring.text).status === "deleting" &&
      !sentDuring.success &&
      sentDuring.text.includes(sourceText("error.backend.recipientDeleting")),
    JSON.stringify({ rowDuring, readDuring, sentDuring }),
  );
  pass(
    "An outside app sees that an agent is being deleted",
    outsideDuring?.deleting === true,
    JSON.stringify(outsideDuring),
  );
  await deletion;
  pass(
    "The provider did not answer the session release of the deleted agent and of its task",
    new Set(
      heldReleases()
        .filter((entry) => entry.at >= deleteStarted)
        .map((entry) => entry.threadId),
    ).size >= 2,
    JSON.stringify(heldReleases()),
  );
  pass(
    "A delete ends before the provider request limit when the provider does not release the sessions",
    !exists(held.id) && deleteMs < 25_000,
    `${deleteMs} ms`,
  );

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await outside?.stop();
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
