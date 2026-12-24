import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentEvent } from "@openbot/contracts/ipc";
import { uiBlockAnswersFromResponse } from "@openbot/contracts/ui-blocks";
import { Effect } from "effect";
import { z } from "zod";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { completeLines } from "./complete-lines";

const OUT = resolve(import.meta.dirname, "../.openbot-build/agent-channel-create-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-channel-create-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");
const heldRelease = join(root, "held-release-");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { handleChannelAgentTool } = await import("../src/backend/agent/channel-agent-tools");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");
const { API_KEY_FIELD_ID, API_KEY_SCOPE_FIELD_ID, apiKeyFormSpec } = await import("../src/backend/agent/prompts");
const { AgentApiKeys } = await import("../src/backend/agent-api-keys");
const { VaultService } = await import("../src/main/vault-service");
const { VaultStore } = await import("../src/main/vault-store");

const CALL_MARK = "CHANNEL-CALL";
const PERSON = { id: "local", name: "Alex" };
const MEMBER = { id: "member-remote", name: "Sam" };
const ADMIN = { id: "admin-remote", name: "Ada" };
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync, existsSync } = require("node:fs");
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
const held = new Set();
const steered = new Map();
const delegations = new Map();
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
const callTool = (threadId, turnId, text) => {
  const calls = text.includes(${JSON.stringify(CALL_MARK)}) ? [...text.matchAll(/<<ARGS([\\s\\S]*?)ARGS>>/g)] : [];
  const match = calls.at(-1);
  const delegated = match && match[1].match(/DELEGATE-([a-z-]+)-(agent-[0-9a-f-]+)/);
  if (delegated) {
    const turn = (delegations.get(delegated[1]) || 0) + 1;
    delegations.set(delegated[1], turn);
    if (turn === 2)
      match[1] = JSON.stringify({ __tool: "create_channel", name: delegated[1], memberAgentIds: [delegated[2]] });
    if (turn > 2) return setTimeout(() => finish(threadId, turnId), 20);
  }
  if (!match) return setTimeout(() => finish(threadId, turnId), 20);
  const id = "tool-" + turnId;
  waiting.set(id, { threadId, turnId });
  const { __tool, ...args } = JSON.parse(match[1].replace(/\\\\"/g, '"'));
  return write({
    id,
    method: "item/tool/call",
    params: {
      threadId,
      turnId,
      callId: "call-" + turnId,
      namespace: "openbot",
      tool: "tool_call",
      arguments: { name: "openbot." + __tool, arguments: args },
    },
  });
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
      const hold = (text.match(/HOLD-TURN-\\w+/g) || []).find((mark) => !held.has(mark));
      if (hold) {
        held.add(hold);
        const timer = setInterval(() => {
          if (!existsSync(${JSON.stringify(heldRelease)} + turnId)) return;
          clearInterval(timer);
          const input = steered.get(turnId);
          if (!input) return finish(params.threadId, turnId);
          const item = { type: "userMessage", id: "user-" + turnId, content: input };
          write({ method: "item/completed", params: { threadId: params.threadId, turnId, item } });
          callTool(params.threadId, turnId, input.map((part) => part.text || "").join("\\n"));
        }, 10);
        return log({ held: turnId });
      }
      return callTool(params.threadId, turnId, text);
    }
    case "turn/steer": {
      steered.set(params.expectedTurnId, params.input || []);
      return write({ id: message.id, result: { turnId: params.expectedTurnId } });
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

interface ChannelToolArgs {
  task?: string;
  expectedResult?: string;
  recipientAgentId?: string;
  sourceMessageIds?: string[];
  brief?: string;
  channelId?: string;
  name?: string;
  title?: string;
  instructions?: string;
  memberAgentIds?: string[];
  addMemberAgentIds?: string[];
  removeMemberAgentIds?: string[];
  leadAgentId?: string;
  icon?: { name: string; hue: number };
  imagePath?: string;
  archived?: boolean;
  query?: string;
  hue?: number;
  key?: string;
  quote?: string;
}

interface ToolLog {
  held?: string;
  turnId: string;
  result: { success: boolean; contentItems: { type: string; text: string }[] } | null;
  error: unknown;
}

const report: {
  calls: { name: string; turnId: string; success: boolean | null; text: string }[];
  checks: { name: string; passed: boolean }[];
  passed: boolean;
  error?: string;
} = { calls: [], checks: [], passed: false };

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

function fakeLogs(): ToolLog[] {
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

const toolLogs = () => fakeLogs().filter((entry) => !entry.held);
const heldTurns = () => fakeLogs().flatMap((entry) => (entry.held ? [entry.held] : []));
const releaseHeldTurn = () => writeFile(`${heldRelease}${heldTurns().at(-1)}`, "");

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition });
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
const vault = new VaultService({
  store: new VaultStore(join(root, "openbot-vault.json"), {
    encrypt: (value: string) => Buffer.from(value, "utf8").reverse(),
    decrypt: (value: Buffer) => Buffer.from(value).reverse().toString("utf8"),
  }),
  canPersist: () => true,
});
await Effect.runPromise(vault.load());
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
  timezone: () => "UTC",
  channelPersonAgentLevel: () => "manage",
  channelRemotePerson: (personId) => personId === MEMBER.id || personId === ADMIN.id,
  personCanAdminister: (personId) => personId !== MEMBER.id,
  vaultItems: vault.items,
  agentApiKeys: new AgentApiKeys(join(root, "api-keys"), vault.items),
});
const prompts: Extract<AgentEvent, { type: "prompt" }>[] = [];
agents.on("event", (event) => {
  if (event.type === "prompt") prompts.push(event);
});

