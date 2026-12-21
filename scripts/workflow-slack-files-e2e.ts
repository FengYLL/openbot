import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { WorkflowGraph, WorkflowNode } from "@openbot/contracts/ipc";
import { SLACK_BOT_SCOPES } from "@openbot/contracts/slack-app";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { AgentService } from "../src/backend/agent-service";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MailboxStore } from "../src/backend/mailbox-store";
import { type MessagingCredentials, MessagingService } from "../src/backend/messaging/messaging-service";
import type { MessagingDriver, MessagingIngress, TransportSink } from "../src/backend/messaging/messaging-types";
import { slackDriver } from "../src/backend/messaging/slack/slack-driver";
import { slackInboundMessage } from "../src/backend/messaging/slack/slack-events";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { SidebarLayoutStore } from "../src/backend/sidebar-layout-store";
import { EXTERNAL_EVENT_END, EXTERNAL_EVENT_START } from "../src/backend/webhook-trigger";
import { WorkflowGitHubStore } from "../src/backend/workflows/workflow-github-store";
import { WorkflowRunStore } from "../src/backend/workflows/workflow-run-store";
import { WorkflowStore } from "../src/backend/workflows/workflow-store";
import { workflowScheduleDueAt } from "../src/backend/workflows/workflow-triggers";
import { createWorkflows } from "../src/backend/workflows/workflows";

const OUT = resolve(import.meta.dirname, "../.openbot-build/workflow-slack-files-e2e");
const REPORT = join(OUT, "report.json");
const root = await mkdtemp(join(tmpdir(), "openbot-slack-files-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const downloadsRoot = join(userData, "messaging-downloads");
const WORKSPACE = "T0FILES01";
const BOT = "U0BOT0001";
const BOT_ID = "B0BOT0001";
const CHANNEL = "G0PRIVATE1";
const AUTHOR = "U0MEMBER1";
const TOKEN = "fake-bot-token-for-files-e2e";
const CLIP = "F0VOICECLIP";
const GONE = "F0GONEFILE";
const CHAT_CLIP = "F0CHATCLIP";
const VOICE = "voice clip bytes";

interface Step {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}

const report: { steps: Step[]; slackCalls: string[]; passed: boolean; unverified: string[] } = {
  steps: [],
  slackCalls: [],
  passed: false,
  unverified: [
    "The real Slack Web API and Signal relay: a local fake Slack server answers files.info and the file download, and a fake transport delivers the events.",
    "The real Slack event shape of a voice clip: the check sends the documented check_file_info stub with no download link.",
    "A real agent turn: the workflow handoff is recorded, no provider runs.",
  ],
};

async function step(name: string, run: () => Promise<unknown>): Promise<void> {
  const entry: Step = { name, passed: false };
  report.steps.push(entry);
  try {
    entry.detail = await run();
    entry.passed = true;
  } catch (error) {
    entry.error = error instanceof Error ? error.message : String(error);
    throw error;
  }
}

async function waitFor<T>(what: string, read: () => T | null | undefined, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== null && value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

let authGate: { promise: Promise<void>; release: () => void } | null = null;
function holdSlackSignIn() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  authGate = { promise, release };
  return authGate;
}

const slack = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (request) => {
    const url = new URL(request.url);
    const authorized = request.headers.get("authorization") === `Bearer ${TOKEN}`;
    if (url.pathname.startsWith("/files/")) {
      report.slackCalls.push(`download ${url.pathname}`);
      return authorized ? new Response(VOICE) : new Response("", { status: 403 });
    }
    const method = url.pathname.replace("/api/", "");
    const form = new URLSearchParams(await request.text());
    report.slackCalls.push(form.get("file") ? `${method} ${form.get("file")}` : method);
    const json = (body: unknown, headers: Record<string, string> = {}) =>
      Response.json(body, { headers: { ...headers } });
    if (method === "auth.test" && authGate) await authGate.promise;
    if (method === "auth.test")
      return json(
        { ok: true, team_id: WORKSPACE, team: "Acme", user_id: BOT, bot_id: BOT_ID },
        { "x-oauth-scopes": SLACK_BOT_SCOPES.join(",") },
      );
    if (method === "bots.info") return json({ ok: true, bot: { app_id: "A0FILES01" } });
    if (method === "files.info") {
      const id = form.get("file") ?? "";
      if (id === GONE) return json({ ok: false, error: "file_not_found" });
      return json({
        ok: true,
        file: {
          id,
          name: "audio_message.m4a",
          mimetype: "audio/mp4",
          subtype: "slack_audio",
          size: VOICE.length,
          url_private: `${url.origin}/files/${id}/audio_message.m4a`,
          url_private_download: `${url.origin}/files/${id}/download/audio_message.m4a`,
        },
      });
    }
    if (method === "users.info") return json({ ok: true, user: { id: AUTHOR, name: "mia", real_name: "Mia" } });
    if (method === "conversations.info") return json({ ok: true, channel: { id: CHANNEL, name: "voice-notes" } });
    if (method === "chat.postMessage") return json({ ok: true, ts: `${Date.now() / 1000}` });
    return json({ ok: true });
  },
});
const origin = `http://127.0.0.1:${slack.port}`;

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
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

