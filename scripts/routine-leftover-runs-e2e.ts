import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Routine, RoutineMissedPolicy, RoutineSchedule } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Deferred, Effect } from "effect";
import { AgentRoutineStore } from "../src/backend/agent-routine-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { StoredStateFailure } from "../src/backend/stored-state-effects";
import { openFixture } from "./routine-scheduler-fixture";

const OUT = resolve(import.meta.dirname, "..", ".openbot-build", "routine-leftover-runs-e2e");
const LEFTOVERS = 41;
const MINUTE = 60_000;

interface CaseResult {
  name: string;
  sent: Array<{ text: string; scheduledFor: string }>;
  unsentQueued: number;
  statuses: Record<string, number>;
}

interface Report {
  passed: boolean;
  error?: string;
  failedSends?: { unsentQueued: number; statuses: Record<string, number>; errors: Array<string | null> };
  turnedOff?: CaseResult;
  skip?: CaseResult;
  runOnce?: CaseResult;
  oneTime?: CaseResult;
  testRun?: CaseResult;
  busyRetry?: CaseResult;
  madeDuringStart?: CaseResult[];
  savedDelivery?: { waiting: string[]; started: string[] };
}

type Fixture = Awaited<ReturnType<typeof openFixture>>;

function createRoutine(
  fixture: Fixture,
  name: string,
  schedule: RoutineSchedule,
  missedPolicy: RoutineMissedPolicy,
): Routine {
  return fixture.scheduler.create(
    {
      agentId: fixture.agentId,
      name,
      instruction: `${name} old instruction`,
      active: true,
      timezone: "UTC",
      schedule,
      limitPolicy: "wait",
      missedPolicy,
    },
    { recordConversationEvent: false },
  );
}

function everyThreeMinutes(): RoutineSchedule {
  const anchor = new Date(Math.ceil(Date.now() / MINUTE) * MINUTE + 30 * MINUTE);
  return { kind: "interval", amount: 3, unit: "minutes", anchorAt: anchor.toISOString() };
}

function seedLeftovers(fixture: Fixture, routine: Routine, count: number): string[] {
  const first = Date.now() - (count + 1) * 3 * MINUTE;
  return Array.from({ length: count }, (_, index) => {
    const scheduledFor = new Date(first + index * 3 * MINUTE).toISOString();
    fixture.runs.createRun(routine, routine.trigger.id, "scheduled", scheduledFor);
    return scheduledFor;
  });
}

function sent(fixture: Fixture, routine: Routine) {
  return fixture.mailbox
    .taskRoutineDeliveries(fixture.agentId)
    .flatMap(({ sender, text }) =>
      sender.kind === "routine" && sender.routineId === routine.id ? [{ text, scheduledFor: sender.scheduledFor }] : [],
    );
}

function statuses(fixture: Fixture, routine: Routine): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const run of fixture.runs.listRuns(fixture.agentId, routine.id, 100)) {
    counts[run.status] = (counts[run.status] ?? 0) + 1;
  }
  return counts;
}

function unsentQueued(fixture: Fixture, routine: Routine): number {
  return fixture.runs.pendingRuns().filter((run) => run.routineId === routine.id).length;
}

async function startRoutines({ scheduler }: Fixture): Promise<void> {
  scheduler.skipMissed(new Date());
  await runCauseEffect(scheduler.resumePendingRuns());
}

async function failedSendsDoNotPileUp(fixture: Fixture) {
  const routine = createRoutine(fixture, "Failing sends", everyThreeMinutes(), "skip");
  const original = fixture.store.getOrCreate;
  fixture.store.getOrCreate = () => Effect.fail(new StoredStateFailure({ cause: new Error("workspace unavailable") }));
  try {
    let at = Date.parse(routine.trigger.nextRunAt);
    for (let tick = 0; tick < 5; tick += 1) {
      await runCauseEffect(fixture.scheduler.processDue(new Date(at + 1_000)));
      at += 3 * MINUTE;
    }
  } finally {
    fixture.store.getOrCreate = original;
  }
  const errors = [...new Set(fixture.runs.listRuns(fixture.agentId, routine.id, 100).map((run) => run.error))];
  const result = { unsentQueued: unsentQueued(fixture, routine), statuses: statuses(fixture, routine), errors };
  assert.equal(result.unsentQueued, 0);
  assert.equal(result.statuses.failed, 5);
  assert.deepEqual(errors, [sourceText("error.backend.routineRunNotStarted")]);
  fixture.scheduler.update(
    { agentId: fixture.agentId, routineId: routine.id, active: false },
    { recordConversationEvent: false },
  );
  return result;
}

