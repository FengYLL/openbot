import { type FollowUpPreferences, isFollowUpPreferences } from "@openbot/contracts/follow-up-preferences";
import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import {
  ATTENTION_LEVELS,
  FOLLOW_UP_CALENDAR_ISSUES,
  type FollowUpMailboxSource,
} from "@openbot/contracts/team-protocol/follow-up-controls-v1";
import {
  defaultFollowUpSettings,
  FOLLOW_UP_ISSUES,
  type FollowUpItem,
  type FollowUpSettings,
  isFollowUpItem,
  isFollowUpSettings,
} from "@openbot/contracts/team-protocol/follow-ups-v1";
import { Option, Schema } from "effect";
import { databaseRow, databaseRows, optionalStringColumn, requiredStringColumn } from "../database/database-rows";
import { withTransaction } from "../database/sqlite-transaction";
import type { OpenBotDatabase } from "../openbot-database";

export const Mail = Schema.Struct({
  mailboxId: Schema.String,
  folderPath: Schema.String,
  uid: Schema.Int,
  messageId: Schema.String,
});
export type FollowUpMail = typeof Mail.Type;

const Signal = Schema.Struct({
  providerKey: Schema.optional(Schema.String),
  agentId: Schema.String,
  messageId: Schema.String,
  at: Schema.String,
  collectUntil: Schema.optional(Schema.String),
  priority: Schema.optional(Schema.Boolean),
  sharedHold: Schema.optional(
    Schema.Struct({ account: Schema.String, reason: Schema.Literals(["pricing", "limit", "usage"]) }),
  ),
  retryAt: Schema.optional(Schema.String),
  attempts: Schema.optional(Schema.Int),
  mail: Schema.NullOr(Mail),
  mailReview: Schema.optional(Schema.Struct({ key: Schema.String, answer: Schema.String })),
  result: Schema.optional(Schema.Boolean),
});
export type FollowUpSignal = typeof Signal.Type;

export const ReplyCondition = Schema.Struct({
  person: Schema.Trim.check(Schema.isNonEmpty(), Schema.isMaxLength(60)),
  subject: Schema.Trim.check(Schema.isNonEmpty(), Schema.isMaxLength(80)),
  kind: Schema.Literals(["approval", "reply"]),
  beforeDay: Schema.optional(Schema.Boolean),
});

const ReplyWatch = Schema.Struct({
  ...ReplyCondition.fields,
  mailboxId: Schema.String,
  draft: Schema.NullOr(Schema.String),
  settledAt: Schema.optional(Schema.String),
});
export type ReplyWatch = typeof ReplyWatch.Type;

const Entry = Schema.Struct({
  providerKey: Schema.optional(Schema.String),
  item: Schema.declare<FollowUpItem>(isFollowUpItem),
  previous: Schema.optional(
    Schema.Struct({
      item: Schema.declare<FollowUpItem>(isFollowUpItem),
      notified: Schema.Boolean,
      wait: Schema.optional(ReplyWatch),
    }),
  ),
  reviewedThrough: Schema.optional(Schema.String),
  mail: Schema.NullOr(Mail),
  calendar: Schema.optional(Schema.Struct({ calendarId: Schema.String, eventId: Schema.String })),
  wait: Schema.optional(ReplyWatch),
  notified: Schema.Boolean,
  notifiedAt: Schema.optional(Schema.String),
  privateAlerted: Schema.optional(Schema.Boolean),
  edited: Schema.Boolean,
  verifyAt: Schema.NullOr(Schema.String),
  verificationFailed: Schema.optional(Schema.Boolean),
});
export type FollowUpEntry = typeof Entry.Type;

const Pull = Schema.Struct({
  agentId: Schema.String,
  messageId: Schema.String,
  at: Schema.String,
  repo: Schema.String,
  number: Schema.Int,
  nextCheck: Schema.String,
  lastFailure: Schema.NullOr(Schema.String),
});
export type FollowUpPull = typeof Pull.Type;

