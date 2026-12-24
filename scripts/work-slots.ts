import { mkdirSync } from "node:fs";
import { availableParallelism, homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";

const CORES_PER_RUN = { typecheck: 4, test: 4, e2e: 3, build: 6 } as const;
const HELD_SLOT = "OPENBOT_WORK_SLOT";
const POLL_MS = 100;
const QUIET_WAIT_MS = 2_000;
const LONGEST_WAIT_MS = 5 * 60_000;

export type WorkKind = keyof typeof CORES_PER_RUN;

export interface WorkSlot {
  release(): void;
}

const heldLocks = new Set<DatabaseSync>();
const NO_SLOT: WorkSlot = { release: () => {} };

function workSlotCount(kind: WorkKind): number {
  return Math.max(1, Math.floor(availableParallelism() / CORES_PER_RUN[kind]));
}

export async function takeWorkSlot(kind: WorkKind): Promise<WorkSlot> {
  if (process.env.CI || process.env[HELD_SLOT]) return NO_SLOT;
  const folder = join(homedir(), ".cache", "openbot", `${kind}-slots`);
  const count = workSlotCount(kind);
  const startedAt = performance.now();
  let reported = false;
  try {
    mkdirSync(folder, { recursive: true });
    for (;;) {
      const lock = lockFreeSlot(folder, count);
      const waitedMs = performance.now() - startedAt;
      if (lock) {
        if (reported) report(`A slot is free (${kind}) after ${Math.round(waitedMs / 1_000)} s.`);
        return hold(kind, lock);
      }
      if (waitedMs >= LONGEST_WAIT_MS) {
        report(`No slot was free (${kind}) for ${LONGEST_WAIT_MS / 60_000} minutes. This run starts without one.`);
        return NO_SLOT;
      }
      if (!reported && waitedMs >= QUIET_WAIT_MS) {
        report(
          `Waiting for a free slot (${kind}): the maximum of ${count} runs at the same time is in use. ` +
            `${HELD_SLOT}=none starts without a slot.`,
        );
        reported = true;
      }
      await sleep(POLL_MS);
    }
  } catch (error) {
    report(`This run starts without a slot (${kind}): ${error instanceof Error ? error.message : String(error)}`);
    return NO_SLOT;
  }
}

function hold(kind: WorkKind, lock: DatabaseSync): WorkSlot {
  heldLocks.add(lock);
  process.env[HELD_SLOT] = kind;
  return {
    release: () => {
      delete process.env[HELD_SLOT];
      heldLocks.delete(lock);
      lock.close();
    },
  };
}

function lockFreeSlot(folder: string, count: number): DatabaseSync | null {
  for (let slot = 0; slot < count; slot += 1) {
    const lock = tryToLock(join(folder, `${slot}.sqlite`));
    if (lock) return lock;
  }
  return null;
}

function tryToLock(path: string): DatabaseSync | null {
  const database = new DatabaseSync(path);
  try {
    database.exec("BEGIN EXCLUSIVE");
    return database;
  } catch (error) {
    database.close();
    if (!(error instanceof Error && error.message.includes("locked"))) throw error;
    return null;
  }
}

function report(message: string): void {
  process.stderr.write(`[work-slots] ${message}\n`);
}
