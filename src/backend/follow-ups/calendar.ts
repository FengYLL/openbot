import { randomUUID } from "node:crypto";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import type { FollowUpCalendarIssue } from "@openbot/contracts/team-protocol/follow-up-controls-v1";
import { FOLLOW_UP_LIMITS, FOLLOW_UP_TOPICS, type FollowUpItem } from "@openbot/contracts/team-protocol/follow-ups-v1";
import { sourceText } from "@openbot/i18n/source";
import { followUpInstant } from "@openbot/team-client/follow-ups";
import { DAY, HOUR, iso } from "./policy";
import { itemCapacity, safeItem } from "./review";
import type { FollowUpCalendar, FollowUpEntry, FollowUpState } from "./store";

export const CALENDAR_WINDOW = 2 * DAY;
const CALENDAR_INTERVAL = 2 * HOUR;
const EVENT_LIMIT = 10;
const PEOPLE_LIMIT = 3;
const MEETING_TOPICS = FOLLOW_UP_TOPICS.filter((topic) => topic !== "idea");

export type CalendarKind = "google" | "outlook";

export interface CalendarEvent {
  id: string;
  title: string;
  startAt: string;
  people: readonly string[];
}

export type CalendarCheck = { kind: "events"; events: readonly CalendarEvent[] } | { kind: "access" };

const field = (value: unknown, key: string) => (isDynamicRecord(value) ? value[key] : undefined);
const textField = (value: unknown, key: string) => {
  const found = field(value, key);
  return isString(found) ? found.trim() : "";
};
const listField = (value: unknown, key: string): unknown[] => {
  const found = field(value, key);
  return Array.isArray(found) ? found : [];
};

function eventStart(start: unknown): string | null {
  const value = textField(start, "dateTime");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u.test(value)) return null;
  const zone = textField(start, "timeZone") || "UTC";
  const offset = /(?:Z|[+-]\d{2}:?\d{2})$/iu.test(value);
  if (!offset && zone !== "UTC") return followUpInstant(value.slice(0, 16), zone);
  const at = Date.parse(offset ? value : `${value.slice(0, 19)}Z`);
  return Number.isFinite(at) ? iso(at) : null;
}

function googlePeople(event: unknown): string[] | null {
  const attendees = listField(event, "attendees").filter((person) => field(person, "resource") !== true);
  if (attendees.some((person) => field(person, "self") === true && textField(person, "responseStatus") === "declined"))
    return null;
  return attendees
    .filter((person) => field(person, "self") !== true)
    .map((person) => textField(person, "displayName") || textField(person, "email"));
}

function googleEvent(event: unknown): CalendarEvent | null {
  const kind = textField(event, "eventType").toUpperCase();
  if (
    textField(event, "status").toLowerCase() === "cancelled" ||
    ["private", "confidential"].includes(textField(event, "visibility").toLowerCase()) ||
    ["OUT_OF_OFFICE", "FOCUS_TIME", "WORKING_LOCATION", "BIRTHDAY"].includes(kind)
  )
    return null;
  return calendarEvent(event, textField(event, "summary"), googlePeople(event));
}

const outlookName = (address: string) => address.replace(/\s*<[^>]*>$/u, "").trim();

function outlookPeople(event: unknown): string[] | null {
  const response = textField(event, "responseStatus");
  if (response === "declined") return null;
  const attendees = listField(event, "attendees")
    .filter((person) => textField(person, "type") !== "resource")
    .map((person) => outlookName(textField(person, "address")));
  const organizer = outlookName(textField(event, "organizer"));
  if (response === "organizer") return attendees.filter((name) => name !== organizer);
  return attendees.length ? [organizer] : [];
}

function outlookEvent(event: unknown): CalendarEvent | null {
  const sensitivity = textField(event, "sensitivity");
  if (
    field(event, "isCancelled") === true ||
    field(event, "isAllDay") === true ||
    !["", "normal", "personal"].includes(sensitivity)
  )
    return null;
  return calendarEvent(event, textField(event, "subject"), outlookPeople(event));
}

function calendarEvent(event: unknown, title: string, names: readonly string[] | null): CalendarEvent | null {
  const id = textField(event, "id");
  const startAt = eventStart(field(event, "start"));
  const people = [...new Set(names?.filter(Boolean))];
  return id && startAt && people.length ? { id, title, startAt, people } : null;
}

export function calendarEvents(kind: CalendarKind, payload: unknown): CalendarEvent[] | null {
  if (!isDynamicRecord(payload)) return null;
  if (payload.events !== undefined && !Array.isArray(payload.events)) return null;
  const read = kind === "google" ? googleEvent : outlookEvent;
  return listField(payload, "events").flatMap((event) => read(event) ?? []);
}