const ingress: MessagingIngress = {
  acquire: () => () => {},
  state: () => "online",
  onState: () => () => {},
  handle: () => {},
  telegram: { available: () => false, call: unused, download: unused, upload: unused },
  reconnect: () => {},
  discord: unused,
  onDiscordRoutes: () => () => {},
  onLinkedRoutes: () => () => {},
};

let sink: TransportSink | null = null;
const driver: MessagingDriver = {
  platform: "slack",
  requiredCredential: "botToken",
  createAdapter: slackDriver({ origin }).createAdapter,
  createTransport: () => ({
    start: (started) => {
      sink = started;
      started.state("connected");
    },
    reconnect: () => {},
    stop: () => Effect.void,
  }),
};

function memoryCredentials(): MessagingCredentials {
  const values = new Map<string, Record<string, string>>();
  return {
    keys: () => [...values.keys()],
    status: (connectionId) => (values.has(connectionId) ? "saved" : "missing"),
    get: (connectionId) => values.get(connectionId) ?? null,
    set: (connectionId, value) => Effect.sync(() => void values.set(connectionId, value)),
    clear: (connectionId) => Effect.sync(() => void values.delete(connectionId)),
    retain: (connectionIds) =>
      Effect.sync(() => {
        for (const key of values.keys()) if (!connectionIds.has(key)) values.delete(key);
      }),
  };
}

let nextTs = 1_766_000_000;
function voiceMention(text: string, fileId: string): string {
  nextTs += 1;
  const message = slackInboundMessage(
    {
      type: "event_callback",
      team_id: WORKSPACE,
      event: {
        type: "app_mention",
        subtype: "file_share",
        channel: CHANNEL,
        channel_type: "group",
        user: AUTHOR,
        ts: `${nextTs}.000100`,
        text: `<@${BOT}> ${text}`.trim(),
        files: [
          { id: fileId, mode: "file_access", file_access: "check_file_info", created: 0, timestamp: 0, user: "" },
        ],
      },
    },
    WORKSPACE,
    BOT,
    BOT_ID,
  );
  assert.ok(message, "The Slack event parser dropped a voice clip mention.");
  assert.equal(message.files.length, 1, "The Slack event parser dropped the file with no download link.");
  assert.ok(sink, "The Slack transport did not start.");
  sink.message(message);
  return message.dedupKey;
}

const credentials = memoryCredentials();
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
await runCauseEffect(sidebar.initialize());
await runCauseEffect(store.initialize());
await runCauseEffect(mailbox.initialize());
const agents = new AgentService({ store, mailbox, browser, sidebarLayout: sidebar });
const record = agents.messaging.store.ensureConnection("slack", WORKSPACE, "Acme");
agents.messaging.store.updateConnection(record.connectionId, { enabled: true });
await runCauseEffect(credentials.set(record.connectionId, { botToken: TOKEN }));
const messaging = new MessagingService({
  locale: () => "en",
  threads: agents.messaging,
  agents: {
    listAgents: () => agents.listAgents(),
    respondToApproval: (input) => agents.respondToApproval(input),
    approvalExecutionThreadId: (requestId) => agents.approvalExecutionThreadId(requestId),
    onEvent: () => () => {},
    createAgentProfile: (input) => agents.createAgentProfile(input),
    createMemory: (input) => agents.createMemory(input),
    ensureDeletable: (agentId) => agents.ensureAgentDeletable(agentId),
    deleteAgent: (agentId) => agents.deleteAgent(agentId),
    sidebarChatIds: () => agents.sidebarChatIds(),
  },
  credentials,
  drivers: [driver],
  downloadsRoot,
  ingress,
  sidebar,
});

