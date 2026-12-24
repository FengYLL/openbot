import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type AgentSummary, type ChannelThreadCommand, parseChannelThreadCommand } from "@openbot/contracts/ipc";
import { CHANNEL_THREADS_PAGE_SIZE } from "@openbot/contracts/team-protocol/channel-threads-v1";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { decodeChannelThreadPage, readChannelThreadPages } from "../packages/team-client/src/channel-thread-pages";
import { ChannelImages } from "../src/backend/channel-images";
import { ChannelService } from "../src/backend/channel-service";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MailboxStore } from "../src/backend/mailbox-store";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { channelThreadPage, visibleChannelThreads } from "../src/main/team-api/route-channel-threads";
import { visiblePeerChannels, visiblePeerChannelsByIds } from "../src/main/team-api/route-channels";

const OUT = resolve(import.meta.dirname, "../.openbot-build/channel-threads-e2e");
const PERSON = { id: "member-e2e", name: "Owner" };
const OTHER = { id: "member-other", name: "Reader" };
const WAIT_MS = 5_000;
const NOBODY: ReadonlySet<string> = new Set();

const report: { checks: string[]; passed: boolean; failure: string } = { checks: [], passed: false, failure: "" };
const pass = (name: string, value: boolean, detail = "") => {
  assert.ok(value, detail ? `${name}: ${detail}` : name);
  report.checks.push(name);
};

const agent = (id: string): AgentSummary => ({
  id,
  name: id,
  title: "",
  description: "",
  notifications: false,
  provider: "codex",
  model: "gpt-5.5",
  reasoningEffort: "medium",
  threadId: null,
  workspacePath: "/workspace",
  preview: "",
  updatedAt: null,
  avatarSeed: id,
  avatarHue: null,
  avatarUrl: null,
});
const agents = ["lead", "writer", "checker"].map(agent);

const directory = await mkdtemp(join(tmpdir(), "openbot-channel-threads-"));

let drained: Promise<void> = Promise.resolve();

async function open() {
  const database = new OpenBotDatabase(directory);
  await Effect.runPromise(database.initialize());
  const mailbox = new MailboxStore(directory, join(directory, "shared"), database);
  const service = new ChannelService(database, mailbox, new ChannelImages(join(directory, "channel-images")), {
    agents: () => agents,
    generate: () => Effect.die(new Error("No routing runs in this test.")),
    schedule: () => {},
    interrupt: () => Effect.void,
    busy: () => false,
    channelTurnLimit: () => 4,
    awaitDrain: () => Effect.promise(() => drained),
    changed: () => {},
    error: (error) => {
      throw error;
    },
  });
  return { database, service, mailbox };
}

async function settled<T>(read: () => T, done: (value: T) => boolean, what: string): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await new Promise((next) => setImmediate(next));
  }
}

const refused = (work: Promise<unknown>) =>
  work.then(
    () => false,
    () => true,
  );

let { database, service, mailbox } = await open();
const command = (input: Parameters<ChannelService["command"]>[0]) => runCauseEffect(service.command(input, PERSON));
const thread = (input: ChannelThreadCommand) =>
  runCauseEffect(service.threadCommand(parseChannelThreadCommand(input), PERSON));
const operation = () => ({ operationId: randomUUID() });
const save = (channelId: string, members: string[], leadAgentId: string | null, instructions = "") =>
  command({
    type: "save",
    ...operation(),
    channelId,
    draft: {
      name: "Studio",
      title: "Videos",
      instructions,
      members: members.map((agentId) => ({ agentId })),
      leadAgentId,
    },
  });
const send = (channelId: string, recipientAgentId: string, text: string) =>
  command({
    type: "send",
    ...operation(),
    channelId,
    text,
    recipientAgentId,
    replyToMessageId: null,
    attachmentDraftIds: [],
  });
const create = async (channelId: string, title: string) => {
  const threadId = randomUUID();
  await thread({ type: "create", ...operation(), threadId, channelId, title });
  return threadId;
};
const texts = (channelId: string) => service.store.messages(channelId).map((entry) => entry.message.text);
const listed = () => service.store.sideThreads(PERSON.id);