async function resumeCase(fixture: Fixture, name: string, setup: () => Routine, expectSent: number) {
  const routine = setup();
  await startRoutines(fixture);
  const result: CaseResult = {
    name,
    sent: sent(fixture, routine),
    unsentQueued: unsentQueued(fixture, routine),
    statuses: statuses(fixture, routine),
  };
  assert.equal(result.sent.length, expectSent, name);
  assert.equal(result.unsentQueued, 0, name);
  return { routine, result };
}

async function busyRetryKeepsTheCurrentInstruction(fixture: Fixture) {
  const routine = createRoutine(fixture, "Busy", everyThreeMinutes(), "run-once");
  seedLeftovers(fixture, routine, 2);
  fixture.scheduler.update(
    { agentId: fixture.agentId, routineId: routine.id, instruction: "Busy new instruction" },
    { recordConversationEvent: false },
  );
  const errorsBefore = fixture.errors.length;
  const original = fixture.store.getOrCreate;
  const busy = Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5 });
  fixture.store.getOrCreate = () => Effect.fail(new StoredStateFailure({ cause: busy }));
  try {
    await startRoutines(fixture);
  } finally {
    fixture.store.getOrCreate = original;
  }
  assert.deepEqual(statuses(fixture, routine), { queued: 1, cancelled: 1 }, "The newest run waits for the database.");
  assert.equal(fixture.errors.length, errorsBefore, "A short lock shows no error.");
  await runCauseEffect(fixture.scheduler.processDue(new Date()));
  const result: CaseResult = {
    name: "busy database at start",
    sent: sent(fixture, routine),
    unsentQueued: unsentQueued(fixture, routine),
    statuses: statuses(fixture, routine),
  };
  assert.deepEqual(
    result.sent.map(({ text }) => text),
    ["Busy new instruction"],
  );
  assert.equal(result.unsentQueued, 0);
  return result;
}

async function stopBeforeAttach(fixture: Fixture, deliveryStarted: boolean): Promise<string[]> {
  const { agentId, mailbox, runs } = fixture;
  const routine = createRoutine(fixture, `Stopped ${deliveryStarted}`, everyThreeMinutes(), "skip");
  const [scheduledFor = ""] = seedLeftovers(fixture, routine, 1);
  const [run] = runs.listRuns(agentId, routine.id);
  assert.ok(run);
  const receipt = await runCauseEffect(
    mailbox.enqueue({
      sender: { kind: "routine", routineId: routine.id, runId: run.id, routineName: routine.name, scheduledFor },
      recipientAgentIds: [agentId],
      text: run.instruction,
      draftIds: [],
      replyToMessageId: null,
      idempotencyKey: `routine:${routine.trigger.id}:${scheduledFor}`,
    }),
  );
  const deliveryId = receipt.deliveries[0]?.id;
  assert.ok(deliveryId);
  if (deliveryStarted) await runCauseEffect(mailbox.markStarting(deliveryId));
  await startRoutines(fixture);
  const [after] = runs.listRuns(agentId, routine.id);
  assert.equal(after?.deliveryId ?? null, deliveryStarted ? deliveryId : null);
  return [after?.status ?? "", mailbox.getDelivery(deliveryId)?.delivery.status ?? ""];
}

async function runMadeDuringStart(fixture: Fixture, afterDispatch: boolean): Promise<CaseResult> {
  const { mailbox, runs, scheduler } = fixture;
  const name = afterDispatch ? "live run sent while old runs are cancelled" : "live run still in its first step";
  const routine = createRoutine(fixture, name, everyThreeMinutes(), "skip");
  seedLeftovers(fixture, routine, 1);
  scheduler.skipMissed(new Date());
  const release = Deferred.makeUnsafe<void>();
  const enqueue = mailbox.enqueue;
  const pendingRuns = AgentRoutineStore.prototype.pendingRuns;
  const jobs: Promise<void>[] = [];
  mailbox.enqueue = Effect.fn("LeftoverRuns.holdEnqueue")(function* (input: Parameters<typeof enqueue>[0]) {
    yield* Deferred.await(release);
    return yield* enqueue.call(mailbox, input);
  });
  const finishLiveRun = async () => {
    await Effect.runPromise(Deferred.succeed(release, undefined));
    await Promise.all(jobs);
  };
  try {
    await runCauseEffect(
      scheduler.processDue(
        new Date(Date.parse(routine.trigger.nextRunAt) + 1_000),
        () => true,
        (job) => jobs.push(Effect.runPromise(job)),
      ),
    );
    const listed = runs.pendingRuns();
    if (afterDispatch) {
      await finishLiveRun();
      AgentRoutineStore.prototype.pendingRuns = () => listed;
    }
    await runCauseEffect(scheduler.resumePendingRuns());
    await finishLiveRun();
  } finally {
    mailbox.enqueue = enqueue;
    AgentRoutineStore.prototype.pendingRuns = pendingRuns;
  }
  const result: CaseResult = {
    name,
    sent: sent(fixture, routine),
    unsentQueued: unsentQueued(fixture, routine),
    statuses: statuses(fixture, routine),
  };
  assert.deepEqual(result.statuses, { queued: 1, cancelled: 1 }, name);
  assert.equal(result.sent.length, 1, name);
  assert.equal(result.unsentQueued, 0, name);
  return result;
}

