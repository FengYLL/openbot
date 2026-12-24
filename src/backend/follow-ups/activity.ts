import type { FollowUpControlsChange } from "@openbot/contracts/team-protocol/follow-up-controls-v1";
import type { FollowUpChange } from "@openbot/contracts/team-protocol/follow-ups-v1";
import type { FollowUpEntry, FollowUpState } from "./store";

export const PROACTIVITY_ACTIONS = [
  "on",
  "off",
  "alert",
  "message",
  "done",
  "dismiss",
  "reopen",
  "pin",
  "unpin",
  "unsnooze",
  "snooze",
  "edit",
  "undo",
  "review",
  "forget",
  "attention",
  "sources",
  "clear",
  "restore",
] as const;
export const PROACTIVITY_SOURCES = ["chat", "email", "github", "calendar", "suggestion"] as const;

type ProactivitySource = (typeof PROACTIVITY_SOURCES)[number];

export interface ProactivityActivity {
  action: (typeof PROACTIVITY_ACTIONS)[number];
  source?: ProactivitySource;
  topic?: FollowUpEntry["item"]["topic"];
  attention?: NonNullable<FollowUpState["attention"]>;
  itemCount?: number;
}

const entrySource = (entry: FollowUpEntry): ProactivitySource => (entry.calendar ? "calendar" : entry.item.source);

export function switchActivity(before: boolean, after: boolean): ProactivityActivity[] {
  return before === after ? [] : [{ action: after ? "on" : "off" }];
}

export function deliveryActivity(
  action: "alert" | "message",
  state: FollowUpState,
  ids: ReadonlySet<string>,
): ProactivityActivity[] {
  const counts = new Map<ProactivitySource, number>();
  for (const entry of state.items)
    if (ids.has(entry.item.id)) counts.set(entrySource(entry), (counts.get(entrySource(entry)) ?? 0) + 1);
  return [...counts].map(([source, itemCount]) => ({ action, source, itemCount }));
}

export function changeActivity(
  change: FollowUpChange,
  before: FollowUpState,
  after: FollowUpState,
): ProactivityActivity[] {
  switch (change.kind) {
    case "settings":
      return switchActivity(before.settings.enabled, after.settings.enabled);
    case "review":
    case "forget":
      return [{ action: change.kind }];
    case "watch":
    case "unwatch":
      return [];
    default: {
      const entry = before.items.find(({ item }) => item.id === change.id);
      const action = change.kind === "item" ? change.action : change.kind;
      return entry ? [{ action, source: entrySource(entry), topic: entry.item.topic }] : [];
    }
  }
}

export function controlsActivity(change: FollowUpControlsChange, after: FollowUpState): ProactivityActivity[] {
  if (change.kind === "attention") return [{ action: "attention", attention: change.attention }];
  if (change.kind === "clear") return [{ action: "clear", itemCount: after.cleared?.items.length ?? 0 }];
  return [{ action: change.kind }];
}
