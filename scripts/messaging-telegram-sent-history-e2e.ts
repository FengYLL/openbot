import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { messagingStatusChanges } from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import type {
  TelegramCallMethod,
  TelegramCallParams,
  TelegramCallResult,
} from "@openbot/contracts/signal-protocol/telegram-route";
import { sourceTranslateFor } from "@openbot/i18n/source";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { AgentService } from "../src/backend/agent-service";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MailboxStore } from "../src/backend/mailbox-store";
import { type MessagingCredentials, MessagingService } from "../src/backend/messaging/messaging-service";
import { MessagingThreads } from "../src/backend/messaging/messaging-threads";
import {
  MessagingAdapterError,
  type MessagingIngress,
  TelegramCallError,
} from "../src/backend/messaging/messaging-types";
import { SavedMessagingFiles, savedFileName } from "../src/backend/messaging/saved-files";
import { telegramDriver } from "../src/backend/messaging/telegram/telegram-driver";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { SidebarLayoutStore } from "../src/backend/sidebar-layout-store";

const OUT = resolve(import.meta.dirname, "../.openbot-build/messaging-place-history-e2e");
const REPORT = join(OUT, "telegram-sent-history.json");
const root = await mkdtemp(join(tmpdir(), "openbot-telegram-sent-history-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const BOT = "7000000001";
const BOT_USERNAME = "openbot_e2e_bot";
const CHAT = "-1001234567890";
const AGENT = "agent-telegram-sent-history-e2e";
const ROUTINE_TURN = { threadId: "thread-routine-e2e", turnId: "turn-routine-e2e" };

interface Step {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}

const report: { steps: Step[]; passed: boolean; unverified: string[] } = {
  steps: [],
  passed: false,
  unverified: [
    "Telegram itself: a fake relay answers the Bot API calls, so no real chat receives the posts.",
    "An agent turn: the check calls the tools as the tool router does, and no provider runs.",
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

const sent: { method: TelegramCallMethod; text: string }[] = [];
let nextMessageId = 900;
let refuseNextPost = false;
const UPGRADED_CHAT = "-4567890";
const NEW_CHAT_WITH_ID = "-1009876543210";
const OLDER_RELAY_CHAT = "-4567891";
const UPGRADED_FILE_CHAT = "-4567892";
const NO_TOPIC = 77;
const upgraded = new Map<string, string | null>([
  [UPGRADED_CHAT, NEW_CHAT_WITH_ID],
  [OLDER_RELAY_CHAT, null],
  [UPGRADED_FILE_CHAT, null],
]);
const MOVED_CHAT = "-1001000000001";
const KICKED_CHAT = "-1001000000002";
const forbidden = new Map([
  [MOVED_CHAT, "forbidden"],
  [KICKED_CHAT, "Forbidden: bot was kicked from the supergroup chat"],
]);
const unlinked: string[] = [];
const FILES_CHAT = "-1003000000003";
const FILES_ROOT = join(userData, "telegram", "files");
const telegramFiles = new SavedMessagingFiles(FILES_ROOT);
const downloads: string[] = [];
let downloadFailure: Error | null = null;
const placements: DynamicRecord[] = [];

const refused = (description: string, migratedTo: string | null = null) =>
  Effect.fail(new MessagingAdapterError({ cause: new TelegramCallError(400, description, null, migratedTo) }));

const upgradedChat = (chatId: string) =>
  refused("Bad Request: group chat was upgraded to a supergroup chat", upgraded.get(chatId) ?? null);

const ingress: MessagingIngress = {
  acquire: () => () => {},
  state: () => "online",
  onState: () => () => {},
  handle: () => {},
  reconnect: () => {},
  discord: unused,
  onDiscordRoutes: () => () => {},
  onLinkedRoutes: () => () => {},
  telegram: {
    available: () => true,
    call<M extends TelegramCallMethod>(
      botId: string,
      method: M,
      params: TelegramCallParams[M],
    ): Effect.Effect<TelegramCallResult, MessagingAdapterError> {
      assert.equal(botId, BOT);
      if ("file_id" in params) return Effect.succeed({ fileToken: params.file_id, fileSize: 8 });
      const refusal = "chat_id" in params ? forbidden.get(String(params.chat_id)) : undefined;
      if (refusal) return Effect.fail(new MessagingAdapterError({ cause: new TelegramCallError(403, refusal, null) }));
      if ("file_name" in params) return Effect.succeed({ uploadToken: String(params.chat_id) });
      if (method !== "sendMessage" || !("text" in params)) return Effect.succeed({});
      if ("chat_id" in params && upgraded.has(String(params.chat_id))) return upgradedChat(String(params.chat_id));
      const topic = "message_thread_id" in params ? params.message_thread_id : undefined;
      if (topic === 1 || topic === NO_TOPIC) return refused("Bad Request: message thread not found");
      placements.push({
        topic: topic ?? null,
        reply: "reply_parameters" in params ? (params.reply_parameters?.message_id ?? null) : null,
      });
      if (refuseNextPost) {
        refuseNextPost = false;
        return Effect.fail(
          new MessagingAdapterError({ cause: new TelegramCallError(400, "Bad Request: chat not found", null) }),
        );
      }
      sent.push({ method, text: "text" in params ? (params.text ?? "") : "" });
      nextMessageId += 1;
      return Effect.succeed({ messageId: nextMessageId });
    },
    download: (fileToken, destination) =>
      Effect.suspend(() => {
        downloads.push(fileToken);
        if (downloadFailure) return Effect.fail(new MessagingAdapterError({ cause: downloadFailure }));
        writeFileSync(destination, `content of ${fileToken}`, { mode: 0o600 });
        return Effect.void;
      }),
    upload: (uploadToken) => upgradedChat(uploadToken),
  },
};

const values = new Map<string, Record<string, string>>();
const credentials: MessagingCredentials = {
  keys: () => [...values.keys()],
  status: (connectionId) => (values.has(connectionId) ? "saved" : "missing"),
  get: (connectionId) => values.get(connectionId) ?? null,
  set: (connectionId, value) => Effect.sync(() => void values.set(connectionId, value)),
  clear: (connectionId) => Effect.sync(() => void values.delete(connectionId)),
  retain: () => Effect.void,
};

async function boot<T>(use: (threads: MessagingThreads, messaging: MessagingService) => Promise<T>): Promise<T> {
  const database = new OpenBotDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
  await runCauseEffect(sidebar.initialize());
  await runCauseEffect(store.initialize());
  await runCauseEffect(mailbox.initialize());
  const agents = new AgentService({ store, mailbox, browser, sidebarLayout: sidebar });
  const threads = new MessagingThreads(store.database, mailbox, {
    schedule: () => {},
    queueChanged: () => {},
    busy: () => false,
    laneBusy: () => false,
    interrupt: unused,
    forgetThread: () => Effect.void,
    ownChat: () => false,
    appendSystemMessage: () => {},
    contextSession: () => null,
    progressUpdates: () => null,
  });
  const messaging = new MessagingService({
    threads,
    locale: () => "pt",
    statusPath: join(userData, "messaging-status.json"),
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
    drivers: [telegramDriver({ ingress, history: threads.history, files: telegramFiles })],
    telegramFiles,
    downloadsRoot: join(userData, "messaging-downloads"),
    ingress,
    telegramApp: {
      createLink: unused,
      unlink: (chatId) => Effect.sync(() => void unlinked.push(chatId)),
      openExternal: async () => {},
    },
    sidebar,
  });
  await runCauseEffect(messaging.start());
  try {
    return await use(threads, messaging);
  } finally {
    await runCauseEffect(messaging.stop());
    await runCauseEffect(agents.stop());
    database.close();
  }
}

function record(value: unknown): DynamicRecord {
  assert.ok(isDynamicRecord(value), "The tool result is not an object.");
  return value;
}

async function call(threads: MessagingThreads, tool: string, args: DynamicRecord) {
  const response = await runCauseEffect(
    threads.outboundTool(AGENT, ROUTINE_TURN, tool, args, (paths) =>
      Effect.succeed(paths.map((path) => ({ name: basename(path), path, mimeType: "text/plain" }))),
    ),
  );
  return { success: response.success, result: record(JSON.parse(response.contentItems[0]?.text ?? "{}")) };
}

function messagesOf(result: DynamicRecord): DynamicRecord[] {
  const messages = result.messages;
  assert.ok(Array.isArray(messages), `The history has no message list: ${JSON.stringify(result)}`);
  return messages.map(record);
}

async function linkGroup(threads: MessagingThreads, chatId: string): Promise<string> {
  const { connectionId } = threads.store.ensureConnection("telegram", chatId, "Upgraded group");
  threads.store.updateConnection(connectionId, { enabled: true });
  await runCauseEffect(
    credentials.set(connectionId, { botId: BOT, chatId, botUsername: BOT_USERNAME, chatTitle: "Upgraded group" }),
  );
  return connectionId;
}

async function stopped(messaging: MessagingService, chatId: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  const state = () =>
    messaging.telegramOverview().connections.find((connection) => connection.workspaceId === chatId)?.state;
  while (state() !== "removed") {
    assert.ok(Date.now() < deadline, `The old chat ${chatId} still shows ${state()}.`);
    await new Promise((wake) => setImmediate(wake));
  }
}

const connectionOf = (threads: MessagingThreads) => threads.store.connections()[0]?.connectionId ?? "";

try {
  await boot(async (threads) => {
    const connection = threads.store.ensureConnection("telegram", CHAT, "E2E group");
    threads.store.updateConnection(connection.connectionId, { enabled: true });
    await runCauseEffect(
      credentials.set(connection.connectionId, {
        botId: BOT,
        chatId: CHAT,
        botUsername: BOT_USERNAME,
        chatTitle: "E2E group",
      }),
    );
  });

  const input = { platform: "telegram", workspaceId: CHAT } as const;
  const custom = "Já estou vendo isso, chefe…";
  let reportId = "";
  let replyId = "";
  let chainId = "";
  await boot(async (threads, messaging) => {
    const { defaults, texts } = await runCauseEffect(messaging.statusMessages(input));
    assert.equal(defaults.working, sourceTranslateFor("pt")("status.messaging.working"));
    await runCauseEffect(messaging.statusMessages({ ...input, texts: { failed: "Tente de novo." } }));
    const updated = await runCauseEffect(
      messaging.statusMessages({ ...input, texts: messagingStatusChanges(texts, { ...texts, working: custom }) }),
    );
    assert.equal(updated.texts.failed, "Tente de novo.");
    const other = threads.store.ensureConnection("telegram", "-999", "Another group");
    assert.equal(
      (await runCauseEffect(messaging.statusMessages({ ...input, workspaceId: other.workspaceId }))).texts.working,
      "",
    );
    const connection = connectionOf(threads);
    assert.ok(connection, "The Telegram connection is missing.");

    await step("a routine post reaches the chat and shows in messaging_history", async () => {
      const posted = await call(threads, "messaging_post", {
        connection,
        place: CHAT,
        text: "Daily report: 3 tasks done.",
      });
      assert.ok(posted.success, JSON.stringify(posted.result));
      reportId = String(posted.result.messageId ?? "");
      assert.ok(reportId, "The post has no message id.");
      const read = await call(threads, "messaging_history", { connection, place: CHAT });
      assert.ok(read.success, JSON.stringify(read.result));
      const messages = messagesOf(read.result);
      const own = messages.find((message) => message.id === reportId);
      assert.ok(own, `The sent post is missing from the history: ${JSON.stringify(messages)}`);
      assert.equal(own.text, "Daily report: 3 tasks done.");
      assert.equal(own.author, "OpenBot");
      return { messages };
    });

    await step("a reply post shows after the post it answers", async () => {
      const posted = await call(threads, "messaging_post", {
        connection,
        place: CHAT,
        text: "Follow-up: the last task is done too.",
        replyTo: reportId,
      });
      assert.ok(posted.success, JSON.stringify(posted.result));
      replyId = String(posted.result.messageId ?? "");
      const read = await call(threads, "messaging_history", { connection, place: CHAT });
      const ids = messagesOf(read.result).map((message) => message.id);
      assert.deepEqual(ids, [reportId, replyId]);
      return { ids };
    });

    await step("a reply to a reply stays in the thread of the first post", async () => {
      const posted = await call(threads, "messaging_post", {
        connection,
        place: CHAT,
        text: "Last note for today.",
        replyTo: replyId,
      });
      assert.ok(posted.success, JSON.stringify(posted.result));
      chainId = String(posted.result.messageId ?? "");
      const thread = threads.history.recent(connection, CHAT, reportId, 10).map((message) => message.id);
      assert.deepEqual(thread, [reportId, replyId, chainId], "A reply post left the thread of the first post.");
      return { thread };
    });

    await step("a post that Telegram refuses does not show in messaging_history", async () => {
      refuseNextPost = true;
      const posted = await call(threads, "messaging_post", { connection, place: CHAT, text: "This never arrives." });
      assert.equal(posted.success, false, "A refused post was reported as sent.");
      const read = await call(threads, "messaging_history", { connection, place: CHAT });
      const texts = messagesOf(read.result).map((message) => message.text);
      assert.ok(!texts.includes("This never arrives."), "A refused post is in the history.");
      return { texts };
    });
  });

  await boot(async (threads, messaging) => {
    await step("a custom status belongs to one chat and survives a restart", async () => {
      const { texts } = await runCauseEffect(messaging.statusMessages(input));
      assert.equal(texts.working, custom);
      const reset = await runCauseEffect(messaging.statusMessages({ ...input, texts: { ...texts, working: "  " } }));
      assert.equal(reset.texts.working, "");
      return { custom, default: reset.defaults.working };
    });
    await step("the sent posts are still in messaging_history after a restart", async () => {
      const read = await call(threads, "messaging_history", { connection: connectionOf(threads), place: CHAT });
      assert.ok(read.success, JSON.stringify(read.result));
      const messages = messagesOf(read.result);
      assert.deepEqual(
        messages.map((message) => message.id),
        [reportId, replyId, chainId],
      );
      return { messages, sent: sent.length };
    });
  });

  await boot(async (threads) => {
    const connection = connectionOf(threads);

    await step("a post to topic 1 goes to General, and a missing topic still fails with its reason", async () => {
      placements.length = 0;
      for (const replyTo of ["t1", "t5", "t1:321", "321"]) {
        const posted = await call(threads, "messaging_post", { connection, place: CHAT, text: "Topic post", replyTo });
        assert.ok(posted.success, `${replyTo}: ${JSON.stringify(posted.result)}`);
      }
      assert.deepEqual(placements, [
        { topic: null, reply: null },
        { topic: 5, reply: null },
        { topic: null, reply: 321 },
        { topic: null, reply: 321 },
      ]);
      assert.ok(
        threads.history.recent(connection, CHAT, "t0", 10).length > 0,
        "The post is not in the General thread.",
      );
      const missing = await call(threads, "messaging_post", {
        connection,
        place: CHAT,
        text: "Never arrives",
        replyTo: `t${NO_TOPIC}`,
      });
      assert.equal(missing.success, false);
      assert.match(String(missing.result.error), /no forum topic with the id in replyTo/u);
      assert.ok(!String(missing.result.error).includes("Bad Request"), "The Telegram text reached the agent.");
      return { placements, missing: missing.result };
    });
  });

  const upgradedLinks = new Map<string, string>();
  await boot(async (threads) => {
    for (const chatId of [...upgraded.keys(), NEW_CHAT_WITH_ID, ...forbidden.keys()])
      upgradedLinks.set(chatId, await linkGroup(threads, chatId));
  });

  await boot(async (threads, messaging) => {
    const link = (chatId: string) => upgradedLinks.get(chatId) ?? "";
    const file = join(root, "report.txt");
    writeFileSync(file, "report");
    const cases: { name: string; chatId: string; post: DynamicRecord; later: RegExp }[] = [
      {
        name: "with the new chat id",
        chatId: UPGRADED_CHAT,
        post: { text: "Report" },
        later: new RegExp(`linked again as connection ${link(NEW_CHAT_WITH_ID)}`, "u"),
      },
      {
        name: "from a relay that does not send the new chat id",
        chatId: OLDER_RELAY_CHAT,
        post: { text: "Report" },
        later: /or the group became a supergroup and got a new id/u,
      },
      {
        name: "for a file",
        chatId: UPGRADED_FILE_CHAT,
        post: { files: [file] },
        later: /or the group became a supergroup and got a new id/u,
      },
    ];
    for (const { name, chatId, post, later } of cases)
      await step(`a refusal ${name} stops the link to the old group`, async () => {
        const args = { connection: link(chatId), place: chatId, ...post };
        const first = await call(threads, "messaging_post", args);
        assert.equal(first.success, false, JSON.stringify(first.result));
        assert.match(String(first.result.error), /the group became a supergroup and got a new id/u);
        assert.ok(!String(first.result.error).includes("Bad Request"), "The Telegram text reached the agent.");
        await stopped(messaging, chatId);
        const second = await call(threads, "messaging_post", args);
        assert.match(String(second.result.error), later);
        assert.equal(unlinked.filter((id) => id === chatId).length, 1);
        assert.equal(credentials.status(link(chatId)), "saved");
        return { first: first.result, second: second.result };
      });

    await step("a refusal from Signal names the lost link, and Telegram's own 403 does not", async () => {
      const refusedPost = async (chatId: string, post: DynamicRecord) => {
        const posted = await call(threads, "messaging_post", { connection: link(chatId), place: chatId, ...post });
        assert.equal(posted.success, false, JSON.stringify(posted.result));
        return String(posted.result.error);
      };
      const moved = await refusedPost(MOVED_CHAT, { text: "Report" });
      const movedFile = await refusedPost(MOVED_CHAT, { files: [file] });
      const kicked = await refusedPost(KICKED_CHAT, { text: "Report" });
      for (const error of [moved, movedFile])
        assert.match(error, /not linked to this OpenBot server now.*select Reconnect/u);
      assert.match(kicked, /telegram_403/u);
      assert.ok(!kicked.includes("not linked"), kicked);
      return { moved, movedFile, kicked };
    });

    await step("the link to the new group and an unrelated refusal keep their state", async () => {
      const posted = await call(threads, "messaging_post", {
        connection: link(NEW_CHAT_WITH_ID),
        place: NEW_CHAT_WITH_ID,
        text: "Report",
      });
      assert.ok(posted.success, JSON.stringify(posted.result));
      refuseNextPost = true;
      const other = await call(threads, "messaging_post", {
        connection: connectionOf(threads),
        place: CHAT,
        text: "Report",
      });
      assert.match(String(other.result.error), /telegram_400/u);
      const states = messaging
        .telegramOverview()
        .connections.filter((connection) => [CHAT, NEW_CHAT_WITH_ID].includes(connection.workspaceId))
        .map((connection) => connection.state);
      assert.deepEqual(states, ["connected", "connected"]);
      return { states };
    });
  });

  const update = (messageId: number, content: DynamicRecord) => ({
    platform: "telegram" as const,
    botId: BOT,
    linked: false,
    body: new TextEncoder().encode(
      JSON.stringify({
        update_id: messageId,
        message: {
          message_id: messageId,
          date: Math.floor(Date.now() / 1_000),
          from: { id: 5, is_bot: false, first_name: "Ana" },
          chat: { id: Number(FILES_CHAT), type: "supergroup", title: "Receipts" },
          forward_origin: { type: "user" },
          ...content,
        },
      }),
    ),
  });
  const filesOf = (result: DynamicRecord, messageId: string): DynamicRecord[] => {
    const files = messagesOf(result).find((message) => message.id === messageId)?.files;
    assert.ok(Array.isArray(files), `Message ${messageId} has no files: ${JSON.stringify(result)}`);
    return files.map(record);
  };
  let filesConnection = "";
  let voicePath = "";
  const place = () => ({ connection: filesConnection, place: FILES_CHAT });

  await boot(async (threads) => {
    filesConnection = await linkGroup(threads, FILES_CHAT);
  });

  await boot(async (threads, messaging) => {
    const read = (args: DynamicRecord) => call(threads, "messaging_history", { ...place(), ...args });

    await step("files forwarded with no mention are named, and the history says how to get them", async () => {
      await runCauseEffect(
        messaging.deliver(
          FILES_CHAT,
          update(11, { voice: { file_id: "VOICE-ID", mime_type: "audio/ogg", file_size: 8 } }),
        ),
      );
      await runCauseEffect(
        messaging.deliver(
          FILES_CHAT,
          update(12, { document: { file_id: "PDF-ID", file_name: "請求書".repeat(40).concat(".pdf"), file_size: 8 } }),
        ),
      );
      await runCauseEffect(
        messaging.deliver(FILES_CHAT, update(13, { document: { file_id: "BIG-ID", file_size: 21 * 1024 ** 2 } })),
      );
      await runCauseEffect(messaging.deliver(FILES_CHAT, update(14, { text: "No file here" })));
      const history = await read({});
      assert.ok(history.success, JSON.stringify(history.result));
      const [voice] = filesOf(history.result, "11");
      assert.equal(voice?.name, "voice.ogg");
      assert.match(String(voice?.note), /filesOf "11"/u);
      assert.match(String(filesOf(history.result, "13")[0]?.note), /20 MB/u);
      assert.ok(!JSON.stringify(history.result).includes("VOICE-ID"), "The Telegram file ID reached the agent.");
      assert.deepEqual(downloads, [], "A history read downloaded a file.");
      return history.result;
    });

    await step("a failed download gives its reason and can be tried again", async () => {
      downloadFailure = new TelegramCallError(503, "relay_unavailable", null);
      const offline = await read({ filesOf: "11" });
      downloadFailure = new TelegramCallError(404, "file_unavailable", null);
      const gone = await read({ filesOf: "11" });
      downloadFailure = Object.assign(new Error("ENOSPC"), { code: "ENOSPC", syscall: "write" });
      const full = await read({ filesOf: "11" });
      downloadFailure = new DOMException("The operation timed out.", "TimeoutError");
      const slow = await read({ filesOf: "11" });
      downloadFailure = null;
      assert.match(String(filesOf(full.result, "11")[0]?.note), /free disk space/u);
      assert.match(String(filesOf(slow.result, "11")[0]?.note), /did not finish/u);
      assert.match(String(filesOf(offline.result, "11")[0]?.note), /cannot reach its Telegram service/u);
      assert.match(String(filesOf(gone.result, "11")[0]?.note), /Telegram did not give the file/u);
      assert.deepEqual(readdirSync(telegramFiles.folder(filesConnection)), [], "A failed download left a file.");
      const big = await read({ filesOf: "13" });
      assert.match(String(filesOf(big.result, "13")[0]?.note), /20 MB/u);
      assert.ok(!downloads.includes("BIG-ID"), "A file over the limit was downloaded.");
      return { offline: offline.result, gone: gone.result, big: big.result };
    });

    await step("filesOf downloads the files of one message once", async () => {
      downloads.length = 0;
      const got = await read({ filesOf: "11" });
      assert.ok(got.success, JSON.stringify(got.result));
      assert.equal(messagesOf(got.result).length, 1);
      voicePath = String(filesOf(got.result, "11")[0]?.path);
      assert.ok(voicePath.startsWith(FILES_ROOT) && voicePath.endsWith("voice.ogg"), voicePath);
      assert.equal(readFileSync(voicePath, "utf8"), "content of VOICE-ID");
      if (process.platform !== "win32") assert.equal(statSync(voicePath).mode & 0o777, 0o600);
      await read({ filesOf: "11" });
      assert.deepEqual(downloads, ["VOICE-ID"], "A saved file was downloaded again.");
      const later = filesOf((await read({})).result, "11")[0];
      assert.deepEqual(later, { name: "voice.ogg", path: voicePath });
      const both = await Promise.all([read({ filesOf: "12" }), read({ filesOf: "12" })]);
      const paths = both.map(({ result }) => String(filesOf(result, "12")[0]?.path));
      for (const path of paths) assert.equal(readFileSync(path, "utf8"), "content of PDF-ID");
      assert.equal(readdirSync(telegramFiles.folder(filesConnection)).length, 2);
      return { got: got.result, paths };
    });

    await step("filesOf refuses a wrong message, a mixed read and another chat", async () => {
      const errors: string[] = [];
      assert.equal(messagesOf((await read({ filesOf: "" })).result).length, 4, "An empty filesOf is not a file read.");
      for (const [args, expected] of [
        [{ filesOf: "999" }, /no message with the id in filesOf/u],
        [{ filesOf: "14" }, /has no files/u],
        [{ filesOf: "11", query: "voice" }, /Leave out query and before/u],
        [{ filesOf: "11", place: CHAT }, /no place with that id/u],
      ] as const) {
        const answer = await read(args);
        assert.equal(answer.success, false, JSON.stringify(answer.result));
        assert.match(String(answer.result.error), expected);
        errors.push(String(answer.result.error));
      }
      return { errors };
    });

    await step("a turn that answers a chat gets files of its own chat only", async () => {
      const linked = (connectionId: string, platformChannelId: string) =>
        threads.store.ensureLink({
          connectionId,
          agentId: AGENT,
          platformChannelId,
          threadKey: "11",
          isDirect: false,
          title: "Receipts",
        });
      const own = linked(filesConnection, FILES_CHAT);
      const other = linked(connectionOf(threads), CHAT);
      const ask = async (link: typeof own) => {
        const answer = await runCauseEffect(
          threads.tool(link, "turn-chat", "call-1", "messaging_history", { filesOf: "11" }),
        );
        return { success: answer.success, result: record(JSON.parse(answer.contentItems[0]?.text ?? "{}")) };
      };
      const mine = await ask(own);
      assert.equal(filesOf(mine.result, "11")[0]?.path, voicePath);
      const foreign = await ask(other);
      assert.equal(foreign.success, false, "A chat got a file of another chat.");
      const named = await runCauseEffect(
        threads.outboundTool(
          AGENT,
          { threadId: other.threadId, turnId: "turn-chat" },
          "messaging_history",
          { ...place(), filesOf: "11" },
          () => Effect.succeed([]),
        ),
      );
      assert.equal(named.success, false, "A turn of a chat named another chat.");
      return { mine: mine.result, foreign: foreign.result, named: named.contentItems };
    });
  });

  await boot(async (threads) => {
    await step("a message saved before a restart still gives its file", async () => {
      rmSync(voicePath);
      downloads.length = 0;
      const missing = filesOf((await call(threads, "messaging_history", place())).result, "11")[0];
      assert.equal(missing?.path, undefined, "The history shows the path of a copy that is gone.");
      assert.match(String(missing?.note), /filesOf "11"/u);
      const got = await call(threads, "messaging_history", { ...place(), filesOf: "11" });
      assert.equal(filesOf(got.result, "11")[0]?.path, voicePath);
      assert.deepEqual(downloads, ["VOICE-ID"]);
      return got.result;
    });
  });

  const aged = new OpenBotDatabase(userData);
  await runCauseEffect(aged.initialize());
  aged.connection
    .prepare("UPDATE projection_messaging_history SET saved_at = ? WHERE connection_id = ? AND message_id = '11'")
    .run(new Date(Date.now() - 91 * 24 * 60 * 60_000).toISOString(), filesConnection);
  aged.close();

  await boot(async (threads, messaging) => {
    await step("a copy goes after 90 days, and a disconnect deletes the others", async () => {
      const deadline = Date.now() + 5_000;
      while (existsSync(voicePath)) {
        assert.ok(Date.now() < deadline, "The copy of a message older than 90 days stayed.");
        await new Promise((wake) => setImmediate(wake));
      }
      const folder = telegramFiles.folder(filesConnection);
      assert.equal(readdirSync(folder).length, 1);
      assert.ok(!savedFileName("id", "movie.part").endsWith(".part"), "A saved file counts as an unfinished download.");
      await runCauseEffect(messaging.disconnectTelegramChat(FILES_CHAT));
      assert.equal(existsSync(folder), false, "A disconnect kept the copies.");
      assert.deepEqual(threads.history.recent(filesConnection, FILES_CHAT, null, 10), []);
      return { folder: existsSync(folder) };
    });
  });

  report.passed = true;
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
}
process.stdout.write(`Telegram sent history check passed. Report: ${REPORT}\n`);
