import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_FOLDER_LIMIT, AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import type { z } from "zod";
import type { AgentFolderGrants, addAgentFoldersToolSchema } from "../src/backend/agent/agent-folders-tool";
import type { createAgentToolSchema } from "../src/backend/agent/profile-tools";
import type {
  assignAgentSectionToolSchema,
  createSectionToolSchema,
  deleteSectionToolSchema,
  moveSectionToolSchema,
} from "../src/backend/agent/sidebar-tools";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { completeLines } from "./complete-lines";

const OUT = resolve(import.meta.dirname, "../.openbot-build/agent-folders-tool-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-folders-tool-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");
const { SidebarLayoutStore } = await import("../src/backend/sidebar-layout-store");
const { LibraryFoldersStore } = await import("../src/backend/library-folders-store");
const { createAgentFolders } = await import("../src/main/agent-folders");
const { OWNER_PIN_KEY, SidebarPinStore, sidebarPinKeyForPerson } = await import("../src/main/sidebar-pin-store");

const CALL_MARK = "FOLDERS-CALL";
const PERSON = { id: "local", name: "Alex" };
const MEMBER = { id: "member-remote", name: "Sam" };
const ADMIN = { id: "admin-remote", name: "Robin" };
const SIGNED_IN = { id: "local-user:account-1", name: "Alex" };

const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const LOG = ${JSON.stringify(fakeLog)};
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
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + (++turns);
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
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
const sidebarPins = new SidebarPinStore(join(userData, "sidebar-pins.json"));
let pinWritesFail = false;
const library = new LibraryFoldersStore(join(userData, "library-folders.json"));
let folderGrants: AgentFolderGrants | null = null;
const agents = new AgentService({
  store,
  mailbox,
  browser,
  sidebarLayout: sidebar,
  sidebarUnpin: (personId, chat) =>
    pinWritesFail
      ? Effect.fail(new Error("The pin file is not writable."))
      : sidebarPins.unpin(sidebarPinKeyForPerson(personId, null), chat),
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
  sentFromThisApp: (sender) => sender.id === SIGNED_IN.id,
  channelRemotePerson: (personId) => personId === MEMBER.id || personId === ADMIN.id,
  personCanAdminister: (personId) => personId !== MEMBER.id,
  agentFolders: () => folderGrants,
  approvalAutomation: {
    autoApproves: () => true,
    set: () => Effect.succeed({ defaultAutoApprove: true, autoApproveOverrides: {} }),
  },
});
folderGrants = createAgentFolders({ service: agents, userDataPath: userData });

const approvals: { requestId: string | number; reason: string | null }[] = [];
agents.on("event", (event) => {
  if (event.type === "approval") approvals.push({ requestId: event.approval.requestId, reason: event.approval.reason });
});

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

type ToolCall =
  | ({ __tool: "add_agent_folders" } & z.input<typeof addAgentFoldersToolSchema>)
  | ({ __tool: "create_agent" } & z.input<typeof createAgentToolSchema>)
  | ({ __tool: "create_section" } & z.input<typeof createSectionToolSchema>)
  | ({ __tool: "move_section"; revision?: number } & z.input<typeof moveSectionToolSchema>)
  | ({ __tool: "delete_section" } & z.input<typeof deleteSectionToolSchema>)
  | ({ __tool: "assign_agent_section"; revision?: number } & z.input<typeof assignAgentSectionToolSchema>);

const callText = (call: ToolCall) => `${CALL_MARK} <<ARGS${JSON.stringify(call)}ARGS>>`;

async function callFromChat(name: string, agentId: string, call: ToolCall, sender = PERSON) {
  const before = toolLogs().length;
  await runCauseEffect(agents.sendMessage({ agentId, text: callText(call) }, sender));
  const result = await logged(name, before);
  await idle(agentId);
  return result;
}

async function callFromRoutine(name: string, agentId: string, call: ToolCall) {
  const before = toolLogs().length;
  const routine = agents.createRoutine({
    agentId,
    name,
    instruction: callText(call),
    active: false,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
  });
  await runCauseEffect(agents.testRoutine({ agentId, routineId: routine.id }));
  const result = await logged(name, before);
  await idle(agentId);
  return result;
}