const Parked = Schema.Struct({
  agentIds: Schema.Array(Schema.String),
  mail: Schema.NullOr(
    Schema.Struct({
      agentId: Schema.String,
      mailboxId: Schema.NullOr(Schema.String),
      providerKey: Schema.NullOr(Schema.String),
    }),
  ),
  items: Schema.Array(Entry),
  watches: Schema.Array(Pull),
  pending: Schema.Array(Signal),
  resume: Schema.NullOr(Schema.Struct({ included: Schema.Boolean, enabled: Schema.Boolean })),
});
export type FollowUpParked = typeof Parked.Type;

const Unwatched = Schema.Struct({
  pull: Pull,
  items: Schema.Array(Entry),
  at: Schema.String,
});

const Post = Schema.Struct({
  providerKey: Schema.optional(Schema.String),
  agentId: Schema.String,
  threadId: Schema.String,
  messageId: Schema.String,
  itemIds: Schema.Array(Schema.String),
  at: Schema.String,
  used: Schema.Boolean,
});
export type FollowUpPostRecord = typeof Post.Type;

const MailboxSource = Schema.Struct({
  mailboxId: Schema.String,
  agentId: Schema.String,
  providerKey: Schema.NullOr(Schema.String),
});

const CalendarSource = Schema.Struct({
  calendarId: Schema.String,
  agentId: Schema.String,
  providerKey: Schema.String,
  nextCheck: Schema.String,
  issue: Schema.NullOr(Schema.Literals(FOLLOW_UP_CALENDAR_ISSUES)),
});
export type FollowUpCalendar = typeof CalendarSource.Type;

const Cleared = Schema.Struct({ entry: Entry, updatedAt: Schema.String });
const QuietSource = Schema.Struct({ key: Schema.String, empty: Schema.Int, at: Schema.String });

const State = Schema.Struct({
  attention: Schema.optional(Schema.Literals(ATTENTION_LEVELS)),
  mailboxes: Schema.optional(Schema.Array(MailboxSource)),
  calendars: Schema.optional(Schema.Array(CalendarSource)),
  cleared: Schema.optional(
    Schema.Struct({
      at: Schema.String,
      items: Schema.Array(Cleared),
    }),
  ),
  posts: Schema.optional(Schema.Array(Post)),
  parked: Schema.optional(Parked),
  unwatched: Schema.optional(Schema.Array(Unwatched)),
  zoneAt: Schema.optional(Schema.String),
  preferences: Schema.optional(Schema.NullOr(Schema.declare<FollowUpPreferences>(isFollowUpPreferences))),
  included: Schema.optional(Schema.Boolean),
  mailProviderKey: Schema.optional(Schema.NullOr(Schema.String)),
  settings: Schema.declare<FollowUpSettings>(isFollowUpSettings),
  revision: Schema.Int,
  pending: Schema.Array(Signal),
  watches: Schema.Array(Pull),
  items: Schema.Array(Entry),
  reviewed: Schema.Array(Schema.String),
  quietSources: Schema.optional(Schema.Array(QuietSource)),
  reviewAt: Schema.NullOr(Schema.String),
  lastCheckedAt: Schema.NullOr(Schema.String),
  issue: Schema.NullOr(Schema.Literals(FOLLOW_UP_ISSUES)),
  day: Schema.String,
  reviews: Schema.Int,
  alertDay: Schema.String,
  privateAlertDay: Schema.optional(Schema.String),
});
const decode = Schema.decodeUnknownSync(State);
const decodeOption = Schema.decodeUnknownOption(State);
export type FollowUpState = typeof State.Type;

type Repair = (value: unknown) => unknown;
const whole = <S extends Schema.Decoder<unknown>>(schema: S): Repair => {
  const read = Schema.decodeUnknownOption(schema);
  return (value) => (Option.isSome(read(value)) ? value : undefined);
};
const wholeEntry = whole(Entry);
const wholeCleared = whole(Cleared);
const wholeUnwatched = whole(Unwatched);
const repairEntry: Repair = (value) =>
  wholeEntry(value) ??
  (isDynamicRecord(value) && isDynamicRecord(value.item)
    ? wholeEntry({ ...value, previous: undefined, item: { ...value.item, previous: undefined } })
    : undefined);
const repairCleared: Repair = (value) =>
  wholeCleared(value) ??
  (isDynamicRecord(value) ? wholeCleared({ ...value, entry: repairEntry(value.entry) }) : undefined);
