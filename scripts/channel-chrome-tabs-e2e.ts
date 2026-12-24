import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import type { ClientBrowserCommand, ClientTab } from "@openbot/contracts/team-protocol/client-browser-v1";
import { Effect } from "effect";
import { ClientBrowserHub } from "../src/main/client-browser-hub";
import { idleAgentBrowser } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/channel-chrome-tabs-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-channel-chrome-tabs-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");
const commandFile = join(root, "commands.jsonl");
const TITLE = "Tangerine Page";

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) { process.stdout.write("codex-cli 0.160.1\\n"); process.exit(0); }
const LOG = ${JSON.stringify(fakeLog)};
const COMMANDS = ${JSON.stringify(commandFile)};
const log = (entry) => fs.appendFileSync(LOG, JSON.stringify(entry) + "\\n");
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const running = new Map();
const wasHeld = (name) => fs.existsSync(LOG) && fs.readFileSync(LOG, "utf8").includes('"hold":"' + name + '"');
process.stdout.on("error", (error) => { if (error.code === "EPIPE") process.exit(0); throw error; });
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const finish = (turnId, status, answer) => {
  const turn = running.get(turnId);
  if (!turn) return;
  running.delete(turnId);
  if (status === "completed") {
    const item = { type: "agentMessage", id: "message-" + turnId, text: answer || "Done.", phase: "final_answer" };
    write({ method: "item/completed", params: { threadId: turn.threadId, turnId, item } });
  }
  write({ method: "turn/completed", params: { threadId: turn.threadId, turn: { id: turnId, status } } });
  log({ event: "turn-end", turnId, status });
};
const answers = new Map();
let read = 0;
setInterval(() => {
  const lines = fs.existsSync(COMMANDS) ? fs.readFileSync(COMMANDS, "utf8").split("\\n").slice(0, -1) : [];
  for (const line of lines.slice(read)) {
    const command = JSON.parse(line);
    if (!running.has(command.turnId)) continue;
    if (command.finish) { finish(command.turnId, "completed", command.answer); continue; }
    const id = "call-" + command.id;
    answers.set(id, command.id);
    write({ id, method: "item/tool/call", params: { threadId: running.get(command.turnId).threadId, turnId: command.turnId, callId: id, namespace: command.namespace, tool: command.tool, arguments: command.arguments } });
  }
  read = lines.length;
}, 25);
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-5.5", displayName: "GPT-5.5" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + process.pid + "-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + process.pid + "-" + (++turns);
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      const named = text.includes("Select the channel members") ? null : [...text.matchAll(/HOLD-([a-z-]+)/g)].at(-1);
      const hold = named && named[1].startsWith("direct-") && wasHeld(named[1]) ? null : named;
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      running.set(turnId, { threadId: params.threadId });
      log({ event: "turn-start", turnId, hold: hold ? hold[1] : null, text });
      if (!hold) setTimeout(() => finish(turnId, "completed"), 50);
      return;
    }
    case "turn/steer":
      log({ event: "steer", turnId: params.expectedTurnId, text: (params.input || []).map((item) => item.text || "").join("\\n") });
      return write({ id: message.id, result: { turnId: params.expectedTurnId } });
    case "turn/interrupt":
      log({ event: "interrupt", turnId: params.turnId });
      write({ id: message.id, result: {} });
      return finish(params.turnId, "interrupted");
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
      else if (answers.has(message.id)) log({ event: "tool", id: answers.get(message.id), text: JSON.stringify(message.result ?? message.error) });
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface FakeEvent {
  event: "turn-start" | "turn-end" | "steer" | "interrupt" | "tool";
  turnId?: string;
  hold?: string | null;
  id?: string;
  text?: string;
}

interface Person {
  id: string;
  name: string;
}

const ANN: Person = { id: "member-ann", name: "Ann" };
const BOB: Person = { id: "member-bob", name: "Bob" };