const foldersOf = (agentId: string) =>
  agents.listAgents().find((agent) => agent.id === agentId)?.additionalFolders ?? [];

try {
  await runCauseEffect(sidebar.initialize());
  await runCauseEffect(sidebarPins.load());
  await runCauseEffect(library.initialize());
  await runCauseEffect(agents.initialize());
  await mkdir(join(root, "vault"), { recursive: true });
  const vault = await realpath(join(root, "vault"));
  const projects = join(root, "projects");
  await mkdir(projects, { recursive: true });
  const projectsReal = await realpath(projects);
  const missing = join(root, "not-here");
  const sharedNotes = join(store.sharedRoot, "notes");
  await mkdir(sharedNotes, { recursive: true });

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
  const editor = await runCauseEffect(
    agents.createAgentProfile({ name: "Editor", description: "Editor", avatarSeed: "editor", avatarHue: null }),
  );

  const fromRoutine = await callFromRoutine("add from a routine run", chief.id, {
    __tool: "add_agent_folders",
    agentId: editor.id,
    folders: [vault],
  });
  pass(
    "A routine run cannot give folders, and the agent is told where the user adds them",
    !fromRoutine.success && fromRoutine.text.includes("settings, Folders"),
    fromRoutine.text,
  );
  const fromMember = await callFromChat(
    "add from a member",
    chief.id,
    { __tool: "add_agent_folders", agentId: editor.id, folders: [vault] },
    MEMBER,
  );
  pass(
    "A member who is not an owner or admin cannot give folders",
    !fromMember.success && fromMember.text.includes("owner or admin"),
    fromMember.text,
  );
  const withMissing = await callFromChat("add a missing folder", chief.id, {
    __tool: "add_agent_folders",
    agentId: editor.id,
    folders: [vault, missing],
  });
  pass(
    "A missing folder refuses the whole call and names the path",
    !withMissing.success && withMissing.text.includes("Nothing changed") && withMissing.text.includes(missing),
    withMissing.text,
  );
  const withProtected = await callFromChat("add a protected folder", chief.id, {
    __tool: "add_agent_folders",
    agentId: editor.id,
    folders: [root],
  });
  pass(
    "A folder that holds OpenBot data is refused",
    !withProtected.success && withProtected.text.includes("OpenBot data"),
    withProtected.text,
  );
  const covered = await callFromChat("add a shared folder", chief.id, {
    __tool: "add_agent_folders",
    agentId: editor.id,
    folders: [sharedNotes],
  });
  const coveredResult = covered.success ? JSON.parse(covered.text) : null;
  pass(
    "A folder that the agent already has is not added and needs no card",
    coveredResult?.status === "unchanged" && coveredResult.notAdded?.[0]?.outcome === "covered",
    covered.text,
  );
  pass("No refused or covered call showed a card", approvals.length === 0, JSON.stringify(approvals));
  pass("The refused calls added no folders", foldersOf(editor.id).length === 0, JSON.stringify(foldersOf(editor.id)));

  const declinedCall = callFromChat("add declined", chief.id, {
    __tool: "add_agent_folders",
    agentId: editor.id,
    folders: [vault],
  });
  const declinedCard = await waitFor("the first card", () => approvals[0]);
  await runCauseEffect(agents.respondToApproval({ requestId: declinedCard.requestId, decision: "decline" }));
  const declined = await declinedCall;
  pass(
    "The card names the agent and the folders, also with Full access",
    declinedCard.reason === sourceText("status.agent.addFolders", { agent: "Editor", folders: vault }),
    String(declinedCard.reason),
  );
  pass(
    "A declined card adds no folders",
    declined.success && declined.text.includes('"declined"') && foldersOf(editor.id).length === 0,
    declined.text,
  );

  const acceptedCall = callFromChat("add accepted", chief.id, {
    __tool: "add_agent_folders",
    agentId: editor.id,
    folders: [vault, projects, sharedNotes],
  });
  const card = await waitFor("the second card", () => approvals[1]);
  pass(
    "One card lists all new folders and leaves out the covered one",
    card.reason === sourceText("status.agent.addFolders", { agent: "Editor", folders: `${vault}, ${projectsReal}` }),
    String(card.reason),
  );
  const byMember = await Effect.runPromise(
    Effect.result(agents.respondToApproval({ requestId: card.requestId, decision: "accept" }, { owner: false })),
  );
  pass(
    "A member cannot answer the card",
    byMember._tag === "Failure" && foldersOf(editor.id).length === 0,
    JSON.stringify(byMember),
  );
  await runCauseEffect(agents.respondToApproval({ requestId: card.requestId, decision: "accept" }));
  const accepted = await acceptedCall;
  const acceptedResult = JSON.parse(accepted.text);
  pass(
    "After the owner accepts, the folders are added and the covered one is reported",
    accepted.success &&
      acceptedResult.status === "changed" &&
      acceptedResult.added.length === 2 &&
      acceptedResult.notAdded?.length === 1,
    accepted.text,
  );
  pass(
    "The agent keeps the added folders",
    JSON.stringify(foldersOf(editor.id)) === JSON.stringify([vault, projectsReal]),
    JSON.stringify(foldersOf(editor.id)),
  );

  const many = Array.from({ length: AGENT_FOLDER_LIMIT - 1 }, (_, index) => join(root, "many", `folder-${index}`));
  await Promise.all(many.map((path) => mkdir(path, { recursive: true })));
  const overLimit = await callFromChat("add more than the limit together", chief.id, {
    __tool: "add_agent_folders",
    agentId: editor.id,
    folders: many,
  });
  pass(
    "Folders that fit one by one but not together are refused before a card",
    !overLimit.success &&
      overLimit.text.includes("Nothing changed") &&
      approvals.length === 2 &&
      foldersOf(editor.id).length === 2,
    overLimit.text,
  );

  const selfCall = callFromChat("add to itself", chief.id, {
    __tool: "add_agent_folders",
    folders: [vault, `${vault}/`],
  });
  const selfCard = await waitFor("the third card", () => approvals[2]);
  pass(
    "Without an agent id, the folders go to the agent that asks, and the same folder shows once",
    selfCard.reason === sourceText("status.agent.addFolders", { agent: "Chief", folders: vault }),
    String(selfCard.reason),
  );
  await runCauseEffect(agents.respondToApproval({ requestId: selfCard.requestId, decision: "accept" }));
  const self = await selfCall;
  pass(
    "The asking agent gets the folder",
    self.success && JSON.stringify(foldersOf(chief.id)) === JSON.stringify([vault]),
    self.text,
  );

  const createRefused = await callFromChat("create with a missing folder", chief.id, {
    __tool: "create_agent",
    name: "Notes",
    description: "Keeps the notes.",
    initialMessage: "Start.",
    folders: [missing],
  });
  pass(
    "A new agent with a missing folder is not made",
    !createRefused.success &&
      createRefused.text.includes(missing) &&
      !agents.listAgents().some((agent) => agent.name === "Notes"),
    createRefused.text,
  );
  const createCall = callFromChat("create with folders", chief.id, {
    __tool: "create_agent",
    name: "Notes",
    description: "Keeps the notes.",
    initialMessage: "Start.",
    folders: [vault, projects],
  });
  const createCard = await waitFor("the create card", () => approvals[3]);
  pass(
    "One card names the new agent and its folders",
    createCard.reason ===
      sourceText("status.agent.newAgentFolders", { agent: "Notes", folders: `${vault}, ${projectsReal}` }),
    String(createCard.reason),
  );
  pass(
    "The agent is made only after the card",
    !agents.listAgents().some((agent) => agent.name === "Notes"),
    JSON.stringify(agents.listAgents().map((agent) => agent.name)),
  );
  await runCauseEffect(agents.respondToApproval({ requestId: createCard.requestId, decision: "accept" }));
  const created = await createCall;
  const createdAgent = created.success ? JSON.parse(created.text) : null;
  pass(
    "The new agent has its folders from its first task",
    createdAgent?.name === "Notes" &&
      JSON.stringify(createdAgent.additionalFolders) === JSON.stringify([vault, projectsReal]) &&
      JSON.stringify(foldersOf(createdAgent.id)) === JSON.stringify([vault, projectsReal]),
    created.text,
  );
  pass(
    "The result tells the agent that the folders were approved and added",
    JSON.stringify(createdAgent?.foldersAdded) === JSON.stringify([vault, projectsReal]) &&
      typeof createdAgent?.foldersNext === "string" &&
      createdAgent.foldersNotAdded === undefined,
    created.text,
  );
  await idle(createdAgent.id);

  const adminNotes = join(root, "admin-notes");
  await mkdir(adminNotes, { recursive: true });
  const adminCall = callFromChat(
    "add from a remote admin",
    chief.id,
    { __tool: "add_agent_folders", agentId: editor.id, folders: [adminNotes] },
    ADMIN,
  );
  const adminCard = await waitFor("the remote admin card", () => approvals[4]);
  await runCauseEffect(
    agents.respondToApproval({ requestId: adminCard.requestId, decision: "accept" }, { owner: true }),
  );
  const fromAdmin = await adminCall;
  pass(
    "An admin on a joined server can give folders after the owner accepts",
    fromAdmin.success && foldersOf(editor.id).includes(await realpath(adminNotes)),
    fromAdmin.text,
  );

  const sectionId = (name: string) => {
    const id = sidebar.getSnapshot().sections.find((section) => section.name === name)?.id;
    assert.ok(id, `The sidebar has no folder ${name}.`);
    return id;
  };
  const parentName = (name: string) => {
    const { sections } = sidebar.getSnapshot();
    const parentId = sections.find((section) => section.name === name)?.parentId;
    return sections.find((section) => section.id === parentId)?.name ?? null;
  };
  const sidebarCall = (name: string, call: ToolCall) => callFromChat(name, chief.id, call);

  const clients = await sidebarCall("create a top folder", {
    __tool: "create_section",
    name: "Clients",
    parentId: null,
  });
  pass("A null parentId makes a top-level folder", clients.success && parentName("Clients") === null, clients.text);
  const acme = await sidebarCall("create a folder in a folder", {
    __tool: "create_section",
    name: "Acme",
    parentId: sectionId("Clients"),
  });
  pass("An agent makes a folder in a folder", acme.success && parentName("Acme") === "Clients", acme.text);
  await sidebarCall("create a second top folder", { __tool: "create_section", name: "Launch" });
  await sidebarCall("put an agent in the folder", {
    __tool: "assign_agent_section",
    agentId: editor.id,
    sectionId: sectionId("Launch"),
  });
  const moved = await sidebarCall("move a folder into a folder", {
    __tool: "move_section",
    sectionId: sectionId("Launch"),
    parentId: sectionId("Acme"),
  });
  pass(
    "An agent moves a folder into a folder, and its agent stays in it",
    moved.success &&
      parentName("Launch") === "Acme" &&
      sidebar.getSnapshot().agentAssignments[editor.id] === sectionId("Launch"),
    moved.text,
  );

  await sidebarCall("create a sibling folder", {
    __tool: "create_section",
    name: "Support",
    parentId: sectionId("Clients"),
  });
  const beforeRefusals = sidebar.getSnapshot();
  const repeated = await sidebarCall("move a folder to its own parent", {
    __tool: "move_section",
    sectionId: sectionId("Acme"),
    parentId: sectionId("Clients"),
  });
  pass("A repeated move succeeds", repeated.success, repeated.text);
  const loop = await sidebarCall("move a folder into its own folder", {
    __tool: "move_section",
    sectionId: sectionId("Clients"),
    parentId: sectionId("Launch"),
  });
  pass("A folder cannot go into a folder that it holds", !loop.success && loop.text.includes("into itself"), loop.text);
  const tooDeep = await sidebarCall("create a fourth level", {
    __tool: "create_section",
    name: "Fourth",
    parentId: sectionId("Launch"),
  });
  pass(
    "A fourth level is refused with the limit",
    !tooDeep.success && tooDeep.text.includes(sourceText("error.backend.sidebarFolderTooDeep")),
    tooDeep.text,
  );
  const byName = await sidebarCall("use a folder name as the parent", {
    __tool: "move_section",
    sectionId: sectionId("Support"),
    parentId: "Acme",
  });
  pass(
    "A folder name in place of an id is refused, and the agent is told where ids come from",
    !byName.success &&
      JSON.parse(byName.text).error.includes('"Acme"') &&
      byName.text.includes("openbot.list_sections"),
    byName.text,
  );
  const extraAssignKey = await sidebarCall("assign with an extra revision", {
    __tool: "assign_agent_section",
    agentId: editor.id,
    sectionId: sectionId("Support"),
    revision: beforeRefusals.revision,
  });
  pass(
    "An extra key in assign_agent_section names the fields that it takes",
    !extraAssignKey.success && extraAssignKey.text.includes("assign_agent_section takes only: agentId, sectionId."),
    extraAssignKey.text,
  );
  const extraMoveKey = await sidebarCall("move a folder with an extra revision", {
    __tool: "move_section",
    sectionId: sectionId("Support"),
    parentId: null,
    revision: beforeRefusals.revision,
  });
  pass(
    "An extra key in move_section names the fields that it takes",
    !extraMoveKey.success && extraMoveKey.text.includes("move_section takes only: sectionId, parentId."),
    extraMoveKey.text,
  );
  assert.deepEqual(sidebar.getSnapshot(), beforeRefusals);
  pass("The repeated and refused calls changed nothing", true);

  const toTop = await sidebarCall("move a folder to the top level", {
    __tool: "move_section",
    sectionId: sectionId("Acme"),
    parentId: null,
  });
  pass(
    "An agent moves a folder back to the top level with its folders",
    toTop.success && parentName("Acme") === null && parentName("Launch") === "Acme",
    toTop.text,
  );
  await sidebarCall("delete a folder with a folder", { __tool: "delete_section", sectionId: sectionId("Launch") });
  pass(
    "The agent of a deleted folder moves up one level",
    sidebar.getSnapshot().agentAssignments[editor.id] === sectionId("Acme"),
  );

  const pinnedIds = (key: string) => sidebarPins.snapshot(key).items.map((pin) => pin.id);
  const editorPin = { kind: "agent", id: editor.id } as const;
  const chiefPin = { kind: "agent", id: chief.id } as const;
  await runCauseEffect(sidebarPins.set(OWNER_PIN_KEY, [editorPin, chiefPin], undefined, [editorPin]));
  await runCauseEffect(sidebarPins.set(MEMBER.id, [chiefPin, editorPin]));
  const assignEditor = (target: string | null): ToolCall => ({
    __tool: "assign_agent_section",
    agentId: editor.id,
    sectionId: target,
  });
  const ungrouped = await sidebarCall("take a pinned agent out of its folder", assignEditor(null));
  pass(
    "An agent that ungroups a pinned chat keeps the pin",
    ungrouped.success &&
      sidebar.getSnapshot().agentAssignments[editor.id] === undefined &&
      pinnedIds(OWNER_PIN_KEY).includes(editor.id),
    ungrouped.text,
  );
  pinWritesFail = true;
  const unsavedPin = await sidebarCall("move while pins cannot be saved", assignEditor(sectionId("Support")));
  pinWritesFail = false;
  pass(
    "A pin that cannot be saved does not stop the folder move",
    unsavedPin.success && sidebar.getSnapshot().agentAssignments[editor.id] === sectionId("Support"),
    unsavedPin.text,
  );
  const pinnedMove = await sidebarCall("move a pinned agent into a folder", assignEditor(sectionId("Acme")));
  pass(
    "A folder move by an agent removes the top pin of the person who asked, and no other pin",
    pinnedMove.success &&
      sidebar.getSnapshot().agentAssignments[editor.id] === sectionId("Acme") &&
      pinnedIds(OWNER_PIN_KEY).join() === chief.id &&
      sidebarPins.snapshot(OWNER_PIN_KEY).folderItems?.length === 1 &&
      pinnedIds(MEMBER.id).join() === [chief.id, editor.id].join(),
    `${pinnedMove.text} ${JSON.stringify([sidebarPins.snapshot(OWNER_PIN_KEY), sidebarPins.snapshot(MEMBER.id)])}`,
  );
  await runCauseEffect(sidebarPins.set(OWNER_PIN_KEY, [editorPin, chiefPin]));
  const memberMove = await callFromChat(
    "a member moves a pinned agent",
    chief.id,
    assignEditor(sectionId("Support")),
    MEMBER,
  );
  pass(
    "A move that a member asks for removes only the pin of that member",
    memberMove.success &&
      pinnedIds(MEMBER.id).join() === chief.id &&
      pinnedIds(OWNER_PIN_KEY).join() === [editor.id, chief.id].join(),
    memberMove.text,
  );

  await runCauseEffect(sidebarPins.set(MEMBER.id, [chiefPin, editorPin]));
  const keptPins = () => pinnedIds(OWNER_PIN_KEY).includes(editor.id) && pinnedIds(MEMBER.id).includes(editor.id);
  const channelId = randomUUID();
  await runCauseEffect(
    agents.channels.command(
      {
        type: "save",
        operationId: randomUUID(),
        channelId,
        draft: {
          name: "Planning",
          title: "",
          instructions: "",
          members: [{ agentId: chief.id }],
          leadAgentId: chief.id,
        },
      },
      PERSON,
    ),
  );
  const beforeChannel = toolLogs().length;
  await runCauseEffect(
    agents.channels.command(
      {
        type: "send",
        operationId: randomUUID(),
        channelId,
        text: callText(assignEditor(sectionId("Acme"))),
        recipientAgentId: chief.id,
        replyToMessageId: null,
        attachmentDraftIds: [],
      },
      MEMBER,
    ),
  );
  const channelMove = await logged("a member asks in a channel", beforeChannel);
  await idle(chief.id);
  pass(
    "A move that a member asks for in a channel removes no pin",
    channelMove.success && sidebar.getSnapshot().agentAssignments[editor.id] === sectionId("Acme") && keptPins(),
    channelMove.text,
  );

  const routineMove = await callFromRoutine("move from a routine run", chief.id, assignEditor(sectionId("Support")));
  pass(
    "A move in a routine run removes no pin",
    routineMove.success && sidebar.getSnapshot().agentAssignments[editor.id] === sectionId("Support") && keptPins(),
    routineMove.text,
  );

  const connection = agents.messaging.store.ensureConnection("whatsapp", "48100000000", "Phone");
  agents.messaging.store.updateConnection(connection.connectionId, { enabled: true });
  const beforeOutside = toolLogs().length;
  const received = await runCauseEffect(
    agents.messaging.receive({
      connectionId: connection.connectionId,
      agentId: chief.id,
      platformChannelId: "folders@g.us",
      threadKey: "folders",
      isDirect: false,
      title: "Group",
      text: callText(assignEditor(sectionId("Acme"))),
      sourcePaths: [],
      origin: { authorId: "48200000000", authorName: "Client", platformMessageId: "folders-message" },
      idempotencyKey: "whatsapp:folders",
    }),
  );
  assert.equal(received.status, "queued");
  await logged("a person asks in an outside chat", beforeOutside);
  await idle(chief.id);
  pass("A request from an outside chat removes no pin", keptPins());

  const signedInMove = await callFromChat(
    "a signed-in person moves a pinned agent in this app",
    chief.id,
    assignEditor(sectionId("Clients")),
    SIGNED_IN,
  );
  pass(
    "A move that a signed-in person asks for in this app removes the pin of this app",
    signedInMove.success && pinnedIds(OWNER_PIN_KEY).join() === chief.id && pinnedIds(MEMBER.id).includes(editor.id),
    signedInMove.text,
  );

  const reopened = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
  await runCauseEffect(reopened.initialize());
  assert.deepEqual(reopened.getSnapshot(), sidebar.getSnapshot());
  pass("The folders are the same after a restart", parentName("Support") === "Clients");

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