const repairUnwatched: Repair = (value) =>
  wholeUnwatched(value) ??
  (isDynamicRecord(value) && Array.isArray(value.items)
    ? wholeUnwatched({ ...value, items: value.items.flatMap((entry) => repairEntry(entry) ?? []) })
    : undefined);
const PARKED_REPAIRS = { items: repairEntry, watches: whole(Pull), pending: whole(Signal) };
const STATE_REPAIRS = {
  ...PARKED_REPAIRS,
  posts: whole(Post),
  unwatched: repairUnwatched,
  mailboxes: whole(MailboxSource),
  calendars: whole(CalendarSource),
  quietSources: whole(QuietSource),
};
const CLEARED_REPAIRS = { items: repairCleared };

export interface UnreadableFollowUp {
  list: string;
  position: number;
}

function removeUnreadable(stored: DynamicRecord) {
  const removed: UnreadableFollowUp[] = [];
  const keepReadable = (owner: DynamicRecord, repairs: Record<string, Repair>, path = ""): DynamicRecord => {
    const kept = { ...owner };
    for (const [name, repair] of Object.entries(repairs)) {
      const entries = owner[name];
      if (!Array.isArray(entries)) continue;
      kept[name] = entries.flatMap((value: unknown, position) => {
        const repaired = repair(value);
        if (repaired !== value) removed.push({ list: `${path}${name}`, position });
        return repaired ?? [];
      });
    }
    return kept;
  };
  const { parked, cleared } = stored;
  const state = decode({
    ...keepReadable(stored, STATE_REPAIRS),
    ...(isDynamicRecord(parked) ? { parked: keepReadable(parked, PARKED_REPAIRS, "parked.") } : {}),
    ...(isDynamicRecord(cleared) ? { cleared: keepReadable(cleared, CLEARED_REPAIRS, "cleared.") } : {}),
  });
  return { state: state.cleared?.items.length === 0 ? { ...state, cleared: undefined } : state, removed };
}

export function initialState(timezone?: string | null): FollowUpState {
  return {
    preferences: null,
    included: true,
    settings: defaultFollowUpSettings(timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone),
    revision: 0,
    pending: [],
    watches: [],
    items: [],
    reviewed: [],
    reviewAt: null,
    lastCheckedAt: null,
    issue: null,
    day: "",
    reviews: 0,
    alertDay: "",
  };
}

export function mailPairs(state: Pick<FollowUpState, "settings" | "mailboxes">): FollowUpMailboxSource[] {
  const { mailboxId, mailAgentId } = state.settings;
  const first = mailboxId && mailAgentId ? [{ mailboxId, agentId: mailAgentId }] : [];
  return [...first, ...(state.mailboxes ?? []).map(({ mailboxId, agentId }) => ({ mailboxId, agentId }))];
}

export function readsMailbox(
  state: Pick<FollowUpState, "settings" | "mailboxes">,
  mailboxId: string | undefined,
  agentId: string,
) {
  return mailPairs(state).some((pair) => pair.mailboxId === mailboxId && pair.agentId === agentId);
}

export class FollowUpStore {
  constructor(
    private readonly database: Pick<OpenBotDatabase, "connection">,
    private readonly removed?: (entries: readonly UnreadableFollowUp[]) => void,
  ) {}

  read(memberId: string): FollowUpState | null {
    const row = databaseRow(
      this.database.connection.prepare("SELECT state_json FROM proactive_follow_ups WHERE member_id = ?").get(memberId),
    );
    return row && this.#readState(memberId, requiredStringColumn(row, "state_json"));
  }