export function calendarArguments(kind: CalendarKind, from: number, to: number) {
  return kind === "google"
    ? {
        startTime: iso(from).slice(0, 19),
        endTime: iso(to).slice(0, 19),
        timeZone: "UTC",
        pageSize: 50,
        orderBy: "startTime",
      }
    : { startDateTime: iso(from), endDateTime: iso(to), timeZone: "UTC", top: 50 };
}

export function checkCalendarsNow(state: FollowUpState, now: number): FollowUpState {
  if (!state.calendars?.length) return state;
  return { ...state, calendars: state.calendars.map((calendar) => ({ ...calendar, nextCheck: iso(now) })) };
}

export function deferCalendar(
  state: FollowUpState,
  calendarId: string,
  now: number,
  issue: FollowUpCalendarIssue | null,
): FollowUpState {
  return {
    ...state,
    calendars: state.calendars?.map((calendar) =>
      calendar.calendarId === calendarId ? { ...calendar, issue, nextCheck: iso(now + CALENDAR_INTERVAL) } : calendar,
    ),
  };
}

const withoutLinks = (text: string) =>
  text
    .replace(/(?:https?:\/\/|www\.)\S+/giu, " ")
    .replace(/\s+/gu, " ")
    .trim();

export function applyCalendar(
  state: FollowUpState,
  calendar: FollowUpCalendar,
  found: readonly CalendarEvent[],
  now: number,
  redact: (text: string) => string,
): FollowUpState {
  const { calendarId, agentId, providerKey } = calendar;
  const topic = MEETING_TOPICS.find((value) => state.settings.topics.includes(value));
  const events = topic
    ? [...found]
        .filter((event) => Date.parse(event.startAt) > now && Date.parse(event.startAt) <= now + CALENDAR_WINDOW)
        .sort((a, b) => a.startAt.localeCompare(b.startAt))
        .slice(0, EVENT_LIMIT)
    : [];
  const known = new Set<string>();
  const items = state.items.flatMap((entry): FollowUpEntry[] => {
    if (entry.calendar?.calendarId !== calendarId) return [entry];
    known.add(entry.calendar.eventId);
    const { item } = entry;
    if (item.state !== "open") {
      const startAt = found.find(({ id }) => id === entry.calendar?.eventId)?.startAt;
      return [startAt && startAt !== item.dueAt ? { ...entry, item: { ...item, dueAt: startAt } } : entry];
    }
    const event = events.find(({ id }) => id === entry.calendar?.eventId);
    if (!event || !topic) return topic && item.dueAt && Date.parse(item.dueAt) <= now ? [entry] : [];
    const next = meeting(event, item, topic);
    if (next.title === item.title && next.reason === item.reason && next.dueAt === item.dueAt && topic === item.topic)
      return [entry];
    return [
      {
        ...entry,
        providerKey,
        item: { ...next, updatedAt: iso(Math.max(now, Date.parse(item.updatedAt) + 1)) },
        notified: entry.notified && next.dueAt === item.dueAt,
      },
    ];
  });
  const added = events.filter((event) => topic && !known.has(event.id));
  const capacity = itemCapacity(state);
  const excess = Math.max(0, items.length + added.length - capacity);
  const closed = items.filter((entry) => entry.item.state !== "open" && !entry.calendar);
  const evicted = new Set(closed.slice(Math.max(0, closed.length - excess)));
  const kept = items.filter((entry) => !evicted.has(entry));
  const room = Math.max(0, capacity - kept.length);
  const entries = added.slice(0, room).flatMap((event): FollowUpEntry[] =>
    topic
      ? [
          {
            providerKey,
            item: meeting(event, undefined, topic),
            calendar: { calendarId, eventId: event.id },
            mail: null,
            notified: false,
            edited: false,
            verifyAt: null,
          },
        ]
      : [],
  );
  return deferCalendar({ ...state, items: [...entries, ...kept], lastCheckedAt: iso(now) }, calendarId, now, null);

  function meeting(event: CalendarEvent, previous: FollowUpItem | undefined, topic: FollowUpItem["topic"]) {
    const snoozedUntil = previous?.snoozedUntil ?? null;
    const missesStart = previous?.dueAt !== event.startAt && !!snoozedUntil && snoozedUntil >= event.startAt;
    const people = withoutLinks(event.people.slice(0, PEOPLE_LIMIT).join(", ")).slice(0, 200) || "•••";
    const title = (withoutLinks(event.title) || people).slice(0, FOLLOW_UP_LIMITS.title);
    return safeItem(
      {
        id: previous?.id ?? randomUUID(),
        agentId,
        topic,
        source: "email",
        messageId: null,
        title,
        reason: sourceText("status.agent.followUpsMeetingReason", { people }),
        evidence: title,
        draft: null,
        dueAt: event.startAt,
        snoozedUntil: missesStart ? null : snoozedUntil,
        state: "open",
        pinned: false,
        updatedAt: previous?.updatedAt ?? iso(now),
        sourceAt: previous?.sourceAt ?? iso(now),
      },
      redact,
    );
  }
}
