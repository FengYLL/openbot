import type { FollowUpPreferences } from "@openbot/contracts/follow-up-preferences";
import {
  type AttentionLevel,
  decodeFollowUpControlsResponse,
  type FOLLOW_UP_CONTROLS_CAPABILITY,
  FOLLOW_UP_CONTROLS_ROUTES,
  type FollowUpCalendarEvent,
  type FollowUpCalendarIssue,
  type FollowUpClearAction,
  type FollowUpControls,
  type FollowUpControlsChange,
} from "@openbot/contracts/team-protocol/follow-up-controls-v1";
import {
  decodeFollowUpsResponse,
  FOLLOW_UP_LIMITS,
  FOLLOW_UP_ROUTES,
  FOLLOW_UP_TOPICS,
  type FOLLOW_UPS_CAPABILITY,
  type FollowUpChange,
  type FollowUpInclusion,
  type FollowUpItem,
  type FollowUpServerStatus,
  type FollowUpSettings,
  type FollowUpSnapshot,
  type FollowUpTopic,
  isFollowUpDay,
  isFollowUpServerStatus,
  isFollowUpStatus,
} from "@openbot/contracts/team-protocol/follow-ups-v1";
import type { ServerAppearance } from "@openbot/contracts/team-protocol/host-appearance-v1";
import {
  type ASSISTANCE_CAPABILITY,
  ASSISTANCE_ROUTES,
  type AssistanceChange,
  type AssistanceIssue,
  type AssistanceSettings,
  type AssistanceSnapshot,
  type ContactFrequency,
  decodeAssistanceResponse,
  isAssistanceSettings,
  type OfferKind,
  reserveBlocksReview,
} from "@openbot/contracts/team-protocol/proactive-assistance-v1";
import { decodeTeamProtocolV2Json } from "@openbot/contracts/team-protocol/v2";
import type { AppFormat, AppMessages, Translate } from "@openbot/i18n";
import { routineOnceInstant } from "./routine-schedule";
import type { TeamApiRequest } from "./team-api-requests";

export function requestFollowUpStatus(
  request: TeamApiRequest,
  preferences: FollowUpPreferences | null = null,
): Promise<boolean> {
  return request(
    "POST",
    FOLLOW_UP_ROUTES.status,
    (value) => {
      if (!isFollowUpStatus(value)) throw new Error("Invalid follow-up status.");
      return value.ready;
    },
    decodeTeamProtocolV2Json({ preferences }),
  );
}

export function requestFollowUpServer(
  request: TeamApiRequest,
  change: FollowUpInclusion | null = null,
): Promise<FollowUpServerStatus> {
  return request(
    "POST",
    FOLLOW_UP_ROUTES.server,
    (value) => {
      if (!isFollowUpServerStatus(value)) throw new Error("Invalid follow-up server status.");
      return value;
    },
    decodeTeamProtocolV2Json({ change }),
  );
}

export function requestFollowUps(request: TeamApiRequest, change?: FollowUpChange): Promise<FollowUpSnapshot> {
  const route = change ? FOLLOW_UP_ROUTES.change : FOLLOW_UP_ROUTES.list;
  return request("POST", route, decodeFollowUpsResponse, decodeTeamProtocolV2Json(change ?? {}));
}

export function requestAssistance(request: TeamApiRequest, change?: AssistanceChange): Promise<AssistanceSnapshot> {
  const route = change ? ASSISTANCE_ROUTES.change : ASSISTANCE_ROUTES.list;
  return request("POST", route, decodeAssistanceResponse, decodeTeamProtocolV2Json(change ?? {}));
}

export function requestFollowUpControls(
  request: TeamApiRequest,
  change?: FollowUpControlsChange,
): Promise<FollowUpControls> {
  const route = change ? FOLLOW_UP_CONTROLS_ROUTES.change : FOLLOW_UP_CONTROLS_ROUTES.list;
  return request("POST", route, decodeFollowUpControlsResponse, decodeTeamProtocolV2Json(change ?? {}));
}

export type FollowUpCapability =
  | typeof FOLLOW_UPS_CAPABILITY
  | typeof ASSISTANCE_CAPABILITY
  | typeof FOLLOW_UP_CONTROLS_CAPABILITY;

export type FollowUpView = "today" | "following" | "history";
export type SnoozeChoice = "hour" | "tomorrow" | "week";

export function followUpCheckBackAt(item: FollowUpItem): number | null {
  if (
    item.state !== "open" ||
    item.pinned ||
    item.dueAt ||
    item.snoozedUntil ||
    item.topic === "idea" ||
    item.source !== "chat"
  )
    return null;
  return Date.parse(item.updatedAt) + 7 * 86_400_000;
}

export function followUpCheckBack(item: FollowUpItem, now = Date.now()): boolean {
  const time = followUpCheckBackAt(item);
  return time !== null && time <= now && now < time + 86_400_000;
}

