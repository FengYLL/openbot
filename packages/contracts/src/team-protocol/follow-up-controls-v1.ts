import { integerInRange, isIdentifier } from "../ipc-bounded-values";
import { isDynamicRecord, isOneOf } from "../runtime-values";
import {
  type AdminDecoder,
  adminRoute,
  count,
  empty,
  fields,
  identifier,
  list,
  nullable,
  type OptionalRouteCodec,
  oneOf,
  string,
  variant,
} from "./admin-wire";
import { FOLLOW_UP_LIMITS } from "./follow-ups-v1";

export const FOLLOW_UP_CONTROLS_CAPABILITY = "follow-up-controls-v1";
export const FOLLOW_UP_CONTROLS_ROUTES = {
  list: "/v1/follow-up-controls/list",
  change: "/v1/follow-up-controls/change",
} as const;
export const ATTENTION_LEVELS = ["off", "low", "normal", "high"] as const;
export type AttentionLevel = (typeof ATTENTION_LEVELS)[number];
export const FOLLOW_UP_CONTROL_LIMITS = { mailboxes: 10, calendars: 5, accounts: 50, accountAgents: 500 } as const;
const CLEAR_ACTIONS = ["done", "dismiss"] as const;
export type FollowUpClearAction = (typeof CLEAR_ACTIONS)[number];
export const FOLLOW_UP_CALENDAR_ISSUES = ["connection", "access"] as const;
export type FollowUpCalendarIssue = (typeof FOLLOW_UP_CALENDAR_ISSUES)[number];
const EVENT_STATES = ["open", "done", "dismissed"] as const;

export interface FollowUpMailboxSource {
  mailboxId: string;
  agentId: string;
}

export interface FollowUpCalendarSource {
  calendarId: string;
  agentId: string;
}

export interface FollowUpCalendarEvent {
  id: string;
  agentId: string;
  title: string;
  reason: string;
  startAt: string;
  state: (typeof EVENT_STATES)[number];
  snoozedUntil: string | null;
}

export interface FollowUpControls {
  revision: number;
  attention: AttentionLevel;
  mailboxes: FollowUpMailboxSource[];
  calendars: FollowUpCalendarSource[];
  calendarAccounts: { id: string; name: string; agentIds: string[] | null }[];
  calendarIssue: FollowUpCalendarIssue | null;
  events: FollowUpCalendarEvent[];
  cleared: { count: number; at: string } | null;
}

export type FollowUpControlsChange =
  | { kind: "attention"; revision: number; attention: AttentionLevel }
  | {
      kind: "sources";
      revision: number;
      mailboxes: FollowUpMailboxSource[];
      calendars: FollowUpCalendarSource[];
    }
  | { kind: "clear"; ids: string[]; action: FollowUpClearAction }
  | { kind: "restore"; at: string };

const unique = (values: readonly unknown[]) => new Set(values).size === values.length;
const isInstant = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length === 24 &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

function isMailboxSources(value: unknown): value is FollowUpMailboxSource[] {
  return (
    Array.isArray(value) &&
    value.length <= FOLLOW_UP_CONTROL_LIMITS.mailboxes &&
    value.every(
      (entry) =>
        isDynamicRecord(entry) &&
        Object.keys(entry).length === 2 &&
        isIdentifier(entry.mailboxId) &&
        isIdentifier(entry.agentId),
    ) &&
    unique(value.map((entry) => entry.mailboxId))
  );
}

function isCalendarSources(value: unknown): value is FollowUpCalendarSource[] {
  return (
    Array.isArray(value) &&
    value.length <= FOLLOW_UP_CONTROL_LIMITS.calendars &&
    value.every(
      (entry) =>
        isDynamicRecord(entry) &&
        Object.keys(entry).length === 2 &&
        isIdentifier(entry.calendarId) &&
        isIdentifier(entry.agentId),
    ) &&
    unique(value.map((entry) => entry.calendarId))
  );
}