const channels = () => agents.channels;
const channelOf = (channelId: string) => channels().store.get(channelId);
const memberIds = (channelId: string) => channelOf(channelId).members.map((member) => member.agentId);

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
  report.calls.push({ name, turnId: entry.turnId, success: entry.result?.success ?? null, text });
  return { success: entry.result?.success === true, text };
}

async function callFromChat(
  name: string,
  agentId: string,
  tool: string,
  args: ChannelToolArgs,
  sender: { id: string; name: string } = PERSON,
) {
  const before = toolLogs().length;
  await runCauseEffect(
    agents.sendMessage(
      { agentId, text: `${CALL_MARK} <<ARGS${JSON.stringify({ __tool: tool, ...args })}ARGS>>` },
      sender,
    ),
  );
  const result = await logged(name, before);
  await idle(agentId);
  return result;
}

const callText = (tool: string, args: ChannelToolArgs) =>
  `${CALL_MARK} <<ARGS${JSON.stringify({ __tool: tool, ...args })}ARGS>>`;

function threadsIdle(agentId: string) {
  return waitFor("the side thread turns to end", () =>
    agents.listTasks(agentId).tasks.every((task) => task.state !== "running" && task.state !== "queued"),
  );
}

async function callFromNewThread(
  name: string,
  agentId: string,
  tool: string,
  args: ChannelToolArgs,
  sender: { id: string; name: string },
) {
  const before = toolLogs().length;
  await runCauseEffect(agents.startTask({ agentId, text: callText(tool, args) }, sender));
  const result = await logged(name, before);
  await threadsIdle(agentId);
  return result;
}

const refusesMember = (result: { success: boolean; text: string }) =>
  !result.success &&
  result.text.includes("not an owner or admin") &&
  result.text.includes("ask an owner or admin") &&
  result.text.includes("Do not retry");

function resultChannelId(text: string): string {
  return z.object({ channel: z.object({ id: z.string() }) }).parse(JSON.parse(text)).channel.id;
}