const root = await mkdtemp(join(tmpdir(), "openbot-routine-leftover-runs-"));
const fixture = await openFixture(root);
const report: Report = { passed: false };
try {
  report.failedSends = await failedSendsDoNotPileUp(fixture);

  const disabled = await resumeCase(
    fixture,
    "turned off after its instruction changed",
    () => {
      const routine = createRoutine(fixture, "Turned off", everyThreeMinutes(), "skip");
      fixture.scheduler.update(
        { agentId: fixture.agentId, routineId: routine.id, instruction: "Turned off new instruction" },
        { recordConversationEvent: false },
      );
      fixture.scheduler.update(
        { agentId: fixture.agentId, routineId: routine.id, active: false },
        { recordConversationEvent: false },
      );
      seedLeftovers(fixture, routine, LEFTOVERS);
      return routine;
    },
    0,
  );
  assert.equal(disabled.result.statuses.cancelled, LEFTOVERS);
  report.turnedOff = disabled.result;

  const skip = await resumeCase(
    fixture,
    "on with Skip",
    () => {
      const routine = createRoutine(fixture, "Skip", everyThreeMinutes(), "skip");
      seedLeftovers(fixture, routine, LEFTOVERS);
      return routine;
    },
    0,
  );
  report.skip = skip.result;

  let newest = "";
  const runOnce = await resumeCase(
    fixture,
    "on with Run once",
    () => {
      const routine = createRoutine(fixture, "Run once", everyThreeMinutes(), "run-once");
      newest = seedLeftovers(fixture, routine, LEFTOVERS).at(-1) ?? "";
      fixture.scheduler.update(
        { agentId: fixture.agentId, routineId: routine.id, instruction: "Run once new instruction" },
        { recordConversationEvent: false },
      );
      return routine;
    },
    1,
  );
  assert.equal(runOnce.result.sent[0]?.scheduledFor, newest);
  assert.equal(runOnce.result.sent[0]?.text, "Run once new instruction");
  assert.equal(runOnce.result.statuses.cancelled, LEFTOVERS - 1);
  report.runOnce = runOnce.result;

  const once = await resumeCase(
    fixture,
    "one-time reminder made before a stop",
    () => {
      const at = new Date(Math.ceil(Date.now() / MINUTE) * MINUTE + 30 * MINUTE);
      const routine = createRoutine(
        fixture,
        "One time",
        { kind: "once", date: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 16) },
        "run-once",
      );
      fixture.runs.createRun(routine, routine.trigger.id, "scheduled", routine.trigger.nextRunAt);
      fixture.runs.completeTrigger(routine.id, routine.trigger.id, new Date(Date.now() - 1_000));
      return routine;
    },
    1,
  );
  report.oneTime = once.result;

  const manual = await resumeCase(
    fixture,
    "test run of a routine that is off",
    () => {
      const routine = createRoutine(fixture, "Test run", everyThreeMinutes(), "skip");
      fixture.scheduler.update(
        { agentId: fixture.agentId, routineId: routine.id, active: false },
        { recordConversationEvent: false },
      );
      fixture.runs.createRun(routine, null, "test", new Date().toISOString());
      return routine;
    },
    1,
  );
  report.testRun = manual.result;
  report.busyRetry = await busyRetryKeepsTheCurrentInstruction(fixture);
  report.madeDuringStart = [await runMadeDuringStart(fixture, false), await runMadeDuringStart(fixture, true)];
  report.savedDelivery = {
    waiting: await stopBeforeAttach(fixture, false),
    started: await stopBeforeAttach(fixture, true),
  };
  assert.deepEqual(report.savedDelivery, { waiting: ["cancelled", "cancelled"], started: ["queued", "starting"] });
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  fixture.close();
  await rm(root, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"}: report in ${join(OUT, "report.json")}\n`);
}