export function isFollowUpControlsChange(value: unknown): value is FollowUpControlsChange {
  if (!isDynamicRecord(value)) return false;
  const length = Object.keys(value).length;
  switch (value.kind) {
    case "attention":
      return (
        length === 3 &&
        integerInRange(value.revision, 0, Number.MAX_SAFE_INTEGER) &&
        isOneOf(ATTENTION_LEVELS, value.attention)
      );
    case "sources":
      return (
        length === 4 &&
        integerInRange(value.revision, 0, Number.MAX_SAFE_INTEGER) &&
        isMailboxSources(value.mailboxes) &&
        isCalendarSources(value.calendars)
      );
    case "clear":
      return (
        length === 3 &&
        isOneOf(CLEAR_ACTIONS, value.action) &&
        Array.isArray(value.ids) &&
        value.ids.length > 0 &&
        value.ids.length <= FOLLOW_UP_LIMITS.items &&
        value.ids.every(isIdentifier) &&
        unique(value.ids)
      );
    case "restore":
      return length === 2 && isInstant(value.at);
    default:
      return false;
  }
}

const instant = (value: unknown) => {
  if (!isInstant(value)) throw new Error("Invalid proactivity time.");
  return value;
};
function exact(shape: Record<string, AdminDecoder>): AdminDecoder {
  const decode = fields(shape);
  return (value) => {
    if (!isDynamicRecord(value) || Object.keys(value).length !== Object.keys(shape).length)
      throw new Error("Invalid proactivity fields.");
    return decode(value);
  };
}
const mailboxes = list(exact({ mailboxId: identifier, agentId: identifier }), FOLLOW_UP_CONTROL_LIMITS.mailboxes);
const calendars = list(exact({ calendarId: identifier, agentId: identifier }), FOLLOW_UP_CONTROL_LIMITS.calendars);
const attention = oneOf(...ATTENTION_LEVELS);
const snapshot = exact({
  revision: count,
  attention,
  mailboxes,
  calendars,
  calendarAccounts: list(
    exact({
      id: identifier,
      name: string(160),
      agentIds: nullable(list(identifier, FOLLOW_UP_CONTROL_LIMITS.accountAgents)),
    }),
    FOLLOW_UP_CONTROL_LIMITS.accounts,
  ),
  calendarIssue: nullable(oneOf(...FOLLOW_UP_CALENDAR_ISSUES)),
  events: list(
    exact({
      id: identifier,
      agentId: identifier,
      title: string(FOLLOW_UP_LIMITS.title),
      reason: string(FOLLOW_UP_LIMITS.reason),
      startAt: instant,
      state: oneOf(...EVENT_STATES),
      snoozedUntil: nullable(instant),
    }),
    FOLLOW_UP_LIMITS.items,
  ),
  cleared: nullable(exact({ count, at: instant })),
});

export function isFollowUpControls(value: unknown): value is FollowUpControls {
  try {
    snapshot(value);
    return true;
  } catch {
    return false;
  }
}

export function decodeFollowUpControlsResponse(value: unknown): FollowUpControls {
  if (!isFollowUpControls(value)) throw new Error("Invalid proactivity response.");
  return value;
}

const change = variant({
  attention: fields({ kind: oneOf("attention"), revision: count, attention }),
  sources: fields({ kind: oneOf("sources"), revision: count, mailboxes, calendars }),
  clear: fields({
    kind: oneOf("clear"),
    ids: list(identifier, FOLLOW_UP_LIMITS.items),
    action: oneOf(...CLEAR_ACTIONS),
  }),
  restore: fields({ kind: oneOf("restore"), at: instant }),
});

export const FOLLOW_UP_CONTROLS_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [FOLLOW_UP_CONTROLS_ROUTES.list, adminRoute(empty, snapshot)],
  [
    FOLLOW_UP_CONTROLS_ROUTES.change,
    adminRoute((value) => {
      if (!isFollowUpControlsChange(value)) throw new Error("Invalid proactivity change.");
      return change(value);
    }, snapshot),
  ],
]);
