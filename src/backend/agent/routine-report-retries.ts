import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { Cause, Effect } from "effect";
import { BusyDatabasePeriods, isDatabaseBusy } from "../database/busy-database";
import { databaseRows } from "../database/database-rows";
import type { OpenBotDatabase } from "../openbot-database";
import type { RoutineDueSource } from "../routine-timer";

export interface RoutineReport {
  agentId: string;
  deliveryId: string;
  turnId: string;
}

interface WaitingReport {
  report: RoutineReport;
  tries: number;
  nextTryAt: number;
  errorShown: boolean;
}

export interface RoutineReportRetriesOptions {
  database: OpenBotDatabase;
  arm: () => void;
  excludedAgents: () => ReadonlySet<string>;
  emitError: (code: string, error: unknown, agentId: string) => void;
  deliver: (report: RoutineReport) => Effect.Effect<"settled" | "turn-open">;
}

const logger = createOpenBotLogger("routine-report-retries");

const KEY_PREFIX = "routine:report-due:";
const KEY_PREFIX_END = "routine:report-due;";
const FIRST_RETRY_MS = 2_000;
const LONGEST_RETRY_MS = 60_000;

function reportKey({ deliveryId, turnId }: RoutineReport): string {
  return `${KEY_PREFIX}${JSON.stringify([deliveryId, turnId])}`;
}

function storedReport(report: unknown): RoutineReport | null {
  if (!isDynamicRecord(report) || !isString(report.agentId) || !isString(report.deliveryId) || !isString(report.turnId))
    return null;
  return { agentId: report.agentId, deliveryId: report.deliveryId, turnId: report.turnId };
}

export class RoutineReportRetries implements RoutineDueSource {
  readonly #options: RoutineReportRetriesOptions;
  readonly #waiting = new Map<string, WaitingReport>();
  readonly #busyPeriods = new BusyDatabasePeriods();

  constructor(options: RoutineReportRetriesOptions) {
    this.#options = options;
  }

  expect(report: RoutineReport): void {
    try {
      this.#options.database.dispatch(
        reportKey(report),
        [
          {
            aggregateType: "routine-report",
            aggregateId: report.deliveryId,
            eventType: "routine.report-due",
            payload: report,
          },
        ],
        () => report,
      );
    } catch (error) {
      logger.warn("Could not save that a routine report is due.", toLogValue(error));
    }
  }

  settled(report: RoutineReport): void {
    const key = reportKey(report);
    this.#waiting.delete(key);
    this.#busyPeriods.ended(key);
    try {
      if (this.#options.database.commandResult(key) !== undefined) this.#options.database.deleteEventsAndReceipt(key);
    } catch (error) {
      logger.warn("Could not remove the record of a delivered routine report.", toLogValue(error));
    }
  }

  failed(report: RoutineReport, cause: Cause.Cause<unknown>): void {
    const key = reportKey(report);
    const error = Cause.squash(cause);
    const known = this.#waiting.get(key);
    const busy = isDatabaseBusy(error);
    const shown = busy ? this.#busyPeriods.errorToReport(key, error) : error;
    const showsNow = shown !== null && known?.errorShown !== true;
    if (showsNow) this.#options.emitError("routine_report_failed", shown, report.agentId);
    else if (!busy) logger.warn("A routine report could not be added to the chat.", toLogValue(error));
    if (!busy) {
      this.#waiting.delete(key);
      return;
    }
    this.#tryLater(report, showsNow);
    this.#options.arm();
  }

  #tryLater(report: RoutineReport, showsNow = false): void {
    const key = reportKey(report);
    const known = this.#waiting.get(key);
    const tries = known?.tries ?? 0;
    this.#waiting.set(key, {
      report,
      tries: tries + 1,
      nextTryAt: Date.now() + Math.min(FIRST_RETRY_MS * 2 ** tries, LONGEST_RETRY_MS),
      errorShown: showsNow || known?.errorShown === true,
    });
  }

  restore(): void {
    const rows = this.#options.database.connection
      .prepare("SELECT result_json FROM orchestration_command_receipts WHERE command_id > ? AND command_id < ?")
      .all(KEY_PREFIX, KEY_PREFIX_END);
    for (const row of databaseRows(rows)) {
      const report = isString(row.result_json) ? storedReport(JSON.parse(row.result_json)) : null;
      if (report) this.#waiting.set(reportKey(report), { report, tries: 0, nextTryAt: 0, errorShown: false });
    }
  }

  nextDueAt(): string | null {
    const excluded = this.#options.excludedAgents();
    const times = [...this.#waiting.values()].flatMap(({ report, nextTryAt }) =>
      excluded.has(report.agentId) ? [] : [nextTryAt],
    );
    return times.length ? new Date(Math.min(...times)).toISOString() : null;
  }

  readonly processDue = Effect.fn("RoutineReportRetries.processDue")(function* (
    this: RoutineReportRetries,
    now: Date,
    active: () => boolean,
  ) {
    for (const { report, nextTryAt } of [...this.#waiting.values()]) {
      if (!active()) return;
      if (nextTryAt > now.getTime() || this.#options.excludedAgents().has(report.agentId)) continue;
      yield* this.#options.deliver(report).pipe(
        Effect.andThen((result) =>
          Effect.sync(() => {
            if (result === "settled") this.settled(report);
            else this.#tryLater(report);
          }),
        ),
        Effect.catchCause((cause) => Effect.sync(() => this.failed(report, cause))),
      );
    }
  }).bind(this);
}
