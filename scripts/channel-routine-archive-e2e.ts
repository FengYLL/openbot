import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { RoutineMissedPolicy } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { ChannelImages } from "../src/backend/channel-images";
import { ChannelRoutineScheduler } from "../src/backend/channel-routine-scheduler";
import { ChannelRoutineStore } from "../src/backend/channel-routine-store";
import { ChannelService } from "../src/backend/channel-service";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { openFixture } from "./routine-scheduler-fixture";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, ".openbot-build", "channel-routine-archive-e2e");
const HOUR = 60 * 60_000;
const owner = { id: "owner", name: "Owner" };

type Check = { name: string; passed: boolean; detail: unknown };

async function verify() {
  const root = await mkdtemp(join(tmpdir(), "openbot-channel-routine-archive-"));
  const checks: Check[] = [];
  const check = (name: string, detail: unknown, passed: boolean) => {
    checks.push({ name, passed, detail });
    assert.ok(passed, `${name}: ${JSON.stringify(detail)}`);
  };
  const fixture = await openFixture(root);
  try {
    const { database, mailbox, store, errors } = fixture;
    const lead = await runCauseEffect(
      store.createAgent({ name: "Lead", description: "Channel lead", avatarSeed: "lead", avatarHue: null }),
    );
    let channelScheduler: ChannelRoutineScheduler | undefined;
    const channels = new ChannelService(database, mailbox, new ChannelImages(join(root, "images")), {
      agents: () => store.list(),
      generate: () => Effect.die(new Error("No routing model runs in this test.")),
      schedule: () => {},
      interrupt: () => Effect.void,
      busy: () => false,
      changed: () => {},
      settleMissedRoutines: (channelId) => channelScheduler?.settleMissedOnRestore(channelId),
      error: () => errors.push("channel"),
    });
    channelScheduler = new ChannelRoutineScheduler({
      channels,
      hooks: {
        changed: () => {},
        emitError: (code) => errors.push(code),
        excludedChannels: () => new Set(),
        usageLimited: () => false,
        forkRun: () => {},
      },
    });
    const routines = new ChannelRoutineStore(database);
    const channelId = randomUUID();
    const command = (type: "archive" | "restore") =>
      runCauseEffect(channels.command({ type, operationId: randomUUID(), channelId }, owner));
    await runCauseEffect(
      channels.command(
        {
          type: "save",
          operationId: randomUUID(),
          channelId,
          draft: {
            name: "Morning report",
            title: "Morning report",
            instructions: "",
            members: [{ agentId: lead.id }],
            leadAgentId: lead.id,
          },
        },
        owner,
      ),
    );
    const createdAt = new Date(Date.now() - 5 * HOUR);
    const add = (name: string, missedPolicy: RoutineMissedPolicy) =>
      routines.create(
        {
          channelId,
          name,
          instruction: `Synthetic ${name}`,
          active: true,
          timezone: "UTC",
          schedule: { kind: "hourly", minute: 0 },
          missedPolicy,
        },
        createdAt,
      );
    const skip = add("Skip missed", "skip");
    const catchUp = add("Run once", "run-once");
    await command("archive");
    const before = routines.get(channelId, skip.id)?.trigger.nextRunAt;
    channelScheduler.skipMissed(new Date());
    const afterStart = {
      skipRows: routines.listRuns(channelId, skip.id, 50, true).length,
      catchUpRows: routines.listRuns(channelId, catchUp.id, 50, true).length,
      nextRunAt: routines.get(channelId, skip.id)?.trigger.nextRunAt,
    };
    check(
      "a host start records nothing for an archived channel",
      afterStart,
      afterStart.skipRows === 0 && afterStart.catchUpRows === 0 && afterStart.nextRunAt === before,
    );

    const restoredAt = Date.now();
    await command("restore");
    const skipRows = routines.listRuns(channelId, skip.id, 50, true);
    const skipNext = Date.parse(routines.get(channelId, skip.id)?.trigger.nextRunAt ?? "");
    const restored = {
      rows: skipRows.map((run) => ({ status: run.status, missed: run.missed?.count ?? null })),
      nextRunAt: new Date(skipNext).toISOString(),
    };
    check(
      "Restore books the archived gap as one missed row and moves a skip routine to its next time",
      restored,
      skipRows.length === 1 &&
        skipRows[0]?.status === "cancelled" &&
        (skipRows[0]?.missed?.count ?? 0) >= 4 &&
        skipNext > restoredAt,
    );
    const due = routines.due(new Date()).map((entry) => entry.routine.id);
    check(
      "after Restore only the run-once routine is due, once",
      { due },
      due.length === 1 && due[0] === catchUp.id && !due.includes(skip.id),
    );

    await command("restore");
    const again = routines.listRuns(channelId, skip.id, 50, true).length;
    check("a second Restore of an open channel records nothing", { rows: again }, again === 1);
    check("no errors", { errors }, errors.length === 0);
  } finally {
    fixture.close();
    await rm(root, { force: true, recursive: true });
    const passed = checks.length === 5 && checks.every((entry) => entry.passed);
    await mkdir(OUT, { recursive: true });
    const path = join(OUT, "report.json");
    await writeFile(path, `${JSON.stringify({ passed, checks }, null, 2)}\n`, { mode: 0o600 });
    process.stdout.write(`${passed ? "PASS" : "FAIL"}: report in ${path}\n`);
    if (!passed) process.exitCode = 1;
  }
}

if (import.meta.main) await verify();
