import type { McpServerConfig, McpSignInState } from "@openbot/contracts/ipc";
import { withoutMcpAccountFragment } from "@openbot/contracts/mcp-accounts";
import { outlookMcpKind } from "@openbot/contracts/outlook-mcp";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { Data, Effect } from "effect";
import { isGooglePolicyRefusal } from "../google-mcp-usage";
import type { McpToolCallResult } from "../mcp-probe";
import {
  type CalendarCheck,
  type CalendarEvent,
  type CalendarKind,
  calendarArguments,
  calendarEvents,
} from "./calendar";
import type { FollowUpSources } from "./sources";

const GOOGLE_CALENDAR_MCP_URL = "https://calendarmcp.googleapis.com/mcp/v1";

export interface CalendarServers {
  list(): McpServerConfig[];
  signIns(): McpSignInState[];
  callTool(
    config: McpServerConfig,
    name: string,
    args: ReturnType<typeof calendarArguments>,
  ): Effect.Effect<{ result: McpToolCallResult } | { error: string }, unknown>;
}

class CalendarReadFailed extends Data.TaggedError("CalendarReadFailed")<{ cause?: unknown }> {}

function calendarKind(config: McpServerConfig): CalendarKind | null {
  if (config.transport !== "http") return null;
  if (outlookMcpKind(config.url) === "calendar") return "outlook";
  const address = withoutMcpAccountFragment(config.url.trim()).replace(/\/+$/u, "");
  return address === GOOGLE_CALENDAR_MCP_URL ? "google" : null;
}

function resultEvents(kind: CalendarKind, result: unknown): CalendarEvent[] | null {
  if (!isDynamicRecord(result)) return null;
  if (isDynamicRecord(result.structuredContent)) return calendarEvents(kind, result.structuredContent);
  if (!Array.isArray(result.content)) return null;
  const text = result.content.map((part) => (isDynamicRecord(part) && isString(part.text) ? part.text : "")).join("");
  return calendarEvents(kind, JSON.parse(text));
}

export function calendarApps(
  servers: () => CalendarServers,
  allowsCalendar: (calendarId: string, agentId: string) => boolean,
): Required<Pick<FollowUpSources, "calendars" | "readCalendar" | "allowsCalendar">> {
  const signedIn = (id: string) =>
    servers()
      .signIns()
      .some((state) => state.mcpServerId === id && state.signedIn);
  return {
    allowsCalendar,
    calendars: () =>
      servers()
        .list()
        .filter((config) => config.enabled && calendarKind(config))
        .map((config) => ({ id: config.id, name: config.name, ready: signedIn(config.id) })),
    readCalendar: Effect.fn("CalendarApps.readCalendar")(function* (calendarId, from, to) {
      const config = servers()
        .list()
        .find((candidate) => candidate.id === calendarId && candidate.enabled);
      const kind = config && calendarKind(config);
      if (!config || !kind) return yield* new CalendarReadFailed({});
      if (!signedIn(calendarId)) return { kind: "access" } satisfies CalendarCheck;
      const outcome = yield* servers()
        .callTool(config, "list_events", calendarArguments(kind, from, to))
        .pipe(Effect.timeout("30 seconds"));
      if ("error" in outcome) return yield* new CalendarReadFailed({});
      if (isGooglePolicyRefusal(outcome.result)) return { kind: "access" } satisfies CalendarCheck;
      if (outcome.result.isError) return yield* new CalendarReadFailed({});
      const events = yield* Effect.try({
        try: () => resultEvents(kind, outcome.result),
        catch: (cause) => new CalendarReadFailed({ cause }),
      });
      if (!events) return yield* new CalendarReadFailed({});
      return { kind: "events", events } satisfies CalendarCheck;
    }),
  };
}