  #readState(memberId: string, json: string): FollowUpState {
    const stored = JSON.parse(json);
    const complete = decodeOption(stored);
    if (Option.isSome(complete)) return complete.value;
    if (!isDynamicRecord(stored)) return decode(stored);
    const { state, removed } = removeUnreadable(stored);
    this.database.connection
      .prepare("UPDATE proactive_follow_ups SET state_json = ? WHERE member_id = ?")
      .run(JSON.stringify(state), memberId);
    this.removed?.(removed);
    return state;
  }

  adoptLocal(localId: string, memberId: string): FollowUpState | null {
    return withTransaction(this.database.connection, () => {
      const row = databaseRow(
        this.database.connection
          .prepare(
            "UPDATE proactive_follow_ups SET member_id = ? WHERE member_id = ? AND NOT EXISTS (SELECT 1 FROM proactive_follow_ups WHERE member_id = ?) RETURNING state_json",
          )
          .get(memberId, localId, memberId),
      );
      if (row)
        this.database.connection
          .prepare("UPDATE proactive_assistance SET member_id = ? WHERE member_id = ?")
          .run(memberId, localId);
      return row && this.#readState(memberId, requiredStringColumn(row, "state_json"));
    });
  }

  write(memberId: string, state: FollowUpState, due: string | null): void {
    this.database.connection
      .prepare(
        `INSERT INTO proactive_follow_ups (member_id, state_json, next_due_at) VALUES (?, ?, ?)
       ON CONFLICT(member_id) DO UPDATE SET state_json = excluded.state_json, next_due_at = excluded.next_due_at`,
      )
      .run(memberId, JSON.stringify(state), due);
  }

  postpone(memberId: string, due: string): void {
    this.database.connection
      .prepare("UPDATE proactive_follow_ups SET next_due_at = ? WHERE member_id = ?")
      .run(due, memberId);
  }

  forget(memberId: string): void {
    withTransaction(this.database.connection, () => {
      this.database.connection.prepare("DELETE FROM proactive_assistance WHERE member_id = ?").run(memberId);
      this.database.connection.prepare("DELETE FROM proactive_follow_ups WHERE member_id = ?").run(memberId);
    });
  }

  members(): string[] {
    return databaseRows(this.database.connection.prepare("SELECT member_id FROM proactive_follow_ups").all()).map(
      (row) => requiredStringColumn(row, "member_id"),
    );
  }

  resumeLimitedReviews(now: string) {
    this.database.connection
      .prepare(
        `UPDATE proactive_follow_ups SET next_due_at = ?
       WHERE next_due_at > ? AND json_extract(state_json, '$.issue') = 'budget'
         AND json_extract(state_json, '$.settings.enabled') = 1 AND json_array_length(state_json, '$.pending') > 0`,
      )
      .run(now, now);
  }

  mailSubscribers(id: string): string[] {
    return databaseRows(
      this.database.connection
        .prepare(
          `SELECT member_id FROM proactive_follow_ups
           WHERE json_extract(state_json,'$.settings.enabled') = 1
           AND (json_extract(state_json,'$.settings.mailboxId') = ? OR EXISTS (
             SELECT 1 FROM json_each(state_json,'$.mailboxes') WHERE json_extract(value,'$.mailboxId') = ?))
           AND EXISTS (SELECT 1 FROM json_each(state_json,'$.settings.topics') WHERE value = 'waiting')`,
        )
        .all(id, id),
    ).map((row) => requiredStringColumn(row, "member_id"));
  }

  openItemMembers(agentId: string): string[] {
    return databaseRows(
      this.database.connection
        .prepare(
          `SELECT member_id FROM proactive_follow_ups
           WHERE json_extract(state_json,'$.settings.enabled') = 1
           AND EXISTS (SELECT 1 FROM json_each(state_json,'$.items')
             WHERE json_extract(value,'$.item.agentId') = ? AND json_extract(value,'$.item.state') = 'open'
             AND json_extract(value,'$.item.source') = 'chat')`,
        )
        .all(agentId),
    ).map((row) => requiredStringColumn(row, "member_id"));
  }

  nextDueAt(busy: ReadonlySet<string>): string | null {
    const rows = databaseRows(
      this.database.connection
        .prepare(
          "SELECT member_id,next_due_at FROM proactive_follow_ups WHERE next_due_at IS NOT NULL ORDER BY next_due_at LIMIT ?",
        )
        .all(busy.size + 1),
    );
    const row = rows.find((value) => !busy.has(requiredStringColumn(value, "member_id")));
    return row ? optionalStringColumn(row, "next_due_at") : null;
  }

  due(now: string): string[] {
    return databaseRows(
      this.database.connection
        .prepare("SELECT member_id FROM proactive_follow_ups WHERE next_due_at <= ? ORDER BY next_due_at LIMIT 20")
        .all(now),
    ).map((row) => requiredStringColumn(row, "member_id"));
  }
}