export function followUpRank(item: FollowUpItem, now: number, day: string) {
  if (item.state !== "open" || (item.snoozedUntil && Date.parse(item.snoozedUntil) > now)) return 0;
  if (item.pinned) return 9;
  const returned = item.resumedAt && now - Date.parse(item.resumedAt) < 86_400_000 ? 6 : 0;
  if (item.dueAt) {
    if (item.dueAt.length === 10) {
      const days = (Date.parse(item.dueAt) - Date.parse(day)) / 86_400_000;
      if (days === 0) return 6;
      if (days === 1) return Math.max(returned, 5);
      return Math.max(returned, days < 0 && days >= -7 ? 4 : 0);
    }
    const left = Date.parse(item.dueAt) - now;
    if (left > 86_400_000) return returned;
    if (left > 0) return left <= 4 * 3_600_000 ? 8 : 7;
    if (returned) return returned;
    if (left >= -86_400_000) return 5;
    return left > -7 * 86_400_000 ? 4 : 0;
  }
  if (returned) return returned;
  if (now - Date.parse(item.updatedAt) >= 2 * 86_400_000 && !followUpCheckBack(item, now)) return 0;
  if (item.source === "github") return 6;
  if (item.topic === "idea") return 1;
  return item.topic === "goal" ? 2 : 3;
}

export function followUpOrderAt(item: FollowUpItem, timezone: string): number {
  const date = item.snoozedUntil ?? item.dueAt;
  if (!date) return Number.POSITIVE_INFINITY;
  if (date.length !== 10) return Date.parse(date);
  return routineOnceInstant({ kind: "once", date, time: "00:00" }, timezone).getTime();
}

function followUpItems(snapshot: FollowUpSnapshot, view: FollowUpView): FollowUpItem[] {
  if (view === "today") return snapshot.today.flatMap((id) => snapshot.items.find((item) => item.id === id) ?? []);
  return snapshot.items.filter((item) => (view === "history" ? item.state !== "open" : item.state === "open"));
}

export function followUpLocalDate(instant: string, timezone: string): string {
  if (instant.length === 10) return instant;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(instant));
  const read = (key: string) => parts.find((part) => part.type === key)?.value;
  return `${read("year")}-${read("month")}-${read("day")}T${read("hour")}:${read("minute")}`;
}