try {
  const channelId = randomUUID();
  await save(channelId, ["lead", "writer", "checker"], "lead", "Keep it short.");
  const first = await create(channelId, "Short 1");
  const second = await create(channelId, "Short 2");
  const threadIds = [first, second];

  pass("A thread takes its settings from its channel", service.store.get(first).instructions === "Keep it short.");
  pass(
    "The stored thread keeps no copy of the settings",
    threadIds.every((id) => {
      const row = database.connection
        .prepare("SELECT channel_json FROM projection_channels WHERE channel_id = ?")
        .get(id);
      return !JSON.stringify(row).includes("Keep it short.") && !JSON.stringify(row).includes("writer");
    }),
  );
  const member = { id: OTHER.id, role: "member" as const };
  const listIds = [
    service.store.list(PERSON.id).map(({ id }) => id),
    service.store.summaries(PERSON.id, [channelId, ...threadIds]).map(({ id }) => id),
    visiblePeerChannels(service, member, NOBODY, false).map(({ id }) => id),
    visiblePeerChannelsByIds(service, member, NOBODY, [channelId, ...threadIds], false).map(({ id }) => id),
    service.handoffTargets().map(({ id }) => id),
    service.store.listedIds(),
  ];
  pass(
    "No channel list has a thread in it",
    listIds.every((ids) => ids.length === 1 && ids[0] === channelId),
    JSON.stringify(listIds),
  );
  pass("Retention still sees the threads", service.store.ids().length === 3);
  pass(
    "A member who sees no agent of the channel sees none of its threads",
    visibleChannelThreads(service, member, new Set(["lead", "writer", "checker"])).length === 0 &&
      visibleChannelThreads(service, member, NOBODY).length === 2,
  );

  await send(channelId, "writer", "Main work.");
  await send(first, "writer", "First thread work.");
  await send(second, "writer", "Second thread work.");
  const active = (id: string) => service.store.assignments(id).filter((item) => item.state !== "completed").length;
  await settled(
    () => [channelId, first, second].map(active),
    (counts) => counts.every((count) => count === 1),
    "work in the channel and in both threads",
  );
  pass("One agent works in the channel and in two threads at the same time", true);
  const contexts = [channelId, first, second].map((id) => service.store.context(id, "writer").threadId);
  pass("Each thread has its own agent context", new Set(contexts).size === 3);
  pass(
    "Messages stay in their own thread",
    texts(first).join() === "First thread work." && texts(channelId).join() === "Main work.",
  );
  pass(
    "Unread is counted for each thread",
    service.store.sideThreads(OTHER.id).every(({ unreadCount }) => unreadCount === 1),
  );
  await runCauseEffect(service.command({ type: "read", ...operation(), channelId: first, throughSequence: 10 }, OTHER));
  pass(
    "Reading one thread keeps the other unread",
    service.store.sideThreads(OTHER.id).find(({ id }) => id === first)?.unreadCount === 0 &&
      service.store.sideThreads(OTHER.id).find(({ id }) => id === second)?.unreadCount === 1,
  );
  const contextIds = (knowsThreads: boolean) =>
    visiblePeerChannels(service, member, NOBODY, knowsThreads)[0]?.threads?.map(({ threadId }) => threadId) ?? [];
  pass(
    "A released client finds the agent requests of a thread in the channel",
    contexts.every((id) => contextIds(false).includes(id)) && contextIds(true).join() === contexts[0],
  );

  const memory = service.createMemory({ channelId: first, text: "The launch is on Friday." });
  pass(
    "A memory saved in a thread belongs to the channel",
    memory.channelId === channelId &&
      service.listMemories(second).some(({ id }) => id === memory.id) &&
      service.memories.list(first).length === 0,
  );

  await thread({ type: "rename", ...operation(), threadId: first, title: "  Short 1:\n the shop " });
  pass("Rename cleans the title", listed().find(({ id }) => id === first)?.title === "Short 1: the shop");
  const settings = { ...operation(), channelId: first };
  pass(
    "Channel settings cannot change on a thread",
    (await refused(save(first, [], null))) &&
      (await refused(command({ type: "set-parallel-limit", ...settings, limit: 3 }))) &&
      (await refused(runCauseEffect(service.setFolders(first, ["/tmp"])))) &&
      (await refused(runCauseEffect(service.setImage(first, null)))) &&
      (await refused(create(first, "Nested"))) &&
      (await refused(thread({ type: "archive", ...operation(), threadId: channelId }))),
  );

  await send(second, "checker", "Check the facts.");
  await save(channelId, ["lead", "writer"], "writer", "New rules.");
  const checkerTask = service.store.tasks(second).find((task) => task.ownerAgentId === "checker");
  pass(
    "Removing a member stops its work in the threads",
    checkerTask?.state === "paused" && service.store.get(second).members.length === 2,
    checkerTask?.state,
  );
  pass(
    "A new lead and new instructions reach the threads",
    service.store.get(first).leadAgentId === "writer" && service.store.get(first).instructions === "New rules.",
  );

  await thread({ type: "archive", ...operation(), threadId: first });
  pass(
    "One thread can be archived alone",
    service.store.get(first).archived && !service.store.get(channelId).archived && !service.store.get(second).archived,
  );
  pass("An archived thread takes no message", await refused(send(first, "writer", "Late.")));
  await command({ type: "archive", ...operation(), channelId });
  pass(
    "Archiving the channel archives its threads and stops their work",
    service.store.get(second).archived &&
      service.store.archivedIds().size === 3 &&
      service.store.tasks(second).every((task) => task.state !== "running" && task.state !== "queued"),
  );
  pass(
    "A thread of an archived channel cannot be restored or made",
    (await refused(thread({ type: "restore", ...operation(), threadId: second }))) &&
      (await refused(create(channelId, "Late"))),
  );
  service.store.update(service.store.get(second));
  await command({ type: "restore", ...operation(), channelId });
  pass(
    "Restoring the channel keeps only the separately archived thread archived",
    service.store.get(first).archived && !service.store.get(second).archived,
  );
  await thread({ type: "restore", ...operation(), threadId: first });
  pass("An archived thread can be restored", !service.store.get(first).archived);

  const before = { threads: listed(), first: texts(first), channel: service.store.get(channelId) };
  service.store.rebuild(channelId);
  for (const id of threadIds) service.store.rebuild(id);
  assert.deepEqual({ threads: listed(), first: texts(first), channel: service.store.get(channelId) }, before);
  pass("A rebuild from events gives the same threads", true);
  await Effect.runPromise(service.stop());
  database.close();
  ({ database, service, mailbox } = await open());
  assert.deepEqual({ threads: listed(), first: texts(first), channel: service.store.get(channelId) }, before);
  pass("A restart keeps the threads", true);

  const rulesId = randomUUID();
  await save(rulesId, ["lead", "writer"], null);
  const activeId = await create(rulesId, "Active");
  const archivedId = await create(rulesId, "Archived");
  await send(activeId, "writer", "Wait for a retry.");
  await send(archivedId, "writer", "Needs a lead.");
  const lastTask = (id: string) => {
    const task = service.store.tasks(id).at(-1);
    assert.ok(task);
    return task;
  };
  service.store.update(service.store.get(activeId), {
    tasks: [{ ...lastTask(activeId), state: "waiting", retry: { attempt: 1, limit: 3, at: Date.now() + 600_000 } }],
  });
  await command({ type: "set-retry", ...operation(), channelId: rulesId, rule: "wait" });
  pass(
    "A new retry rule of the channel ends the waits of its threads",
    lastTask(activeId).state !== "waiting" || lastTask(activeId).retry?.at == null,
    JSON.stringify(lastTask(activeId)),
  );
  service.store.update(service.store.get(archivedId), {
    tasks: [
      {
        ...lastTask(archivedId),
        state: "paused",
        ownerAgentId: null,
        error: sourceText("error.backend.channelLeadRequired"),
      },
    ],
  });
  await thread({ type: "archive", ...operation(), threadId: archivedId });
  await save(rulesId, ["lead", "writer"], "lead");
  pass(
    "A new lead does not start the work of an archived thread",
    lastTask(archivedId).state === "paused",
    lastTask(archivedId).state,
  );
  const goneId = await create(rulesId, "Gone");
  const laterId = await create(rulesId, "Later");
  await send(goneId, "writer", "Work until the delete.");
  await send(laterId, "writer", "Work of a removed member.");
  await settled(
    () => service.store.assignments(goneId),
    (items) => items.length > 0,
    "work in the thread to delete",
  );
  const held = Promise.withResolvers<void>();
  drained = held.promise;
  const threadDelete = thread({ type: "delete", ...operation(), threadId: goneId });
  const saved = save(rulesId, ["lead"], "lead");
  held.resolve();
  const saveRefused = await refused(saved);
  await threadDelete;
  drained = Promise.resolve();
  pass(
    "A save during the delete of a thread succeeds and reaches the next threads",
    !saveRefused && !service.store.exists(goneId) && lastTask(laterId).state === "paused",
    `${saveRefused} ${lastTask(laterId).state}`,
  );
  await runCauseEffect(service.deleteChannel(rulesId));

  const refusedId = randomUUID();
  await save(refusedId, ["lead", "writer"], "lead");
  const keptId = await create(refusedId, "Kept");
  await send(refusedId, "writer", "Start slowly.");
  await settled(
    () => service.store.assignments(refusedId),
    (items) => items.some((item) => item.deliveryId !== null),
    "an assignment with a delivery",
  );
  const getDelivery = mailbox.getDelivery.bind(mailbox);
  mailbox.getDelivery = (id) => {
    const found = getDelivery(id);
    return found && { ...found, delivery: { ...found.delivery, status: "starting" } };
  };
  service.store.update(service.store.get(refusedId), {
    assignments: service.store.assignments(refusedId).map((item) => ({ ...item, state: "starting", turnId: null })),
  });
  pass(
    "A refused channel delete keeps the channel and its threads",
    (await refused(runCauseEffect(service.deleteChannel(refusedId)))) &&
      service.store.exists(refusedId) &&
      service.store.exists(keptId),
  );
  mailbox.getDelivery = getDelivery;
  service.store.update(service.store.get(refusedId), {
    assignments: service.store.assignments(refusedId).map((item) => ({ ...item, state: "running", turnId: "turn" })),
  });
  const gate = Promise.withResolvers<void>();
  drained = gate.promise;
  const deleting = runCauseEffect(service.deleteChannel(refusedId));
  const lateRefused = await refused(create(refusedId, "Too late"));
  gate.resolve();
  await deleting;
  drained = Promise.resolve();
  pass(
    "No thread can be made while its channel is deleted",
    lateRefused && !service.store.exists(refusedId) && service.store.threadIds(refusedId).length === 0,
  );

  service.createMemory({ channelId: first, text: "The launch is on Monday." });
  await thread({ type: "delete", ...operation(), threadId: first });
  pass(
    "Deleting a thread keeps its channel, its memories and the other thread",
    !service.store.exists(first) &&
      listed().length === 1 &&
      texts(channelId).join() === "Main work." &&
      service.listMemories(channelId).length === 1,
  );
  const parent = service.store.get(channelId);
  for (let index = 0; index < CHANNEL_THREADS_PAGE_SIZE; index += 1)
    service.store.update(service.store.createThread(randomUUID(), parent, `Many ${index}`));
  pass("The list has every thread, not only the newest ones", listed().length === CHANNEL_THREADS_PAGE_SIZE + 1);
  const sizes: number[] = [];
  const paged = await readChannelThreadPages(async (input) => {
    const page = decodeChannelThreadPage(
      JSON.parse(JSON.stringify(channelThreadPage(visibleChannelThreads(service, member, NOBODY), input))),
    );
    sizes.push(page.threads.length);
    return page;
  });
  pass(
    "A joined client reads every thread, one page at a time",
    sizes.join() === `${CHANNEL_THREADS_PAGE_SIZE},1` && new Set(paged.map(({ id }) => id)).size === listed().length,
    sizes.join(),
  );
  await runCauseEffect(service.deleteChannel(channelId));
  const leftovers = [
    "projection_channels",
    "projection_channel_messages",
    "projection_channel_tasks",
    "projection_channel_assignments",
    "projection_channel_contexts",
    "projection_channel_reads",
    "projection_channel_memories",
  ].filter((table) => database.connection.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get() !== undefined);
  pass("Deleting the channel deletes its threads", leftovers.length === 0, leftovers.join());
  report.passed = true;
} catch (error) {
  report.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await Effect.runPromise(service.stop());
  database.close();
  await rm(directory, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.checks.length} checks. ${report.passed ? "PASS" : `FAIL\n${report.failure}`}\n`);
}