async function waitFor<T>(label: string, read: () => T | null | undefined | false): Promise<T> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function fakeEvents(): FakeEvent[] {
  try {
    return readFileSync(fakeLog, "utf8")
      .split("\n")
      .slice(0, -1)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

const report: { checks: { name: string; passed: boolean; detail: unknown }[]; passed: boolean; error?: string } = {
  checks: [],
  passed: false,
};

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const clientBrowser = new ClientBrowserHub();
const ANN_TAB = { id: "7", url: "https://example.com/", title: TITLE, active: true };
const AGENT_TAB = { id: "8", url: "https://example.org/", title: "Papaya Page", active: true };
const annShares = (tabs: ClientTab[]) => clientBrowser.setPresence(ANN.id, "session-ann", { sharing: true, tabs });
annShares([ANN_TAB]);
const chromeCommands: ClientBrowserCommand[] = [];
clientBrowser.subscribe((memberId, sessionId, event) => {
  chromeCommands.push(event.command);
  const tab = event.command.kind === "open" ? AGENT_TAB : null;
  queueMicrotask(() =>
    clientBrowser.resolve(memberId, sessionId, {
      id: event.id,
      ok: true,
      result: { text: `Ran ${event.command.kind}.`, image: null, tab },
    }),
  );
  return true;
});
const agents = new AgentService({
  store,
  mailbox,
  browser: {
    ...idleAgentBrowser,
    handleDynamicTool: () => Effect.succeed({ success: true, contentItems: [{ type: "inputText", text: "{}" }] }),
  },
  clientBrowser,
  busyMessageMode: () => "queue",
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
});

async function createAgent(name: string) {
  const agent = await runCauseEffect(
    agents.createAgent({
      name,
      description: "Checks shared Chrome tabs in a channel.",
      avatarSeed: name.toLowerCase(),
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await waitFor(`${name}'s first turn`, () => {
    const { deliveries } = agents.listQueue(agent.id);
    return deliveries.length > 0 && deliveries.every((delivery) => delivery.status === "completed");
  });
  return agent;
}

async function command(turnId: string, call: { namespace: string; tool: string; arguments: unknown }): Promise<string> {
  const id = randomUUID();
  appendFileSync(commandFile, `${JSON.stringify({ id, turnId, ...call })}\n`);
  const answer = await waitFor(`the answer of ${call.tool}`, () => fakeEvents().find((event) => event.id === id));
  return answer.text ?? "";
}

const browserTool = (turnId: string, tool: string, args: unknown) =>
  command(turnId, { namespace: "openbot_browser", tool, arguments: args });
const listTabs = (turnId: string) => browserTool(turnId, "list_tabs", {});
const openInChrome = (turnId: string) =>
  browserTool(turnId, "open", { url: "https://example.org/", browser: "chrome" });
const chromeTabId = (text: string) => /chrome:[0-9a-f]{8}:[0-9a-f]{6}:\d+/u.exec(text)?.[0] ?? "";

async function openChannel(name: string, memberIds: string[]) {
  const channelId = randomUUID();
  await runCauseEffect(
    agents.channels.command(
      {
        type: "save",
        operationId: randomUUID(),
        channelId,
        draft: {
          name,
          title: "",
          instructions: "",
          members: memberIds.map((agentId) => ({ agentId })),
          leadAgentId: memberIds[0] ?? null,
        },
      },
      ANN,
    ),
  );
  const send = (person: Person, text: string, fromChrome: boolean) =>
    runCauseEffect(
      agents.channels.command(
        {
          type: "send",
          operationId: randomUUID(),
          channelId,
          text,
          recipientAgentId: memberIds[0] ?? null,
          replyToMessageId: null,
          attachmentDraftIds: [],
        },
        person,
        undefined,
        fromChrome,
      ),
    );
  const start = async (person: Person, fromChrome: boolean) => {
    await send(person, `HOLD-${name} read the page`, fromChrome);
    const turn = await heldTurn(name);
    await waitFor("the task to run", () =>
      agents.channels.store.assignments(channelId).some((item) => item.state === "running" && item.turnId === turn),
    );
    return turn;
  };
  const steer = async (person: Person, text: string, fromChrome: boolean, turnId: string) => {
    const before = fakeEvents().filter((event) => event.event === "steer" && event.turnId === turnId).length;
    await send(person, text, fromChrome);
    const after = fakeEvents().filter((event) => event.event === "steer" && event.turnId === turnId).length;
    assert.equal(after, before + 1, `"${text}" did not steer the running turn.`);
  };
  const finish = async (turnId: string) => {
    appendFileSync(commandFile, `${JSON.stringify({ turnId, finish: true })}\n`);
    await waitFor("the channel to be idle", () =>
      agents.channels.store
        .assignments(channelId)
        .every((item) => !["queued", "starting", "running"].includes(item.state)),
    );
  };
  const stop = async (turnId: string) => {
    const task = agents.channels.store.tasks(channelId).find((item) => item.state === "running");
    assert.ok(task, "No task runs.");
    await runCauseEffect(
      agents.channels.command(
        { type: "stop", operationId: randomUUID(), channelId, taskId: task.id, recipientAgentId: null },
        ANN,
      ),
    );
    await waitFor("the stopped turn to end", () =>
      fakeEvents().some((event) => event.event === "interrupt" && event.turnId === turnId),
    );
    await waitFor("the task to pause", () =>
      agents.channels.store.tasks(channelId).some((item) => item.id === task.id && item.state === "paused"),
    );
  };
  return { channelId, send, start, steer, finish, stop };
}

const heldTurn = async (name: string, skip = "") =>
  (
    await waitFor(`the held turn of ${name}`, () =>
      fakeEvents().find((event) => event.event === "turn-start" && event.hold === name && event.turnId !== skip),
    )
  ).turnId ?? "";

const seesTabs = (text: string) => text.includes(TITLE);
const saysManyPeople = (text: string) => !seesTabs(text) && text.includes("messages from more than one person");
const saysNothing = (text: string) => !text.includes("chromeTabs");

function check(name: string, passed: boolean, detail: unknown): void {
  report.checks.push({ name, passed, detail });
}

try {
  await runCauseEffect(agents.initialize());
  const lead = await createAgent("Lead");
  const helper = await createAgent("Helper");
  const scout = await createAgent("Scout");

  const joined = await openChannel("joined", [lead.id]);
  const joinedTurn = await joined.start(ANN, true);
  const own = await listTabs(joinedTurn);
  check("a channel message from Chrome gives the agent the person's tabs", seesTabs(own), own);
  await joined.steer(BOB, "also read the footer", false, joinedTurn);
  const other = await listTabs(joinedTurn);
  check("another member's correction ends the tabs for that turn, with the reason", saysManyPeople(other), other);
  await joined.steer(ANN, "also read the title", true, joinedTurn);
  const again = await listTabs(joinedTurn);
  check("a later correction from Chrome does not give the tabs back", saysManyPeople(again), again);
  await joined.finish(joinedTurn);

  const desktop = await openChannel("desktop", [lead.id]);
  const desktopTurn = await desktop.start(ANN, false);
  const plain = await listTabs(desktopTurn);
  check("a channel message from the app gives no tabs", saysNothing(plain), plain);
  await desktop.steer(ANN, "also read the title", true, desktopTurn);
  const corrected = await listTabs(desktopTurn);
  check("the same person's correction from Chrome gives the tabs", seesTabs(corrected), corrected);
  await desktop.finish(desktopTurn);

  const mixed = await openChannel("mixed", [lead.id]);
  const mixedTurn = await mixed.start(ANN, false);
  await listTabs(mixedTurn);
  await mixed.steer(BOB, "also read the footer", false, mixedTurn);
  await listTabs(mixedTurn);
  await mixed.steer(ANN, "also read the title", true, mixedTurn);
  const late = await listTabs(mixedTurn);
  check("a turn that another member corrected gets no tabs from a later Chrome message", saysManyPeople(late), late);
  await mixed.finish(mixedTurn);

  for (const [name, starter, passes, title] of [
    ["resume-other", BOB, saysManyPeople, "another member's stopped task that is continued from Chrome gets no tabs"],
    ["resume-own", ANN, seesTabs, "the person's own stopped task that is continued from Chrome gives the tabs"],
  ] as const) {
    const resumed = await openChannel(name, [lead.id]);
    const stoppedTurn = await resumed.start(starter, false);
    await resumed.stop(stoppedTurn);
    await resumed.send(ANN, "continue", true);
    const resumedTurn = await heldTurn(name, stoppedTurn);
    const answer = await listTabs(resumedTurn);
    check(title, passes(answer), answer);
    await resumed.finish(resumedTurn);
  }

  for (const [name, tool] of [
    ["assign", "channel_assign"],
    ["transfer", "channel_transfer"],
  ] as const) {
    const shared = await openChannel(name, [lead.id, helper.id]);
    const leadTurn = await shared.start(ANN, true);
    const [task] = agents.channels.store.tasks(shared.channelId);
    assert.ok(task);
    const answer = await command(leadTurn, {
      namespace: "openbot",
      tool,
      arguments: {
        recipientAgentId: helper.id,
        task: `HOLD-${name} read the page`,
        expectedResult: "The page text.",
        sourceMessageIds: [task.requestMessageId],
      },
    });
    appendFileSync(commandFile, `${JSON.stringify({ turnId: leadTurn, finish: true })}\n`);
    const helperTurn = await heldTurn(name, leadTurn).catch((error: unknown) => {
      throw new Error(`${String(error)} ${tool}: ${answer}`);
    });
    const handed = await listTabs(helperTurn);
    check(`work given to another agent with ${tool} gets no tabs`, saysNothing(handed), handed);
    appendFileSync(commandFile, `${JSON.stringify({ turnId: helperTurn, finish: true })}\n`);
  }

  const finishTurn = async (turnId: string, answer?: string) => {
    appendFileSync(commandFile, `${JSON.stringify({ turnId, finish: true, answer })}\n`);
    await waitFor("the direct turn to end", () =>
      [lead.id, helper.id, scout.id].every((id) => mailbox.findDeliveriesByTurn(id, turnId).length === 0),
    );
  };
  const startChat = async (name: string, person: Person | undefined, fromChrome = false) => {
    await runCauseEffect(
      agents.sendMessage({ agentId: lead.id, text: `HOLD-${name} read the page` }, person, undefined, fromChrome),
    );
    return heldTurn(name);
  };
  const hasChromeNote = (turnId: string, event: "turn-start" | "steer" = "turn-start") =>
    fakeEvents()
      .findLast((entry) => entry.event === event && entry.turnId === turnId)
      ?.text?.includes("only when this message asks for their own Chrome") === true;
  const reachesNoChrome = async (
    turnId: string,
    event: "turn-start" | "steer" = "turn-start",
    reason = "No Chrome tabs are shared in this turn",
  ) => {
    const before = chromeCommands.length;
    const answers = [
      await listTabs(turnId),
      await openInChrome(turnId),
      await browserTool(turnId, "snapshot", { tabId: agentTabId }),
    ];
    const [listed = "", opened = "", read = ""] = answers;
    return {
      passed:
        !hasChromeNote(turnId, event) &&
        saysNothing(listed) &&
        opened.includes(reason) &&
        read.includes(reason) &&
        chromeCommands.length === before,
      answers,
    };
  };

  const joinTurn = async (agentId: string, deliveryId: string, expectedTurnId: string) => {
    const deadline = Date.now() + 20_000;
    while ((await runCauseEffect(agents.readConversation(agentId))).activeTurnId !== expectedTurnId) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for the app to run ${expectedTurnId}.`);
      await new Promise((done) => setTimeout(done, 25));
    }
    await runCauseEffect(agents.steerQueuedMessage({ agentId, deliveryId, expectedTurnId }));
  };
  const panelTurn = await startChat("direct-panel", ANN, true);
  const personTabId = chromeTabId(await listTabs(panelTurn));
  assert.ok(personTabId.endsWith(":7"), "The side panel turn did not list the person's tab.");
  assert.ok(!hasChromeNote(panelTurn), "The side panel turn got the note for the app.");
  await finishTurn(panelTurn);

  const appTurn = await startChat("direct-app", ANN);
  check(
    "each message from the app tells the agent before its first tool call when to use the person's Chrome",
    hasChromeNote(appTurn),
    fakeEvents().find((event) => event.event === "turn-start" && event.turnId === appTurn)?.text,
  );
  const connected = await listTabs(appTurn);
  check(
    "a message from the app tells the agent that the person's Chrome is connected, with no title or address of their tabs",
    connected.includes('\\"chromeTabs\\":[]') &&
      connected.includes("only when the person asks") &&
      !seesTabs(connected) &&
      !connected.includes(ANN_TAB.url),
    connected,
  );
  const refusedBefore = chromeCommands.length;
  const refused = [
    await browserTool(appTurn, "snapshot", { tabId: personTabId }),
    await browserTool(appTurn, "close_tab", { tabId: personTabId }),
    await browserTool(appTurn, "run_script", { tabId: personTabId, script: "await page.snapshot();" }),
  ];
  check(
    "a message from the app cannot use a tab that the person opened, and the agent learns to name the side panel",
    refused.every((text) => text.includes("OpenBot side panel") && !seesTabs(text)) &&
      chromeCommands.length === refusedBefore,
    refused,
  );
  const opened = await openInChrome(appTurn);
  const agentTabId = chromeTabId(opened);
  annShares([AGENT_TAB, ANN_TAB]);
  const withOwn = await listTabs(appTurn);
  const ownRead = await browserTool(appTurn, "snapshot", { tabId: agentTabId });
  check(
    "a message from the app opens a tab in the person's Chrome, and the agent lists and reads only that tab",
    agentTabId.endsWith(":8") &&
      withOwn.includes(agentTabId) &&
      withOwn.includes(AGENT_TAB.title) &&
      !seesTabs(withOwn) &&
      ownRead.includes("Ran snapshot."),
    [opened, withOwn, ownRead],
  );
  await finishTurn(appTurn);

  const bobTurn = await startChat("direct-bob", BOB);
  const bob = await reachesNoChrome(bobTurn);
  check("another member's app message does not reach the person's Chrome", bob.passed, bob.answers);
  await finishTurn(bobTurn);

  const scriptTurn = await startChat("direct-script", undefined);
  const unsigned = await reachesNoChrome(scriptTurn);
  check("a message with no member reaches no Chrome", unsigned.passed, unsigned.answers);
  await finishTurn(scriptTurn);

  const routine = agents.createRoutine({
    agentId: lead.id,
    name: "Read",
    instruction: "HOLD-direct-routine read the page",
    active: true,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
  });
  await runCauseEffect(agents.testRoutine({ agentId: lead.id, routineId: routine.id }));
  const routineTurn = await heldTurn("direct-routine");
  const scheduled = await reachesNoChrome(routineTurn);
  check("a routine run reaches no Chrome", scheduled.passed, scheduled.answers);
  await finishTurn(routineTurn);

  const askingTurn = await startChat("direct-asking", ANN);
  await command(askingTurn, {
    namespace: "openbot",
    tool: "send_message",
    arguments: { recipientAgentIds: [helper.id], text: "HOLD-direct-asked read the page", expectsReply: false },
  });
  const usesOwnTab = async (turnId: string) => {
    const answers = [await browserTool(turnId, "snapshot", { tabId: agentTabId }), await listTabs(turnId)];
    return {
      passed: answers[0]?.includes("Ran snapshot.") === true && answers[1]?.includes(agentTabId) === true,
      answers,
    };
  };
  const askedTurn = await heldTurn("direct-asked");
  const asked = await reachesNoChrome(askedTurn);
  check("a message from another agent reaches no Chrome", asked.passed, asked.answers);

  const [ownRequest] = (
    await runCauseEffect(agents.sendMessage({ agentId: helper.id, text: "Use my own Chrome for that." }, ANN))
  ).deliveries;
  assert.ok(ownRequest, "Ann's message to the helper has no delivery.");
  await joinTurn(helper.id, ownRequest.id, askedTurn);
  const helperNote = hasChromeNote(askedTurn, "steer");
  const helperOpened = await openInChrome(askedTurn);
  const helperPersonTab = await browserTool(askedTurn, "snapshot", { tabId: personTabId });
  check(
    "a person's own request that joins a turn for another agent's message reaches their Chrome",
    helperNote && chromeTabId(helperOpened).endsWith(":8") && helperPersonTab.includes("OpenBot side panel"),
    [helperNote, helperOpened, helperPersonTab],
  );

  await command(askedTurn, {
    namespace: "openbot",
    tool: "send_message",
    arguments: { recipientAgentIds: [lead.id], text: "The report is ready.", expectsReply: false },
  });
  const teammate = await waitFor("the helper's message", () =>
    agents.listQueue(lead.id).deliveries.find((item) => item.sender.kind === "agent" && item.status === "queued"),
  );
  const beforeTeammate = await usesOwnTab(askingTurn);
  await joinTurn(lead.id, teammate.id, askingTurn);
  const afterTeammate = await usesOwnTab(askingTurn);
  check(
    "another agent's message that joins a person's turn does not end the work in Chrome, and does not carry the rule",
    beforeTeammate.passed && afterTeammate.passed && !hasChromeNote(askingTurn, "steer"),
    [beforeTeammate.answers, afterTeammate.answers],
  );
  await finishTurn(askedTurn);
  const steerChat = async (person: Person) => {
    const queued = await runCauseEffect(
      agents.sendMessage({ agentId: lead.id, text: "Also read the footer." }, person),
    );
    const [delivery] = queued.deliveries;
    assert.ok(delivery, `The message of ${person.name} has no delivery.`);
    await joinTurn(lead.id, delivery.id, askingTurn);
  };
  await steerChat(ANN);
  check(
    "a message that the same person adds to the running turn carries the rule too",
    hasChromeNote(askingTurn, "steer"),
    fakeEvents().filter((event) => event.event === "steer"),
  );
  await steerChat(BOB);
  const shared = await reachesNoChrome(askingTurn, "steer", "messages from more than one person");
  check("an app turn that answers two people reaches no Chrome", shared.passed, shared.answers);
  await finishTurn(askingTurn);

  const laterTurn = await startChat("direct-later", ANN);
  const laterRead = await browserTool(laterTurn, "snapshot", { tabId: agentTabId });
  const closed = await browserTool(laterTurn, "close_tab", { tabId: agentTabId });
  const afterClose = await browserTool(laterTurn, "snapshot", { tabId: agentTabId });
  check(
    "a later app message continues in the tab that the agent opened, until the agent closes it",
    laterRead.includes("Ran snapshot.") &&
      closed.includes("Ran close_tab.") &&
      afterClose.includes("only the Chrome tabs that you opened"),
    [laterRead, closed, afterClose],
  );
  const reopenedTabId = chromeTabId(await openInChrome(laterTurn));
  clientBrowser.setPresence(ANN.id, "session-ann", { sharing: false, tabs: [] });
  const stoppedList = await listTabs(laterTurn);
  const stoppedOpen = await openInChrome(laterTurn);
  const stoppedRead = await browserTool(laterTurn, "snapshot", { tabId: reopenedTabId });
  check(
    "when the person stops sharing, the app turn loses Chrome, and only work in an open tab names the switch",
    saysNothing(stoppedList) &&
      stoppedOpen.includes("No Chrome tabs are shared in this turn") &&
      stoppedRead.includes("Share browser tabs") &&
      !stoppedRead.includes("sent this message from their own Chrome"),
    [stoppedList, stoppedOpen, stoppedRead],
  );
  await finishTurn(laterTurn);

  annShares([ANN_TAB]);
  const threadTurnStart = await startChat("direct-thread", ANN);
  await command(threadTurnStart, {
    namespace: "openbot",
    tool: "start_task",
    arguments: { title: "Check HOLD-direct-report", brief: "HOLD-direct-brief read the page" },
  });
  await finishTurn(threadTurnStart);
  await finishTurn(await heldTurn("direct-brief"));
  const reportTurn = await heldTurn("direct-report");
  const [reportJoin] = (
    await runCauseEffect(agents.sendMessage({ agentId: lead.id, text: "Use my own Chrome for that." }, ANN))
  ).deliveries;
  assert.ok(reportJoin, "Ann's message to the report turn has no delivery.");
  await joinTurn(lead.id, reportJoin.id, reportTurn);
  const reportOpened = await openInChrome(reportTurn);
  check(
    "a person's request that joins a report of the agent's own thread reaches their Chrome",
    hasChromeNote(reportTurn, "steer") && chromeTabId(reportOpened).endsWith(":8"),
    reportOpened,
  );
  await finishTurn(reportTurn);

  const delegatingTurn = await startChat("direct-delegating", ANN);
  await command(delegatingTurn, {
    namespace: "openbot",
    tool: "send_message",
    arguments: { recipientAgentIds: [helper.id], text: "HOLD-direct-delegated read the page", expectsReply: true },
  });
  await finishTurn(delegatingTurn);
  await finishTurn(await heldTurn("direct-delegated"), "HOLD-direct-answered");
  const answeredTurn = await heldTurn("direct-answered");
  const [answeredJoin] = (
    await runCauseEffect(agents.sendMessage({ agentId: lead.id, text: "Use my own Chrome for that." }, ANN))
  ).deliveries;
  assert.ok(answeredJoin, "Ann's message to the answered turn has no delivery.");
  await joinTurn(lead.id, answeredJoin.id, answeredTurn);
  const answeredOpened = await openInChrome(answeredTurn);
  check(
    "a person's request that joins another agent's result for their own request reaches their Chrome",
    hasChromeNote(answeredTurn, "steer") && chromeTabId(answeredOpened).endsWith(":8"),
    answeredOpened,
  );
  await finishTurn(answeredTurn);

  const asksForOthers = async (label: string, name: string, sourceTurn: string) => {
    await command(sourceTurn, {
      namespace: "openbot",
      tool: "send_message",
      arguments: { recipientAgentIds: [scout.id], text: `HOLD-${name} read the page`, expectsReply: true },
    });
    const turnId = await heldTurn(name);
    const [request] = (
      await runCauseEffect(agents.sendMessage({ agentId: scout.id, text: "Use my own Chrome for that." }, ANN))
    ).deliveries;
    assert.ok(request, "Ann's message to the scout has no delivery.");
    await joinTurn(scout.id, request.id, turnId);
    const refused = await reachesNoChrome(
      turnId,
      "steer",
      "its answer can go to a routine, another person or a chat app",
    );
    check(`a person's request that joins work for ${label} reaches no Chrome`, refused.passed, refused.answers);
    await finishTurn(sourceTurn);
    await finishTurn(turnId);
  };
  const askingRoutine = agents.createRoutine({
    agentId: helper.id,
    name: "Ask",
    instruction: "HOLD-direct-routine-asks read the page",
    active: true,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
  });
  await runCauseEffect(agents.testRoutine({ agentId: helper.id, routineId: askingRoutine.id }));
  await asksForOthers("a routine", "direct-routine-asked", await heldTurn("direct-routine-asks"));
  await runCauseEffect(agents.sendMessage({ agentId: helper.id, text: "HOLD-direct-bob-asks read the page" }, BOB));
  await asksForOthers("another person", "direct-bob-asked", await heldTurn("direct-bob-asks"));
  await runCauseEffect(agents.sendMessage({ agentId: helper.id, text: "HOLD-direct-bob-threads read the page" }, BOB));
  const threadingTurn = await heldTurn("direct-bob-threads");
  await command(threadingTurn, {
    namespace: "openbot",
    tool: "start_task",
    arguments: { title: "Read for Bob", brief: "HOLD-direct-bob-brief read the page" },
  });
  await finishTurn(threadingTurn);
  await asksForOthers("a thread of another person", "direct-thread-asked", await heldTurn("direct-bob-brief"));
  const sharedRequest = await startChat("direct-shared", ANN);
  await command(sharedRequest, {
    namespace: "openbot",
    tool: "send_message",
    arguments: { recipientAgentIds: [helper.id], text: "HOLD-direct-shared-asked read the page", expectsReply: true },
  });
  const sharedTurn = await heldTurn("direct-shared-asked");
  const [bobJoin] = (await runCauseEffect(agents.sendMessage({ agentId: helper.id, text: "Send it to me too." }, BOB)))
    .deliveries;
  assert.ok(bobJoin, "Bob's message to the helper has no delivery.");
  await joinTurn(helper.id, bobJoin.id, sharedTurn);
  await command(sharedTurn, {
    namespace: "openbot",
    tool: "start_task",
    arguments: { title: "Read for both", brief: "HOLD-direct-shared-brief read the page" },
  });
  const sharedThread = await heldTurn("direct-shared-brief");
  await finishTurn(sharedTurn);
  await finishTurn(sharedRequest);
  await asksForOthers("a thread that two people caused", "direct-shared-thread-asked", sharedThread);

  const connection = agents.messaging.store.ensureConnection("whatsapp", "48100000000", "Phone");
  agents.messaging.store.updateConnection(connection.connectionId, { enabled: true });
  await runCauseEffect(
    agents.messaging.receive({
      connectionId: connection.connectionId,
      agentId: lead.id,
      platformChannelId: "48200000000",
      threadKey: "48200000000",
      isDirect: true,
      title: "Ann",
      text: "HOLD-direct-messaging read the page",
      sourcePaths: [],
      idempotencyKey: "whatsapp-1",
      origin: { authorId: "48200000000", authorName: "Ann", platformMessageId: "whatsapp-1" },
    }),
  );
  const messagingTurn = await heldTurn("direct-messaging");
  const external = await reachesNoChrome(messagingTurn);
  check("a chat-app message reaches no Chrome", external.passed, external.answers);
  await command(messagingTurn, {
    namespace: "openbot",
    tool: "send_message",
    arguments: { recipientAgentIds: [helper.id], text: "HOLD-direct-outside read the page", expectsReply: true },
  });
  const outsideTurn = await heldTurn("direct-outside");
  await command(outsideTurn, {
    namespace: "openbot",
    tool: "send_message",
    arguments: { recipientAgentIds: [scout.id], text: "HOLD-direct-chain read the page", expectsReply: true },
  });
  const chainTurn = await heldTurn("direct-chain");
  for (const [agent, turnId, steps] of [
    [helper, outsideTurn, "one step"],
    [scout, chainTurn, "two steps"],
  ] as const) {
    const [request] = (
      await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: "Use my own Chrome for that." }, ANN))
    ).deliveries;
    assert.ok(request, "Ann's message has no delivery.");
    await joinTurn(agent.id, request.id, turnId);
    const outside = await reachesNoChrome(
      turnId,
      "steer",
      "its answer can go to a routine, another person or a chat app",
    );
    check(
      `a person's request that joins work for a chat-app request, ${steps} away, reaches no Chrome`,
      outside.passed && mailbox.findDeliveriesByTurn(agent.id, turnId).length === 2,
      outside.answers,
    );
  }
  await finishTurn(outsideTurn);
  await finishTurn(chainTurn, "HOLD-direct-result");
  const resultTurn = await heldTurn("direct-result");
  const [resultJoin] = (
    await runCauseEffect(agents.sendMessage({ agentId: helper.id, text: "Use my own Chrome for that." }, ANN))
  ).deliveries;
  assert.ok(resultJoin, "Ann's message to the result turn has no delivery.");
  await joinTurn(helper.id, resultJoin.id, resultTurn);
  const result = await reachesNoChrome(
    resultTurn,
    "steer",
    "its answer can go to a routine, another person or a chat app",
  );
  check(
    "a person's request that joins the result of a chat-app chain reaches no Chrome",
    result.passed,
    result.answers,
  );
  await finishTurn(resultTurn);
  await finishTurn(messagingTurn);

  report.passed = report.checks.every((entry) => entry.passed);
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  clientBrowser.sessionEnded("session-ann");
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  for (const entry of report.checks)
    process.stdout.write(
      `${entry.passed ? "PASS" : "FAIL"} ${entry.name}${entry.passed ? "" : `: ${String(entry.detail)}`}\n`,
    );
  if (report.error) process.stdout.write(`${report.error}\n`);
  process.exit(report.passed ? 0 : 1);
}