const handoffs: { text: string; files: { name: string; content: string }[] }[] = [];
const stoppedDeliveries: string[] = [];
let handoffGate: { entered: boolean; release: () => void; done: Promise<void> } | null = null;
function holdNextHandoff() {
  let release = () => {};
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  handoffGate = { entered: false, release, done };
  return handoffGate;
}
const workflows = await Effect.runPromise(
  createWorkflows({
    store: new WorkflowStore({ database, nextDueAt: workflowScheduleDueAt(() => "UTC") }),
    runs: new WorkflowRunStore({ database }),
    github: new WorkflowGitHubStore({ database }),
    githubApp: () => null,
    delivery: () => null,
    turnAnswer: () => null,
    sendHandoff: (input) =>
      Effect.gen(function* () {
        const gate = handoffGate;
        if (gate) {
          handoffGate = null;
          gate.entered = true;
          yield* Effect.promise(() => gate.done);
        }
        handoffs.push({
          text: input.text,
          files: input.sourcePaths.map((path) => ({ name: basename(path), content: readFileSync(path, "utf8") })),
        });
        return `delivery-${handoffs.length}`;
      }),
    slackFiles: (connectionId, files, reservedBytes) => agents.messaging.slackFiles(connectionId, files, reservedBytes),
    stopDelivery: (_agentId, deliveryId) => Effect.sync(() => void stoppedDeliveries.push(deliveryId)),
    generateText: () => Effect.succeed(""),
    notify: () => {},
    connectionOn: () => true,
    post: () => Effect.succeed({ failure: "refused" as const }),
    discordSend: () => Effect.succeed({ failure: "refused" as const }),
    slackSend: () => Effect.succeed({ posted: true as const }),
    changed: () => {},
    rearm: () => {},
    timezone: () => "UTC",
  }),
);
agents.messaging.setSlackMentionHandler((mention) =>
  workflows.receiveSlack(mention).pipe(Effect.orElseSucceed(() => "skipped" as const)),
);

const node = (id: string, kind: WorkflowNode["kind"], fields: WorkflowNode["fields"], x: number): WorkflowNode => ({
  id,
  kind,
  at: { x, y: 0 },
  fields,
});

async function workflowFor(title: string, text: string, agentId: string): Promise<string> {
  const graph: WorkflowGraph = {
    nodes: [
      node("trigger", "trigger", { trigger: "slack", event: "mention", connectionId: record.connectionId, text }, 0),
      node("transcribe", "agent", { agentId, text: "Transcribe the voice clip." }, 300),
    ],
    edges: [{ id: "to-agent", from: "trigger", to: "transcribe", type: "text" }],
    strokes: [],
  };
  const created = await runCauseEffect(workflows.create({ title }));
  const saved = await runCauseEffect(
    workflows.saveGraph({ workflowId: created.summary.id, baseRevision: created.revision, graph }),
  );
  assert.ok(saved.ok, `The workflow ${title} was not saved.`);
  return created.summary.id;
}

const stagingLeft = () => {
  try {
    return readdirSync(downloadsRoot);
  } catch {
    return [];
  }
};