try {
  await runCauseEffect(agents.initialize());
  const create = async (name: string) => {
    const agent = await runCauseEffect(
      agents.createAgent({
        name,
        description: `${name} works in a channel.`,
        avatarSeed: name.toLowerCase(),
        avatarHue: null,
        initialMessage: "Hello.",
      }),
    );
    await idle(agent.id);
    return agent;
  };
  const lead = await create("Lead");
  const tester = await create("Tester");
  const writer = await create("Writer");
  const hidden = await create("Hidden");
  await runCauseEffect(agents.setAgentHidden({ agentId: hidden.id, hidden: true }));
  const imagePath = join(lead.workspacePath, "channel.png");
  await writeFile(imagePath, PNG);
  await writeFile(join(lead.workspacePath, "notes.txt"), "Not an image.");

  const channelCount = () => channels().store.ids().length;
  const outsideLead = await callFromChat("create with an outside lead", lead.id, "create_channel", {
    name: "launch",
    memberAgentIds: [lead.id],
    leadAgentId: tester.id,
  });
  pass(
    "The lead must be a member",
    !outsideLead.success && outsideLead.text.includes("leadAgentId") && channelCount() === 0,
    outsideLead.text,
  );
  const badImage = await callFromChat("create with a text file as image", lead.id, "create_channel", {
    name: "launch",
    memberAgentIds: [lead.id],
    imagePath: "notes.txt",
  });
  pass(
    "A file that is not an image refuses the call",
    !badImage.success && badImage.text.includes("valid PNG") && channelCount() === 0,
    badImage.text,
  );
  const both = await callFromChat("create with icon and image", lead.id, "create_channel", {
    name: "launch",
    memberAgentIds: [lead.id],
    icon: { name: "megaphone", hue: 30 },
    imagePath: "channel.png",
  });
  pass("An icon and an image together are refused", !both.success && both.text.includes("not both"), both.text);
  const badHue = await callFromChat("create with an unknown hue", lead.id, "create_channel", {
    name: "launch",
    memberAgentIds: [lead.id],
    icon: { name: "megaphone", hue: 31 },
  });
  pass("An unknown hue is refused", !badHue.success && channelCount() === 0, badHue.text);
  const miscopied = await callFromChat("create with a miscopied member id", lead.id, "create_channel", {
    name: "launch",
    memberAgentIds: [lead.id, tester.id.slice(0, -1)],
  });
  pass(
    "A miscopied member id names the near agent and creates no channel",
    !miscopied.success &&
      miscopied.text.includes(tester.id) &&
      miscopied.text.includes(tester.name) &&
      channelCount() === 0,
    miscopied.text,
  );
  const misplacedHue = await callFromChat("create with a hue outside icon", lead.id, "create_channel", {
    name: "launch",
    memberAgentIds: [lead.id],
    hue: 30,
  });
  pass(
    "A field that create_channel does not take is refused with the fields that it takes",
    !misplacedHue.success &&
      misplacedHue.text.includes("Remove the fields that create_channel does not take. It takes: name,") &&
      misplacedHue.text.includes("icon") &&
      !misplacedHue.text.includes("profile") &&
      channelCount() === 0,
    misplacedHue.text,
  );

  const created = await callFromChat("create", lead.id, "create_channel", {
    name: "launch",
    title: "Release work",
    instructions: "Ship the release.",
    memberAgentIds: [lead.id, tester.id],
    icon: { name: "megaphone", hue: 30 },
  });
  pass("Creating a channel succeeds", created.success, created.text);
  const channelId = resultChannelId(created.text);
  const made = channelOf(channelId);
  pass(
    "The new channel has the name, members, lead and icon",
    made.name === "launch" &&
      made.title === "Release work" &&
      made.instructions === "Ship the release." &&
      memberIds(channelId).join() === [lead.id, tester.id].join() &&
      made.leadAgentId === lead.id &&
      made.icon?.name === "megaphone" &&
      made.icon.hue === 30 &&
      !made.imageUrl &&
      !made.archived,
    JSON.stringify(made),
  );
  const listed = await callFromChat("list", lead.id, "list_channels", {});
  pass(
    "list_channels shows the instructions of the new channel",
    listed.success && listed.text.includes('"instructions":"Ship the release."'),
    listed.text,
  );
  pass(
    "list_channels shows the new channel",
    channels()
      .handoffTargets()
      .some((target) => target.id === channelId),
  );

  const updated = await callFromChat("update", lead.id, "update_channel", {
    channelId,
    name: "release",
    addMemberAgentIds: [writer.id],
    removeMemberAgentIds: [tester.id],
    leadAgentId: writer.id,
    imagePath,
  });
  const changed = channelOf(channelId);
  pass(
    "The update changes the name, members, lead and image",
    updated.success &&
      changed.name === "release" &&
      changed.instructions === "Ship the release." &&
      memberIds(channelId).join() === [lead.id, writer.id].join() &&
      changed.leadAgentId === writer.id &&
      Boolean(changed.imageUrl),
    updated.text,
  );
  pass("The result shows the image", updated.text.includes('"hasImage":true'), updated.text);

  const iconAgain = await callFromChat("set an icon", lead.id, "update_channel", {
    channelId,
    icon: { name: "code", hue: 245 },
  });
  const withIcon = channelOf(channelId);
  pass(
    "An icon removes the image",
    iconAgain.success && withIcon.icon?.name === "code" && withIcon.icon.hue === 245 && !withIcon.imageUrl,
    iconAgain.text,
  );

  const noLead = await callFromChat("remove the lead", lead.id, "update_channel", {
    channelId,
    removeMemberAgentIds: [writer.id],
  });
  pass(
    "Removing the lead clears the lead",
    noLead.success && channelOf(channelId).leadAgentId === null && memberIds(channelId).join() === lead.id,
    noLead.text,
  );

  const archived = await callFromChat("archive", lead.id, "update_channel", { channelId, archived: true });
  pass("Archiving succeeds", archived.success && channelOf(channelId).archived, archived.text);
  pass(
    "list_channels shows the archived channel only with archived",
    !channels()
      .handoffTargets()
      .some((target) => target.id === channelId) &&
      channels()
        .handoffTargets(true)
        .some((target) => target.id === channelId),
  );
  const refusedRestore = await callFromChat("restore with a refused change", lead.id, "update_channel", {
    channelId,
    archived: false,
    leadAgentId: hidden.id,
  });
  pass(
    "A restore with a refused change leaves the channel archived",
    !refusedRestore.success && refusedRestore.text.includes("leadAgentId") && channelOf(channelId).archived,
    refusedRestore.text,
  );
  const extraKey = await callFromChat("list with an extra key", lead.id, "list_channels", { query: "release" });
  pass(
    "list_channels ignores a key it does not know",
    extraKey.success && extraKey.text.includes('"channels"'),
    extraKey.text,
  );
  const restored = await callFromChat("restore", lead.id, "update_channel", {
    channelId,
    archived: false,
    title: "Back again",
  });
  pass(
    "Restoring with a change succeeds",
    restored.success && !channelOf(channelId).archived && channelOf(channelId).title === "Back again",
    restored.text,
  );
  const unknown = await callFromChat("update an unknown channel", lead.id, "update_channel", {
    channelId: randomUUID(),
    name: "x",
  });
  pass("An unknown channel is refused", !unknown.success && unknown.text.includes("list_channels"), unknown.text);

  const savedText = { name: channelOf(channelId).name, title: channelOf(channelId).title };
  const astralName = `🏭${"x".repeat(79)}`;
  const astralTitle = `🏭${"t".repeat(119)}`;
  const tooLongName = await callFromChat("name over 80 units", lead.id, "update_channel", {
    channelId,
    name: astralName,
  });
  pass(
    "A name of 80 code points and 81 UTF-16 units is refused",
    !tooLongName.success &&
      tooLongName.text.includes("name has 81 characters. Reduce it to 80 characters or fewer.") &&
      channelOf(channelId).name === savedText.name,
    tooLongName.text,
  );
  channels().store.update({ ...channelOf(channelId), name: astralName, title: astralTitle });
  const cutName = astralName.slice(0, 80);
  const cutTitle = astralTitle.slice(0, 120);
  pass(
    "A stored name and title over the limit open cut at a code point border",
    channelOf(channelId).name === cutName && channelOf(channelId).title === cutTitle,
    JSON.stringify(channelOf(channelId).name),
  );
  const listedLong = await callFromChat("list with a long stored name", lead.id, "list_channels", {});
  pass(
    "list_channels works with a long stored name",
    listedLong.success && listedLong.text.includes(channelId),
    listedLong.text,
  );
  channels().store.rebuild(channelId);
  pass("A replay of the long stored name opens the channel", channelOf(channelId).name === cutName);
  const archivedLong = await callFromChat("archive a long stored name", lead.id, "update_channel", {
    channelId,
    archived: true,
  });
  const restoredLong = await callFromChat("restore a long stored name", lead.id, "update_channel", {
    channelId,
    archived: false,
  });
  pass(
    "A channel with a long stored name can be archived and restored",
    archivedLong.success && restoredLong.success && !channelOf(channelId).archived,
    `${archivedLong.text}\n${restoredLong.text}`,
  );
  const renamedLong = await callFromChat("rename a long stored name", lead.id, "update_channel", {
    channelId,
    name: savedText.name,
    title: savedText.title,
  });
  pass(
    "A channel with a long stored name can be renamed",
    renamedLong.success && channelOf(channelId).name === savedText.name,
    renamedLong.text,
  );

  const fromChannel = async (
    name: string,
    tool: string,
    args: ChannelToolArgs,
    sender: { id: string; name: string },
    rawArgs?: string,
    beforeResult?: () => Promise<void>,
  ) => {
    const before = toolLogs().length;
    await runCauseEffect(
      channels().command(
        {
          type: "send",
          operationId: randomUUID(),
          channelId,
          text: `${CALL_MARK} <<ARGS${rawArgs ?? JSON.stringify({ __tool: tool, ...args })}ARGS>>`,
          recipientAgentId: lead.id,
          replyToMessageId: null,
          attachmentDraftIds: [],
        },
        sender,
      ),
    );
    await beforeResult?.();
    const result = await logged(name, before);
    await waitFor("the channel tasks to end", () =>
      channels()
        .store.tasks(channelId)
        .every((task) => !["queued", "running", "waiting"].includes(task.state)),
    );
    return result;
  };
  const ownChannel = await fromChannel(
    "update the task's own channel",
    "update_channel",
    { channelId, name: "taken" },
    PERSON,
  );
  pass(
    "A channel task cannot change its own channel with update_channel",
    !ownChannel.success && ownChannel.text.includes("channel_add_member") && channelOf(channelId).name === "release",
    ownChannel.text,
  );
  const finished = channels()
    .store.messages(channelId)
    .find((message) => message.author.kind === "agent" && message.message.text === "Done.");
  pass("The channel has a finished agent message to quote", finished?.message.status === "completed");
  for (const [name, args] of [
    ["pin by quote in a channel", { quote: "Done." }],
    ["pin with no quote in a channel", {}],
  ] as const) {
    const pinInChannel = await fromChannel(name, "pin_message", args, PERSON);
    pass(
      `The tool says that a channel keeps no pins: ${name}`,
      !pinInChannel.success && pinInChannel.text.includes("This chat keeps no pins"),
      pinInChannel.text,
    );
  }
  const countBeforeTask = channelCount();
  const createdInTask = await fromChannel(
    "create from a channel task",
    "create_channel",
    { name: "training", memberAgentIds: [lead.id, tester.id] },
    PERSON,
  );
  const trainingId = createdInTask.success ? resultChannelId(createdInTask.text) : "";
  pass(
    "A channel task that the user started creates a channel",
    createdInTask.success &&
      channelCount() === countBeforeTask + 1 &&
      memberIds(trainingId).join() === [lead.id, tester.id].join(),
    createdInTask.text,
  );
  const updatedInTask = await fromChannel(
    "update another channel from a channel task",
    "update_channel",
    { channelId: trainingId, addMemberAgentIds: [writer.id], title: "Onboarding" },
    PERSON,
  );
  pass(
    "A channel task that the user started changes another channel",
    updatedInTask.success &&
      memberIds(trainingId).includes(writer.id) &&
      channelOf(trainingId).title === "Onboarding" &&
      channelOf(channelId).name === "release",
    updatedInTask.text,
  );
  const memberInTask = await fromChannel(
    "create from a team member's channel request",
    "create_channel",
    { name: "from-member-task", memberAgentIds: [lead.id] },
    MEMBER,
  );
  pass(
    "A team member's channel request cannot use create_channel",
    refusesMember(memberInTask) && channelCount() === countBeforeTask + 1,
    memberInTask.text,
  );
  const adminInTask = await fromChannel(
    "create from an admin's channel request",
    "create_channel",
    { name: "from-admin-task", memberAgentIds: [lead.id] },
    ADMIN,
  );
  const adminUpdateInTask = await fromChannel(
    "rename from an admin's channel request",
    "update_channel",
    { channelId: trainingId, name: "training-admin" },
    ADMIN,
  );
  pass(
    "A server admin's channel request creates and renames a channel",
    adminInTask.success &&
      adminUpdateInTask.success &&
      channelCount() === countBeforeTask + 2 &&
      channelOf(trainingId).name === "training-admin",
    `${adminInTask.text} ${adminUpdateInTask.text}`,
  );
  const beforeMixedTask = toolLogs().length;
  const sendToChannel = (text: string, sender: { id: string; name: string }) =>
    runCauseEffect(
      channels().command(
        {
          type: "send",
          operationId: randomUUID(),
          channelId,
          text,
          recipientAgentId: lead.id,
          replyToMessageId: null,
          attachmentDraftIds: [],
        },
        sender,
      ),
    );
  const startMixedTask = async (hold: string, tool: string, args: ChannelToolArgs) => {
    const heldBefore = heldTurns().length;
    await sendToChannel(`Plan the week. ${hold}`, MEMBER);
    await waitFor("the member's channel turn", () => heldTurns().length > heldBefore);
    const memberTask = channels().store.tasks(channelId).at(-1);
    assert.ok(memberTask);
    await runCauseEffect(
      channels().command(
        { type: "stop", operationId: randomUUID(), channelId, taskId: memberTask.id, recipientAgentId: null },
        MEMBER,
      ),
    );
    await waitFor("the member's task to stop", () =>
      channels()
        .store.assignments(channelId)
        .every((item) => !["queued", "starting", "running"].includes(item.state)),
    );
    await sendToChannel(`continue ${callText(tool, args)}`, ADMIN);
    const mixed = channels()
      .store.tasks(channelId)
      .find((task) => task.id === memberTask.id);
    assert.equal(mixed?.sourceMessageIds.length, 2, "the admin's message did not join the member's task");
  };
  await startMixedTask("HOLD-TURN-task", "create_channel", { name: "from-mixed-task", memberAgentIds: [lead.id] });
  const mixedTask = await logged("create from a request of a member and an admin", beforeMixedTask);
  await waitFor("the mixed channel task to end", () =>
    channels()
      .store.tasks(channelId)
      .every((task) => !["queued", "running", "waiting"].includes(task.state)),
  );
  pass(
    "A channel request that a member started cannot use create_channel, also after an admin continues it",
    refusesMember(mixedTask) && channelCount() === countBeforeTask + 2,
    mixedTask.text,
  );

  const channelTasksEnd = () =>
    waitFor("the channel tasks to end", () =>
      channels()
        .store.tasks(channelId)
        .every((task) => !["queued", "running", "waiting"].includes(task.state)),
    );
  const ownerMessageId = channels()
    .store.tasks(channelId)
    .flatMap((task) => task.sourceMessageIds)
    .find((id) => channels().store.message(channelId, id)?.author.id === PERSON.id);
  assert.ok(ownerMessageId, "the channel has no message of the owner");
  const addTester = await callFromChat("add the second agent", lead.id, "update_channel", {
    channelId,
    addMemberAgentIds: [tester.id],
  });
  assert.ok(addTester.success, addTester.text);
  const delegation = (name: string): ChannelToolArgs => ({
    recipientAgentId: tester.id,
    task: `DELEGATE-${name}-${tester.id}`,
    expectedResult: "The channel.",
    sourceMessageIds: [ownerMessageId],
  });
  for (const tool of ["channel_assign", "channel_transfer"]) {
    const name = tool === "channel_assign" ? "assigned-mixed" : "transferred-mixed";
    const beforeDelegation = toolLogs().length;
    await startMixedTask(`HOLD-TURN-${tool}`, tool, delegation(name));
    const passedOn = await logged(`${tool} of a mixed request`, beforeDelegation);
    const delegated = await logged(`create after ${tool} of a mixed request`, beforeDelegation + 1);
    await channelTasksEnd();
    pass(
      `A member's request stays refused after ${tool} gives it to another agent`,
      passedOn.success && refusesMember(delegated) && channelCount() === countBeforeTask + 2,
      `${passedOn.text} ${delegated.text}`,
    );
  }
  const beforeAdminDelegation = toolLogs().length;
  await sendToChannel(callText("channel_assign", delegation("assigned-admin")), ADMIN);
  await logged("channel_assign of an admin's request", beforeAdminDelegation);
  const adminDelegated = await logged("create after an admin's request is assigned", beforeAdminDelegation + 1);
  await channelTasksEnd();
  pass(
    "An admin's request still creates a channel after the lead assigns it",
    adminDelegated.success && channelCount() === countBeforeTask + 3,
    adminDelegated.text,
  );

  const vaultKey = (name: string) => vault.items.apiKeys(lead.id).find((key) => key.name === name)?.value;
  const pastedKey = "e2e-channel-key-6369-a1";
  const saved = await fromChannel(
    "save a key from the user's channel request",
    "save_api_key",
    { name: "CHANNEL_TOKEN", key: pastedKey },
    PERSON,
  );
  pass(
    "A key in the user's channel request goes to the Vault",
    saved.success && vaultKey("CHANNEL_TOKEN") === pastedKey && !saved.text.includes(pastedKey),
    saved.text,
  );
  const notInRequest = await fromChannel(
    "save a key that the request does not hold",
    "save_api_key",
    {},
    PERSON,
    '{"__tool":"save_api_key","name":"CHANNEL_TOKEN","key":"e2e-other-\\u0041-6369"}',
  );
  pass(
    "A key that is not in the user's channel request is refused, and the agent gets the form tool",
    !notInRequest.success && notInRequest.text.includes("request_api_key") && vaultKey("CHANNEL_TOKEN") === pastedKey,
    notInRequest.text,
  );
  const partOfToken = await fromChannel(
    "save a part of a token in the request",
    "save_api_key",
    {},
    PERSON,
    '{"__tool":"save_api_key","name":"CHANNEL_TOKEN","key":"e2e-chann\\u0065l-key","notes":"from e2e-channel-key-6369-zz"}',
  );
  const shortKey = await fromChannel(
    "save a short word of the request",
    "save_api_key",
    { name: "CHANNEL_TOKEN", key: "short" },
    PERSON,
  );
  pass(
    "A part of a token or a short word of the user's channel request is refused",
    !partOfToken.success &&
      !shortKey.success &&
      shortKey.text.includes("request_api_key") &&
      vaultKey("CHANNEL_TOKEN") === pastedKey,
    `${partOfToken.text}\n${shortKey.text}`,
  );
  const memberKey = await fromChannel(
    "save a key from a team member's channel request",
    "save_api_key",
    { name: "CHANNEL_TOKEN", key: "e2e-member-key-6369" },
    MEMBER,
  );
  pass(
    "A team member's channel request cannot save a key to the Vault",
    !memberKey.success && memberKey.text.includes("request_api_key") && vaultKey("CHANNEL_TOKEN") === pastedKey,
    memberKey.text,
  );
  const replaced = await fromChannel(
    "replace a saved key from the user's channel request",
    "save_api_key",
    { name: "CHANNEL_TOKEN", key: "e2e-channel-key-6369-new" },
    PERSON,
  );
  pass(
    "A channel request cannot replace a saved key",
    !replaced.success && replaced.text.includes("saved already") && vaultKey("CHANNEL_TOKEN") === pastedKey,
    replaced.text,
  );
  const envKey = "e2e-env-key-6369-c3";
  const fromEnvLine = await fromChannel(
    "save a key from a NAME=value line",
    "save_api_key",
    {},
    PERSON,
    '{"__tool":"save_api_key","name":"ENV_TOKEN","key":"e2e-env-k\\u0065y-6369-c3","notes":"ENV_TOKEN=e2e-env-key-6369-c3"}',
  );
  pass(
    "A key after NAME= in the user's channel request goes to the Vault",
    fromEnvLine.success && vaultKey("ENV_TOKEN") === envKey,
    fromEnvLine.text,
  );
  const formArgs = { name: "FORM_TOKEN", title: "Form token" };
  const formKey = "e2e-form-key-6369-b2";
  const promptsBefore = prompts.length;
  const fromForm = await fromChannel(
    "request a key in a channel task",
    "request_api_key",
    formArgs,
    PERSON,
    undefined,
    async () => {
      const prompt = await waitFor("the key form", () =>
        prompts.slice(promptsBefore).find((item) => item.agentId === lead.id),
      );
      const spec = apiKeyFormSpec({ ...formArgs, vault: true });
      assert.ok(spec?.type === "form", "the router would refuse this form");
      const scope = spec.fields?.find((field) => field.id === API_KEY_SCOPE_FIELD_ID)?.value;
      const values = {
        [API_KEY_FIELD_ID]: formKey,
        ...(scope === undefined ? {} : { [API_KEY_SCOPE_FIELD_ID]: scope }),
      };
      await runCauseEffect(
        agents.respondToPrompt({
          requestId: prompt.requestId,
          answers: uiBlockAnswersFromResponse(spec, { actionId: "submit", values }),
        }),
      );
    },
  );
  pass(
    "request_api_key shows its form in a channel task, and the answer saves the key to the Vault",
    fromForm.success && vaultKey("FORM_TOKEN") === formKey && !fromForm.text.includes(formKey),
    fromForm.text,
  );

  const saveOwnKey = (name: string, key: string) =>
    runCauseEffect(vault.items.saveApiKey({ name, key }, { id: lead.id, name: lead.name }, true));
  await saveOwnKey("FORM_TOKEN", "e2e-own-key-35833-d4");
  const removedOverShared = await callFromChat("remove an own key over a shared key", lead.id, "remove_api_key", {
    name: "FORM_TOKEN",
  });
  pass(
    "Removing an own key says that a Vault key with the same name remains (#35833)",
    removedOverShared.success &&
      removedOverShared.text.includes('"status":"removed"') &&
      removedOverShared.text.includes("Server settings > Vault") &&
      !removedOverShared.text.includes(formKey) &&
      vaultKey("FORM_TOKEN") === formKey,
    removedOverShared.text,
  );
  const removedShared = await callFromChat("remove a shared key", lead.id, "remove_api_key", { name: "FORM_TOKEN" });
  pass(
    "An agent cannot remove a Vault key that other agents use",
    !removedShared.success &&
      removedShared.text.includes("Server settings > Vault") &&
      vaultKey("FORM_TOKEN") === formKey,
    removedShared.text,
  );
  await saveOwnKey("OWN_TOKEN", "e2e-own-key-35833-e5");
  const removedOwn = await callFromChat("remove an own key", lead.id, "remove_api_key", { name: "OWN_TOKEN" });
  pass(
    "Removing the only key with a name gives no note about the Vault",
    removedOwn.success &&
      removedOwn.text.includes('"status":"removed"') &&
      !removedOwn.text.includes("Vault") &&
      vaultKey("OWN_TOKEN") === undefined,
    removedOwn.text,
  );

  const beforeRun = toolLogs().length;
  const countBeforeRun = channelCount();
  const runner = agents.createRoutine({
    agentId: lead.id,
    name: "Injected",
    instruction: `${CALL_MARK} <<ARGS${JSON.stringify({ __tool: "create_channel", name: "from-run", memberAgentIds: [lead.id] })}ARGS>>`,
    active: false,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
  });
  await runCauseEffect(agents.testRoutine({ agentId: lead.id, routineId: runner.id }));
  const fromRun = await logged("create from a routine run", beforeRun);
  await idle(lead.id);
  pass(
    "A routine run cannot use create_channel",
    !fromRun.success && fromRun.text.includes("Only a person's message") && channelCount() === countBeforeRun,
    fromRun.text,
  );

  const fromMember = await callFromChat(
    "create from a team member",
    lead.id,
    "create_channel",
    { name: "from-member", memberAgentIds: [lead.id] },
    MEMBER,
  );
  const memberRename = await callFromChat(
    "rename from a team member",
    lead.id,
    "update_channel",
    { channelId: trainingId, name: "taken-by-member" },
    MEMBER,
  );
  const memberThread = await callFromNewThread(
    "create from a team member's thread",
    lead.id,
    "create_channel",
    { name: "from-member-thread", memberAgentIds: [lead.id] },
    MEMBER,
  );
  pass(
    "A team member's message cannot create or change a channel, and the refusal names who can ask",
    [fromMember, memberRename, memberThread].every(refusesMember) &&
      channelCount() === countBeforeRun &&
      channelOf(trainingId).name === "training-admin",
    `${fromMember.text} ${memberRename.text} ${memberThread.text}`,
  );

  const fromAdmin = await callFromChat(
    "create from a server admin",
    lead.id,
    "create_channel",
    { name: "from-admin", memberAgentIds: [lead.id] },
    ADMIN,
  );
  const adminChannelId = fromAdmin.success ? resultChannelId(fromAdmin.text) : "";
  const adminChange = await callFromChat(
    "rename and archive from a server admin",
    lead.id,
    "update_channel",
    { channelId: adminChannelId, name: "by-admin", archived: true },
    ADMIN,
  );
  const adminThread = await callFromNewThread(
    "create from an admin's thread",
    lead.id,
    "create_channel",
    { name: "from-admin-thread", memberAgentIds: [lead.id] },
    ADMIN,
  );
  pass(
    "A server admin's message creates, renames and archives a channel, also in a thread that the admin opened",
    fromAdmin.success &&
      adminChange.success &&
      adminThread.success &&
      channelOf(adminChannelId).name === "by-admin" &&
      channelOf(adminChannelId).archived &&
      channelCount() === countBeforeRun + 2,
    `${fromAdmin.text} ${adminChange.text} ${adminThread.text}`,
  );

  const started = await callFromChat("start a thread as the agent", lead.id, "start_task", {
    title: "Agent thread",
    brief: "Say hello.",
  });
  await threadsIdle(lead.id);
  const agentThread = agents.listTasks(lead.id).tasks.find((task) => task.origin === "agent");
  assert.ok(started.success && agentThread, started.text);
  const beforeAgentThread = toolLogs().length;
  await runCauseEffect(
    agents.sendMessage(
      {
        agentId: lead.id,
        taskId: agentThread.id,
        text: callText("create_channel", { name: "from-agent-thread", memberAgentIds: [lead.id] }),
      },
      ADMIN,
    ),
  );
  const inAgentThread = await logged("create in the agent's thread", beforeAgentThread);
  await threadsIdle(lead.id);
  pass(
    "A message in a thread that the agent started is sent to the main chat",
    !inAgentThread.success && inAgentThread.text.includes("main chat") && channelCount() === countBeforeRun + 2,
    inAgentThread.text,
  );

  const heldBeforeChat = heldTurns().length;
  const beforeMixedChat = toolLogs().length;
  await runCauseEffect(agents.sendMessage({ agentId: writer.id, text: "Plan the week. HOLD-TURN-chat" }, MEMBER));
  await waitFor("the member's held turn", () => heldTurns().length > heldBeforeChat);
  while ((await runCauseEffect(agents.readConversation(writer.id))).activeTurnId !== heldTurns().at(-1))
    await new Promise((done) => setTimeout(done, 25));
  await runCauseEffect(
    agents.sendMessage(
      { agentId: writer.id, text: callText("create_channel", { name: "from-mixed", memberAgentIds: [writer.id] }) },
      ADMIN,
    ),
  );
  await waitFor("both messages in one turn", () => {
    const [first, second] = agents.listQueue(writer.id).deliveries.slice(-2);
    return first?.status === "running" && second?.status === "running" && first.turnId === second.turnId;
  });
  await releaseHeldTurn();
  const mixedChat = await logged("create from a turn of a member and an admin", beforeMixedChat);
  await idle(writer.id);
  pass(
    "A turn with a member's and an admin's message cannot use create_channel",
    refusesMember(mixedChat) && channelCount() === countBeforeRun + 2,
    mixedChat.text,
  );

  const params = {
    threadId: "retry-thread",
    turnId: "retry-turn",
    callId: "retry-call",
    namespace: "openbot",
    tool: "create_channel",
    arguments: { name: "retry", memberAgentIds: [lead.id, writer.id], icon: { name: "star", hue: 55 } },
  };
  const dependencies = { channels: channels(), listAgents: () => agents.listAgents(), decodeAvatar: null };
  const first = await runCauseEffect(handleChannelAgentTool(params, lead.id, dependencies));
  const count = channelCount();
  await runCauseEffect(agents.setAgentHidden({ agentId: writer.id, hidden: true }));
  const second = await runCauseEffect(handleChannelAgentTool(params, lead.id, dependencies));
  const firstText = first.contentItems.map((item) => ("text" in item ? item.text : "")).join();
  const secondText = second.contentItems.map((item) => ("text" in item ? item.text : "")).join();
  pass(
    "A repeated call makes one channel, also after a member is hidden",
    first.success &&
      second.success &&
      channelCount() === count &&
      resultChannelId(firstText) === resultChannelId(secondText),
    secondText,
  );

  const hiddenMember = await callFromChat("create with a hidden agent", lead.id, "create_channel", {
    name: "night",
    memberAgentIds: [lead.id, hidden.id],
  });
  pass(
    "A hidden agent becomes a member",
    hiddenMember.success && memberIds(resultChannelId(hiddenMember.text)).includes(hidden.id),
    hiddenMember.text,
  );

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