export function followUpInstant(value: string, timezone: string): string | null {
  if (value.length === 10) return isFollowUpDay(value) ? value : null;
  if (!isFollowUpDay(value.slice(0, 10)) || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  try {
    const instant = routineOnceInstant(
      { kind: "once", date: value.slice(0, 10), time: value.slice(11) },
      timezone,
    ).toISOString();
    return followUpLocalDate(instant, timezone) === value ? instant : null;
  } catch {
    return null;
  }
}

function followUpDeadline(instant: string, timezone: string, now: number) {
  const localDay = followUpLocalDate(new Date(now).toISOString(), timezone).slice(0, 10);
  const day = followUpLocalDate(instant, timezone).slice(0, 10);
  if (instant.length === 10 ? day < localDay : Date.parse(instant) < now) return "overdue";
  if (day === localDay) return "today";
  if (Date.parse(day) - Date.parse(localDay) === 86_400_000) return "tomorrow";
  return "later";
}

type FollowUpTranslate = Translate<
  Pick<AppMessages, Extract<keyof AppMessages, `followUps.${string}` | "error.agent.followUpsRead">>
>;

export function followUpDueText(
  instant: string,
  timezone: string,
  t: FollowUpTranslate,
  format: AppFormat,
  now = Date.now(),
) {
  return dueText(instant, timezone, t, format, now, false);
}

export function followUpTopicTime(row: FollowUpListRow, t: FollowUpTranslate, format: AppFormat, now = Date.now()) {
  const { dueAt } = row.item;
  return dueAt ? dueText(dueAt, row.snapshot.settings.timezone, t, format, now, true) : null;
}

function dueText(
  instant: string,
  timezone: string,
  t: FollowUpTranslate,
  format: AppFormat,
  now: number,
  compact: boolean,
) {
  const relative = followUpDeadline(instant, timezone, now);
  const at = new Date(instant);
  if (relative === "today" || relative === "tomorrow") {
    const day = compact
      ? t(relative === "today" ? "followUps.today" : "followUps.tomorrow")
      : t(relative === "today" ? "followUps.dueToday" : "followUps.dueTomorrow");
    if (instant.length === 10) return day;
    const time = format.date(at, { timeZone: timezone, hour: "numeric", minute: "2-digit" });
    return compact ? `${day}, ${time}` : `${day} · ${time}`;
  }
  const time = format.date(at, followUpDateFormat(instant, timezone));
  return t(relative === "overdue" ? "followUps.overdue" : "followUps.due", { time });
}

export function followUpMeetingTime(
  instant: string,
  timezone: string,
  t: FollowUpTranslate,
  format: AppFormat,
  now = Date.now(),
) {
  const relative = followUpDeadline(instant, timezone, now);
  return relative === "today" || relative === "tomorrow"
    ? dueText(instant, timezone, t, format, now, true)
    : format.date(new Date(instant), followUpDateFormat(instant, timezone));
}

export function followUpSnoozeText(
  until: string,
  timezone: string,
  t: FollowUpTranslate,
  format: AppFormat,
  now = Date.now(),
) {
  const options: Intl.DateTimeFormatOptions =
    followUpDeadline(until, timezone, now) === "today"
      ? { timeZone: timezone, hour: "numeric", minute: "2-digit" }
      : followUpDateFormat(until, timezone);
  return t("followUps.snoozed", { time: format.date(new Date(until), options) });
}

export function followUpDateFormat(instant: string, timezone: string): Intl.DateTimeFormatOptions {
  return instant.length === 10
    ? { timeZone: "UTC", month: "short", day: "numeric" }
    : { timeZone: timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
}

export function snoozeUntil(settings: FollowUpSettings, choice: SnoozeChoice, now = new Date()): string {
  if (choice === "hour") return new Date(now.getTime() + 3_600_000).toISOString();
  const day = followUpLocalDate(now.toISOString(), settings.timezone).slice(0, 10);
  const date = new Date(Date.parse(day) + (choice === "week" ? 7 : 1) * 86_400_000).toISOString().slice(0, 10);
  return routineOnceInstant(
    { kind: "once", date, time: `${String(settings.startHour).padStart(2, "0")}:00` },
    settings.timezone,
  ).toISOString();
}

export const topicLabel = {
  commitment: "followUps.commitment",
  waiting: "followUps.waiting",
  goal: "followUps.goal",
  idea: "followUps.idea",
} as const satisfies Record<FollowUpTopic, string>;

export const topicDescription = {
  commitment: "followUps.commitmentDetail",
  waiting: "followUps.waitingDetail",
  goal: "followUps.goalDetail",
  idea: "followUps.ideaDetail",
} as const satisfies Record<FollowUpTopic, keyof AppMessages>;

export function followUpDescription(preferences: FollowUpPreferences) {
  if (!preferences.enabled) return "followUps.paused";
  return preferences.alerts && preferences.topics.some((topic) => topic !== "idea")
    ? "followUps.intro"
    : "followUps.silent";
}

export function withFollowUpTopic(
  preferences: FollowUpPreferences,
  topic: FollowUpTopic,
  checked: boolean,
): FollowUpPreferences {
  const topics = FOLLOW_UP_TOPICS.filter((candidate) =>
    candidate === topic ? checked : preferences.enabled && preferences.topics.includes(candidate),
  );
  return { ...preferences, enabled: topics.length > 0, topics: topics.length ? topics : preferences.topics };
}

export const issueLabel = {
  provider: "followUps.provider",
  budget: "followUps.budget",
  capacity: "followUps.capacity",
  mail: "followUps.mailIssue",
  github: "followUps.gitIssue",
} as const;

export const followUpViews = ["today", "following", "history"] as const;
export const viewLabel = {
  today: "followUps.today",
  following: "followUps.following",
  history: "followUps.history",
} as const;
export const snoozeChoices = ["hour", "tomorrow", "week"] as const;
export const snoozeLabel = { hour: "followUps.hour", tomorrow: "followUps.tomorrow", week: "followUps.week" } as const;

export function toggleChoice<T>(choices: readonly T[], choice: T): T[] {
  return choices.includes(choice) ? choices.filter((value) => value !== choice) : [...choices, choice];
}

export function followUpMailAgent(settings: FollowUpSettings, agents: readonly { id: string; name: string }[]) {
  const allowed = agents.filter((agent) => settings.agentIds === null || settings.agentIds.includes(agent.id));
  return (
    allowed.find((agent) => agent.id === settings.mailAgentId) ??
    allowed.find((agent) => agent.id === settings.agentIds?.[0]) ??
    allowed[0]
  );
}

export function removeUnusedSources(
  settings: FollowUpSettings,
  agents: readonly { id: string; name: string }[],
): FollowUpSettings {
  const agentId = settings.mailboxId ? followUpMailAgent(settings, agents)?.id : null;
  return { ...settings, mailAgentId: agentId ?? null, mailboxId: agentId ? settings.mailboxId : null };
}

export function removesScope(before: FollowUpSettings, after: FollowUpSettings): boolean {
  return (
    (after.agentIds !== null &&
      (before.agentIds === null || before.agentIds.some((id) => !after.agentIds?.includes(id)))) ||
    (before.github && !after.github) ||
    (!!before.mailboxId && (before.mailboxId !== after.mailboxId || before.mailAgentId !== after.mailAgentId))
  );
}

export interface FollowUpServer {
  id: string;
  name: string;
  online: boolean;
  unavailable?: "signIn" | "update" | "connecting" | "offline" | undefined;
  appearance?: ServerAppearance | null | undefined;
  logoUrl?: string | null | undefined;
}

export interface FollowUpGroup extends FollowUpServer {
  hasAssistance?: boolean | undefined;
  assistance?: AssistanceSnapshot | null | undefined;
  hasControls?: boolean | undefined;
  controls?: FollowUpControls | null | undefined;
  status?: FollowUpServerStatus | null | undefined;
  snapshot: FollowUpSnapshot | null;
  failed: boolean;
}

export function followUpScope(groups: readonly FollowUpGroup[], serverId: string) {
  return serverId ? groups.filter((group) => group.id === serverId) : groups;
}

export interface FollowUpAgentChoice {
  key: string;
  serverId: string;
  serverName: string;
  agentId: string;
  name: string;
}

export function followUpAgentChoices(groups: readonly FollowUpGroup[]): FollowUpAgentChoice[] {
  return groups.flatMap((group) => {
    if (!group.online || group.failed || !group.snapshot) return [];
    const used = new Set([
      ...group.snapshot.items.map((item) => item.agentId),
      ...(group.controls?.events ?? []).map((event) => event.agentId),
    ]);
    return group.snapshot.agents
      .filter((agent) => used.has(agent.id))
      .map((agent) => ({
        key: JSON.stringify([group.id, agent.id]),
        serverId: group.id,
        serverName: group.name,
        agentId: agent.id,
        name: agent.name,
      }));
  });
}

export function followUpAgentScope(
  groups: readonly FollowUpGroup[],
  choice: Pick<FollowUpAgentChoice, "serverId" | "agentId"> | null,
): readonly FollowUpGroup[] {
  if (!choice) return groups;
  const mine = (entry: { agentId: string }) => entry.agentId === choice.agentId;
  return groups
    .filter((group) => group.id === choice.serverId)
    .map((group) => ({
      ...group,
      snapshot: group.snapshot && {
        ...group.snapshot,
        items: group.snapshot.items.filter(mine),
        watches: [],
        unwatched: [],
      },
      controls: group.controls && { ...group.controls, events: group.controls.events.filter(mine) },
      assistance:
        group.assistance?.settings.agentId === choice.agentId
          ? group.assistance
          : group.assistance && { ...group.assistance, offers: [] },
    }));
}

export interface FollowUpClearBatch {
  serverId: string;
  ids: string[];
}

function isOldFollowUp(item: FollowUpItem, timezone: string, now: number) {
  if (item.pinned || item.snoozedUntil) return false;
  if (!item.dueAt) return now - Date.parse(item.updatedAt) > 7 * 86_400_000;
  const end = followUpOrderAt(item, timezone) + (item.dueAt.length === 10 ? 86_400_000 : 0);
  return now - end > 86_400_000;
}

function upcomingEvents({ snapshot, controls }: FollowUpGroup, now: number) {
  if (!snapshot?.included || !controls) return [];
  return controls.events.filter((event) => event.state === "open" && Date.parse(event.startAt) > now);
}

export function followUpClearBatches(
  groups: readonly FollowUpGroup[],
  scope: "old" | "all",
  now = Date.now(),
): FollowUpClearBatch[] {
  return groups.flatMap((group) => {
    const { snapshot, controls } = group;
    if (!group.online || group.failed || !snapshot || !controls) return [];
    const ids = [
      ...snapshot.items
        .filter(
          (item) => item.state === "open" && (scope === "all" || isOldFollowUp(item, snapshot.settings.timezone, now)),
        )
        .map((item) => item.id),
      ...(scope === "all" ? upcomingEvents(group, now) : []).map((event) => event.id),
    ].slice(0, FOLLOW_UP_LIMITS.items);
    return ids.length ? [{ serverId: group.id, ids }] : [];
  });
}

export const followUpClearCount = (batches: readonly FollowUpClearBatch[]) =>
  batches.reduce((total, batch) => total + batch.ids.length, 0);

export function followUpClearChange(batch: FollowUpClearBatch, action: FollowUpClearAction): FollowUpControlsChange {
  return { kind: "clear", ids: batch.ids, action };
}

export interface FollowUpEventRow {
  key: string;
  serverId: string;
  serverName: string;
  timezone: string;
  agentName: string | undefined;
  event: FollowUpCalendarEvent;
}

export function followUpEventRows(groups: readonly FollowUpGroup[], now = Date.now()): FollowUpEventRow[] {
  return groups
    .flatMap((group) => {
      const { snapshot } = group;
      if (!group.online || group.failed || !snapshot) return [];
      return upcomingEvents(group, now).map((event) => ({
        key: JSON.stringify([group.id, event.id]),
        serverId: group.id,
        serverName: group.name,
        timezone: snapshot.settings.timezone,
        agentName: snapshot.agents.find((agent) => agent.id === event.agentId)?.name,
        event,
      }));
    })
    .sort((a, b) => a.event.startAt.localeCompare(b.event.startAt));
}

export function followUpEventMove(groups: readonly FollowUpGroup[], move: FollowUpMove | null) {
  if (!move || move.state === "snoozed") return null;
  const group = groups.find((entry) => entry.id === move.serverId && entry.online && !entry.failed);
  const event = group?.controls?.events.find((entry) => entry.id === move.id && entry.state === move.state);
  if (!event) return null;
  return {
    event,
    serverId: move.serverId,
    reverse: { kind: "item", id: event.id, action: "reopen" } satisfies FollowUpChange,
  };
}

export function followUpCleared(groups: readonly FollowUpGroup[], now = Date.now()) {
  const servers = groups.flatMap((group) => {
    const cleared = group.online && !group.failed ? group.controls?.cleared : null;
    return cleared && now - Date.parse(cleared.at) < 3_600_000
      ? [
          {
            serverId: group.id,
            change: { kind: "restore", at: cleared.at } satisfies FollowUpControlsChange,
            count: cleared.count,
          },
        ]
      : [];
  });
  return servers.length ? { servers, count: servers.reduce((total, server) => total + server.count, 0) } : null;
}

export const attentionLabel = {
  off: "followUps.attentionOff",
  low: "followUps.attentionLow",
  normal: "followUps.normal",
  high: "followUps.attentionHigh",
} as const satisfies Record<AttentionLevel, keyof AppMessages>;

export const attentionDetail = {
  off: "followUps.attentionOffDetail",
  low: "followUps.attentionLowDetail",
  normal: "followUps.attentionNormalDetail",
  high: "followUps.attentionHighDetail",
} as const satisfies Record<AttentionLevel, keyof AppMessages>;

export const calendarIssueLabel = {
  connection: "followUps.calendarIssue",
  access: "followUps.calendarAccess",
} as const satisfies Record<FollowUpCalendarIssue, keyof AppMessages>;

export type FollowUpSourceDraft = Pick<FollowUpControls, "mailboxes" | "calendars">;

export function sourceDraftFor(
  draft: FollowUpSourceDraft,
  settings: Pick<FollowUpSettings, "agentIds">,
): FollowUpSourceDraft {
  const allowed = ({ agentId }: { agentId: string }) =>
    settings.agentIds === null || settings.agentIds.includes(agentId);
  return { mailboxes: draft.mailboxes.filter(allowed), calendars: draft.calendars.filter(allowed) };
}

export function sourceAgents<T extends { id: string }>(
  agentIds: readonly string[] | null | undefined,
  agents: readonly T[],
  chosenId?: string,
): readonly T[] {
  return agentIds ? agents.filter(({ id }) => id === chosenId || agentIds.includes(id)) : agents;
}

export function settingsWithSources(settings: FollowUpSettings, draft: FollowUpSourceDraft): FollowUpSettings {
  const { mailboxes } = sourceDraftFor(draft, settings);
  const first = mailboxes.find((source) => source.mailboxId === settings.mailboxId) ?? mailboxes[0];
  return { ...settings, mailboxId: first?.mailboxId ?? null, mailAgentId: first?.agentId ?? null };
}

export function sourcesChanged(before: FollowUpSourceDraft, after: FollowUpSourceDraft): boolean {
  const key = (draft: FollowUpSourceDraft) =>
    JSON.stringify([
      draft.mailboxes.map(({ mailboxId, agentId }) => [mailboxId, agentId]).sort(),
      draft.calendars.map(({ calendarId, agentId }) => [calendarId, agentId]).sort(),
    ]);
  return key(before) !== key(after);
}

export function sourcesToSave(
  controls: FollowUpControls,
  draft: FollowUpSourceDraft,
  before: FollowUpSettings,
  after: FollowUpSettings,
): FollowUpSourceDraft | undefined {
  const next = sourceDraftFor(draft, after);
  const mailMoved = before.mailboxId !== after.mailboxId || before.mailAgentId !== after.mailAgentId;
  return mailMoved || sourcesChanged(controls, next) ? next : undefined;
}

export function removesSources(before: FollowUpSourceDraft, after: FollowUpSourceDraft): boolean {
  return (
    before.mailboxes.some(
      (source) =>
        !after.mailboxes.some((next) => next.mailboxId === source.mailboxId && next.agentId === source.agentId),
    ) ||
    before.calendars.some(
      (source) =>
        !after.calendars.some((next) => next.calendarId === source.calendarId && next.agentId === source.agentId),
    )
  );
}

export type PrimaryAgentChoice =
  | { kind: "change"; change: AssistanceChange }
  | { kind: "current" }
  | { kind: "review" };

export function primaryAgentChoice(snapshot: AssistanceSnapshot, agentId: string): PrimaryAgentChoice {
  if (snapshot.settings.agentId === agentId) return { kind: "current" };
  const choice = snapshot.choices.find((entry) => entry.agentId === agentId);
  if (!choice?.priced) return { kind: "review" };
  return {
    kind: "change",
    change: {
      kind: "settings",
      revision: snapshot.revision,
      settings: {
        ...snapshot.settings,
        ...primarySelection(snapshot, choice.selection),
        contact: snapshot.settings.contact,
      },
    },
  };
}

export function primaryAgentUndo(
  before: AssistanceSnapshot,
  latest: AssistanceSnapshot,
  chosenId: string,
): AssistanceChange | null {
  if (latest.settings.agentId !== chosenId) return null;
  const { agentId, selection, allowUnpriced, contact } = before.settings;
  return {
    kind: "settings",
    revision: latest.revision,
    settings: { ...latest.settings, agentId, selection, allowUnpriced, contact },
  };
}

export interface FollowUpListRow {
  key: string;
  serverId: string;
  serverName: string;
  snapshot: FollowUpSnapshot;
  item: FollowUpItem;
}

export interface FollowUpMove {
  serverId: string;
  id: string;
  state: "done" | "dismissed" | "snoozed";
}

export function followUpMove(serverId: string, command: FollowUpChange): FollowUpMove | null {
  if (command.kind === "snooze") return { serverId, id: command.id, state: "snoozed" };
  if (command.kind !== "item" || (command.action !== "done" && command.action !== "dismiss")) return null;
  return { serverId, id: command.id, state: command.action === "done" ? "done" : "dismissed" };
}

export function movedFollowUp(groups: readonly FollowUpGroup[], move: FollowUpMove | null, view: FollowUpView) {
  if (!move || view === "history" || (move.state === "snoozed" && view !== "today")) return null;
  const server = groups.find((group) => group.id === move.serverId && group.online && !group.failed);
  const item = server?.snapshot?.items.find((value) => value.id === move.id);
  if (!item || (move.state === "snoozed" ? !item.snoozedUntil || item.state !== "open" : item.state !== move.state))
    return null;
  const action = move.state === "snoozed" ? "unsnooze" : "reopen";
  return {
    item,
    serverId: move.serverId,
    reverse: { kind: "item", id: item.id, action } satisfies FollowUpChange,
  };
}

export function followUpRows(
  groups: readonly FollowUpGroup[],
  view: FollowUpView,
  now = Date.now(),
): FollowUpListRow[] {
  const rows = groups.flatMap((group) => {
    const snapshot = group.snapshot;
    if (!group.online || group.failed || !snapshot || (view === "today" && !snapshot.included)) return [];
    const day = followUpLocalDate(new Date(now).toISOString(), snapshot.settings.timezone).slice(0, 10);
    return followUpItems(snapshot, view).map((item, position) => ({
      position,
      key: JSON.stringify([group.id, item.id]),
      serverId: group.id,
      serverName: group.name,
      item,
      snapshot,
      score: view === "today" ? followUpRank(item, now, day) : 0,
      order: view === "history" ? 0 : followUpOrderAt(item, snapshot.settings.timezone),
    }));
  });
  rows.sort((a, b) => {
    const recent = b.item.updatedAt.localeCompare(a.item.updatedAt);
    if (view === "history") return recent;
    return (
      b.score - a.score ||
      Number(!!a.item.snoozedUntil) - Number(!!b.item.snoozedUntil) ||
      Number(b.item.pinned) - Number(a.item.pinned) ||
      a.order - b.order ||
      (view === "today" && !a.item.dueAt && !a.item.pinned ? a.position - b.position : 0) ||
      recent ||
      a.key.localeCompare(b.key)
    );
  });
  return view === "today" ? rows.slice(0, 3) : rows;
}

function connectedSnapshots(groups: readonly FollowUpGroup[]) {
  return groups.flatMap((server) => (server.online && !server.failed && server.snapshot ? [server.snapshot] : []));
}

export function followUpTopics(groups: readonly FollowUpGroup[], preferences: FollowUpPreferences, now = Date.now()) {
  const previews: Partial<Record<FollowUpTopic, FollowUpListRow>> = {};
  const open = followUpRows(groups, "following", now);
  const today = followUpRows(groups, "today", now);
  for (const row of [...today, ...open]) {
    const { item, snapshot } = row;
    if (!snapshot.included || item.state !== "open" || item.snoozedUntil || !preferences.topics.includes(item.topic))
      continue;
    previews[item.topic] ??= row;
  }
  const snapshots = connectedSnapshots(groups);
  const views: FollowUpView[] = [];
  if (today.some(({ item }) => item.pinned)) views.push("today");
  if (
    open.length > Object.keys(previews).length ||
    snapshots.some((snapshot) => snapshot.watches.length || snapshot.unwatched.length)
  )
    views.push("following");
  if (snapshots.some((snapshot) => snapshot.items.some((item) => item.state !== "open"))) views.push("history");
  return { previews, views, count: open.length };
}

export function followUpCoverage(
  groups: readonly Pick<FollowUpGroup, "online" | "status" | "failed">[],
  t: FollowUpTranslate,
  format: AppFormat,
) {
  if (!groups.length || groups.some((server) => server.online && !server.failed && !server.status)) return null;
  const included = groups.filter((server) => server.online && !server.failed && server.status?.included).length;
  return t("followUps.serverCount", { included: format.number(included), total: format.number(groups.length) });
}

export function followUpMailboxes(snapshot: FollowUpSnapshot, t: FollowUpTranslate, format: AppFormat) {
  const boxes = snapshot.mailboxes;
  return boxes.map(({ id, address }) => {
    const masked =
      !address.trim() ||
      /\[redacted[^\]]*\]/iu.test(address) ||
      boxes.some((box) => box.id !== id && box.address === address);
    if (!masked) return { id, name: address };
    const position =
      boxes
        .map((box) => box.id)
        .sort()
        .indexOf(id) + 1;
    return { id, name: `${t("followUps.mailbox")} ${format.number(position)}` };
  });
}

export function unavailableReason(server: Pick<FollowUpServer, "unavailable">) {
  if (server.unavailable === "signIn") return "followUps.signIn";
  if (server.unavailable === "update") return "followUps.updateServer";
  if (server.unavailable === "connecting") return "common.connecting";
  return "followUps.serverOffline";
}

export function followUpControlsServer(group: FollowUpGroup): FollowUpGroup {
  return group.online && !group.hasControls ? { ...group, online: false, unavailable: "update" } : group;
}

export function followUpSourceStatus(group: FollowUpGroup, t: FollowUpTranslate, format: AppFormat, now = Date.now()) {
  const { snapshot, assistance } = group;
  if (!snapshot || group.failed || !group.online) return null;
  if (!snapshot.included || !snapshot.settings.enabled) return t("followUps.paused");
  if (snapshot.issue) return t(issueLabel[snapshot.issue]);
  if (assistance?.issue) return t(assistanceIssueLabel[assistance.issue]);
  if (group.hasAssistance && !assistance) return t("error.agent.followUpsRead");
  if (snapshot.reviewing) return t("followUps.reviewing");
  if (snapshot.pending) return t("followUps.pending", { total: format.number(snapshot.pending) });
  const { lastCheckedAt } = snapshot;
  if (!lastCheckedAt) return t("followUps.readyForMessages");
  const checked = Date.parse(lastCheckedAt);
  const minutes = Math.max(0, Math.floor((now - checked) / 60000));
  const lastCheck = () => {
    if (!minutes) return t("followUps.justChecked");
    const time =
      minutes < 1440 && typeof Intl.RelativeTimeFormat === "function"
        ? new Intl.RelativeTimeFormat(format.locale, { numeric: "auto" }).format(
            minutes < 60 ? -minutes : -Math.floor(minutes / 60),
            minutes < 60 ? "minute" : "hour",
          )
        : format.date(checked, followUpDateFormat(lastCheckedAt, snapshot.settings.timezone));
    return t("followUps.checked", { time });
  };
  const last = lastCheck();
  return snapshot.today.length || assistance?.offers.length || minutes >= 1440
    ? last
    : `${last} · ${t("followUps.clear")}`;
}

export function followUpHours(preferences: FollowUpPreferences, format: AppFormat) {
  if (!preferences.enabled || !preferences.alerts) return null;
  const digits = (value: number) => format.number(value, { minimumIntegerDigits: 2 });
  const hour = (value: number) => `${digits(value)}:${digits(0)}`;
  return `${hour(preferences.startHour)} – ${hour(preferences.endHour)}`;
}

export function followUpOverview(groups: readonly FollowUpGroup[], view: FollowUpView, now = Date.now()) {
  const current = followUpRows(groups, view, now);
  const snapshots = connectedSnapshots(groups);
  const open = snapshots.reduce(
    (total, snapshot) => total + snapshot.items.filter((item) => item.state === "open").length,
    0,
  );
  const upcoming =
    view === "today" && !current.length && open > 0
      ? followUpRows(groups, "following", now).find(
          ({ item, snapshot }) =>
            snapshot.included &&
            snapshot.settings.enabled &&
            !item.snoozedUntil &&
            item.dueAt &&
            followUpDeadline(item.dueAt, snapshot.settings.timezone, now) !== "overdue",
        )
      : undefined;
  const rows = upcoming ? [upcoming] : current;
  const hasWatches = snapshots.some((snapshot) => snapshot.watches.length || snapshot.unwatched.length);
  const views = followUpViews.filter((tab) => {
    if (tab === "today" || tab === view) return true;
    if (tab === "history") return snapshots.some((snapshot) => snapshot.items.some((item) => item.state !== "open"));
    return hasWatches || open > (view === "today" ? rows.length : 0);
  });
  const hasContent = rows.length > 0 || (view === "following" && hasWatches);
  return { rows, views, hasContent, title: upcoming ? "followUps.upcoming" : viewLabel[view] } as const;
}

export function followUpSummary(groups: readonly FollowUpGroup[], view: FollowUpView | null = null) {
  const snapshots = connectedSnapshots(groups);
  const last = snapshots
    .flatMap((snapshot) => snapshot.lastCheckedAt ?? [])
    .sort()
    .at(-1);
  const next = snapshots
    .flatMap((snapshot) =>
      snapshot.nextCheckAt &&
      (snapshot.watches.length ||
        snapshot.pending ||
        snapshot.items.some((item) => item.source === "email" && item.state === "open"))
        ? [snapshot.nextCheckAt]
        : [],
    )
    .sort()
    .at(0);
  return {
    active: snapshots.filter((snapshot) => snapshot.settings.enabled).length,
    open: snapshots.some((snapshot) => snapshot.items.some((item) => item.state === "open")),
    loading: groups.some((server) => server.online && !server.failed && !server.snapshot),
    failed: groups.some((server) => server.failed),
    incomplete:
      groups.some((server) => server.failed || !server.online) ||
      snapshots.some((snapshot) => snapshot.settings.enabled && snapshot.issue),
    reviewing: view !== "history" && snapshots.some((snapshot) => snapshot.reviewing),
    pending: view === "history" ? 0 : snapshots.reduce((n, s) => n + s.pending, 0),
    last,
    next,
  };
}

export const assistanceIssueLabel = {
  access: "followUps.modelPause",
  model: "followUps.modelPause",
  provider: "followUps.reviewFailed",
  paused: "followUps.paused",
  capacity: "followUps.capacity",
  pricing: "followUps.spendingPause",
  usage: "followUps.spendingPause",
  limit: "followUps.spendingPause",
  reserve: "followUps.reservePause",
  mail: "followUps.mailIssue",
} as const satisfies Record<AssistanceIssue, keyof AppMessages>;

export const offerLabel = {
  conflict: "followUps.conflict",
  unblocked: "followUps.unblocked",
  nextStep: "followUps.action",
} as const satisfies Record<OfferKind, keyof AppMessages>;

export const frequencyLabel = {
  quiet: "followUps.quiet",
  normal: "followUps.normal",
  active: "followUps.active",
} as const satisfies Record<ContactFrequency, keyof AppMessages>;

export function assistanceDraft(snapshot: AssistanceSnapshot) {
  const { revision, settings } = snapshot;
  return { revision, settings, limit: String(settings.dailyLimitCents ?? "") };
}

export type AssistanceDraft = ReturnType<typeof assistanceDraft>;

export function editedAssistance(snapshot: AssistanceSnapshot, draft: AssistanceDraft): AssistanceDraft | null {
  const initial = assistanceDraft(snapshot);
  return draft.revision === initial.revision &&
    draft.limit === initial.limit &&
    JSON.stringify(draft.settings) === JSON.stringify(initial.settings)
    ? null
    : draft;
}

export function primarySelection(snapshot: AssistanceSnapshot, selection: string): Partial<AssistanceSettings> {
  const choice = snapshot.choices.find((entry) => entry.selection === selection);
  return {
    agentId: choice?.agentId ?? null,
    selection: choice?.selection ?? null,
    allowUnpriced: false,
    contact: false,
  };
}

export function assistanceLimit(value: string) {
  const text = value.trim();
  if (!text) return null;
  const amount = Number(text);
  return /^\d+$/.test(text) && amount >= 1 && amount <= 1_000_000 ? amount : undefined;
}

export function assistanceUpdate(snapshot: AssistanceSnapshot, draft: AssistanceDraft): AssistanceChange | null {
  const { revision, limit } = draft;
  const settings = { ...draft.settings, dailyLimitCents: assistanceLimit(limit) };
  if (revision !== snapshot.revision || !isAssistanceSettings(settings)) return null;
  if (settings.agentId) {
    const choice = snapshot.choices.find(
      (entry) => entry.selection === settings.selection && entry.agentId === settings.agentId,
    );
    if (!choice || (!choice.priced && (!settings.allowUnpriced || settings.dailyLimitCents !== null))) return null;
  }
  return { kind: "settings", settings, revision };
}

export function assistanceCosts(
  usage: Pick<AssistanceSnapshot["usage"], "costMicros" | "reservedMicros" | "unknown">,
  t: FollowUpTranslate,
  format: AppFormat,
) {
  const amount = (micros: number) => format.currencyUsd(micros / 1_000_000, { maximumFractionDigits: 6 });
  const result = [t("followUps.cost", { cost: amount(usage.costMicros), held: amount(usage.reservedMicros) })];
  if (usage.unknown) result.push(t("followUps.unknown", { count: format.number(usage.unknown) }));
  return result;
}

export function assistanceStatus(
  snapshot: AssistanceSnapshot,
  timezone: string,
  t: FollowUpTranslate,
  format: AppFormat,
  settings = snapshot.settings,
  showTimes = true,
) {
  const { issue, lastCheckedAt, nextCheckAt, pending } = snapshot;
  const date = (time: string) => format.date(new Date(time), followUpDateFormat(time, timezone));
  const result: string[] = [];
  if (issue && issue !== "reserve") result.push(t(assistanceIssueLabel[issue]));
  const choice = snapshot.choices.find((entry) => entry.selection === settings.selection);
  if (choice && reserveBlocksReview(choice.remainingPercent, settings.reservePercent)) {
    result.push(t(choice.remainingPercent === null ? "followUps.reserveUnknown" : "followUps.reservePause"));
  }
  if (pending) result.push(t("followUps.pending", { total: format.number(pending) }));
  if (showTimes && lastCheckedAt) result.push(t("followUps.checked", { time: date(lastCheckedAt) }));
  if (showTimes && nextCheckAt) result.push(t("followUps.next", { time: date(nextCheckAt) }));
  return result;
}

export function assistanceReport(
  snapshot: AssistanceSnapshot,
  timezone: string,
  t: FollowUpTranslate,
  format: AppFormat,
) {
  const { usage } = snapshot;
  return [
    t("followUps.smartUsage", {
      reviews: format.number(usage.reviews),
      checks: format.number(usage.investigations),
      tokens: format.number(usage.tokens),
    }),
    ...assistanceCosts(usage, t, format),
    t("followUps.reset", { time: format.date(new Date(usage.resetAt), followUpDateFormat(usage.resetAt, timezone)) }),
  ];
}

export const alertHours = Array.from({ length: 25 }, (_, hour) => hour);
export function formatAlertHour(hour: number, format: AppFormat) {
  return format.date(new Date(Date.UTC(2026, 0, 1, hour)), { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
}

export const AGENT_CHECK_IN_INSTRUCTION = [
  "Check in on your own: find what needs the user now.",
  "Read your memories, search your past chats, and use the apps and tools that you can already reach, such as mail, calendar, tasks and files.",
  "Look for a date or a deadline that comes soon, a reply or a promise that waits, a question that is still open, and a change in something that the user cares about.",
  "Only read and check. Do not send, post, pay, buy, delete or change anything outside OpenBot.",
  "When something needs the user, write two or three short sentences: what you found, why it matters now, and what you can do next.",
  "Do not tell the user again about a finding that you already told them, unless it changed.",
  "When a check repeats and a fixed routine can do it better, offer that routine in one sentence.",
  "When nothing needs the user, send nothing.",
].join("\n");

export const AGENT_CHECK_IN_SCHEDULE = { kind: "custom", expression: "0 9-21/4 * * *" } as const;