try {
  await runCauseEffect(messaging.start());
  await waitFor("the Slack connection", () => sink);
  const orchestrator = await runCauseEffect(messaging.addOrchestrator("slack", { workspaceId: WORKSPACE }));
  const transcriber = await runCauseEffect(
    agents.createAgentProfile({ name: "Transcriber", description: "", avatarSeed: "transcriber", avatarHue: null }),
  );
  await workflowFor("Transcribe", "transcribe", transcriber.id);
  await workflowFor("Check", "check this", transcriber.id);
  const held = await workflowFor("Hold", "hold this", transcriber.id);

  await step("a voice clip with no download link reaches the workflow agent as a file (#35490)", async () => {
    voiceMention("transcribe", CLIP);
    const handoff = await waitFor("the workflow handoff", () => handoffs[0]);
    assert.deepEqual(handoff.files, [{ name: "audio_message.m4a", content: VOICE }]);
    assert.ok(handoff.text.includes(`"id":"${CLIP}"`), "The event does not name the Slack file.");
    assert.ok(handoff.text.includes('"name":"audio_message.m4a"'), "The event lost the file name.");
    assert.ok(!handoff.text.includes("did not arrive"), "The handoff says that a file is missing.");
    assert.ok(!handoff.text.includes(TOKEN), "The handoff holds the Slack token.");
    assert.ok(!handoff.text.includes(origin), "The handoff holds a private Slack file link.");
    assert.ok(report.slackCalls.includes(`files.info ${CLIP}`), "OpenBot did not ask Slack for the file.");
    await waitFor("the removal of the download folder", () => (stagingLeft().length === 0 ? true : null));
    return { files: handoff.files.map((file) => file.name), staging: stagingLeft() };
  });

  await step("a file that Slack does not give is named in the handoff, and the agent still runs", async () => {
    voiceMention("check this", GONE);
    const handoff = await waitFor("the second workflow handoff", () => handoffs[1]);
    assert.deepEqual(handoff.files, []);
    const note = "Some files of the Slack message did not arrive. Their names are in the data after the input.";
    const data = `${JSON.stringify({ type: "slack.files-not-arrived", files: [`${GONE} (the chat app did not give this file)`] })}`;
    const input = handoff.text.indexOf("\n\n--- input ---\n");
    const noteAt = handoff.text.indexOf(note);
    const dataAt = handoff.text.lastIndexOf(data);
    const eventStart = handoff.text.lastIndexOf(EXTERNAL_EVENT_START, dataAt);
    assert.ok(noteAt >= 0 && (input < 0 || noteAt < input), `The fixed note is not before the input: ${handoff.text}`);
    assert.ok(dataAt > input && eventStart > input, `The missing file name is not in a data block after the input.`);
    assert.ok(
      handoff.text.slice(dataAt).includes(EXTERNAL_EVENT_END),
      "The data block of the missing file is not closed.",
    );
    assert.equal(
      handoff.text.slice(0, input < 0 ? noteAt : input).includes(GONE),
      false,
      "The file name is outside the data.",
    );
    return { note, data, beforeInput: input >= 0 };
  });

  await step("Stop during the Slack handoff also stops the agent's new delivery", async () => {
    const gate = holdNextHandoff();
    voiceMention("hold this", CLIP);
    await waitFor("the held handoff", () => (gate.entered ? true : null));
    const run = (await runCauseEffect(workflows.runs({ workflowId: held, limit: 1 }))).runs[0];
    assert.ok(run, "The held workflow has no run.");
    const stopping = runCauseEffect(workflows.stopRun(run.run.id));
    gate.release();
    await stopping;
    const delivery = `delivery-${handoffs.length}`;
    await waitFor("the stop of the new delivery", () => (stoppedDeliveries.includes(delivery) ? true : null));
    const after = (await runCauseEffect(workflows.runs({ workflowId: held, limit: 1 }))).runs[0];
    const agentStep = after?.steps.find((item) => item.nodeId === "transcribe");
    assert.equal(agentStep?.status, "stopped", "The agent step is not stopped.");
    return { stopped: delivery, step: agentStep?.status };
  });

  await step("a run that resumes while Slack still signs in waits for the connection and gets the file", async () => {
    await runCauseEffect(messaging.stop());
    const gate = holdSlackSignIn();
    const signIns = report.slackCalls.filter((call) => call === "auth.test").length;
    const starting = runCauseEffect(messaging.start());
    await waitFor("the held Slack sign-in", () =>
      report.slackCalls.filter((call) => call === "auth.test").length > signIns ? true : null,
    );
    const fetching = Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fetched = yield* agents.messaging.slackFiles(
            record.connectionId,
            [{ id: CLIP, name: "audio_message.m4a" }],
            0,
          );
          return { ...fetched, contents: fetched.paths.map((path) => readFileSync(path, "utf8")) };
        }),
      ),
    );
    authGate = null;
    gate.release();
    await starting;
    const fetched = await fetching;
    assert.deepEqual(fetched.missing, [], `A file is missing after the sign-in: ${JSON.stringify(fetched.missing)}`);
    assert.deepEqual(fetched.contents, [VOICE]);
    return { files: fetched.paths.map((path) => basename(path)), missing: fetched.missing };
  });

  await step("a deleted or hidden Slack file is still left out", async () => {
    const parsed = (mode: string) =>
      slackInboundMessage(
        {
          type: "event_callback",
          team_id: WORKSPACE,
          event: {
            type: "app_mention",
            subtype: "file_share",
            channel: CHANNEL,
            user: AUTHOR,
            ts: "1766000999.000100",
            text: `<@${BOT}> stop`,
            files: [{ id: "F0DELETED", mode }],
          },
        },
        WORKSPACE,
        BOT,
        BOT_ID,
      )?.files.length;
    const counts = { tombstone: parsed("tombstone"), hidden: parsed("hidden_by_limit"), external: parsed("external") };
    assert.deepEqual(counts, { tombstone: 0, hidden: 0, external: 0 });
    return counts;
  });

  await step("a voice clip with no download link reaches a chat agent as a file", async () => {
    const key = voiceMention("hello there", CHAT_CLIP);
    const queued = await waitFor("the chat delivery", () =>
      mailbox.deliveryForKey(`messaging:${record.connectionId}:${key}`),
    );
    const link = agents.messaging.store.linkByKey(record.connectionId, CHANNEL, key.split(":")[1] ?? "");
    assert.equal(link?.agentId, orchestrator.agentId, "The mention did not go to the Slack Orchestrator.");
    const attachments = queued.managedAttachments.map((file) => file.name);
    assert.deepEqual(attachments, ["audio_message.m4a"]);
    assert.ok(!queued.delivery.text.includes("did not arrive"), "The chat says that the file did not arrive.");
    return { attachments };
  });

  report.passed = true;
} finally {
  await runCauseEffect(messaging.stop()).catch(() => {});
  await Effect.runPromise(workflows.close()).catch(() => {});
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  slack.stop(true);
  await rm(root, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`);
}
process.stdout.write(`Slack workflow files check passed. Report: ${REPORT}\n`);
