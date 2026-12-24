import { isIdentifier } from "../ipc-bounded-values";
import { isChannelAssignmentLimit } from "../ipc-chat-channels";
import { isDynamicRecord } from "../runtime-values";
import { CHANNEL_ROUTES } from "./channels-v1";
import { teamRoutePathname } from "./route-pathname";
import type { TeamProtocolV2Json } from "./webrtc-framing";

function limit(value: unknown): number {
  if (isChannelAssignmentLimit(value)) return value;
  throw new Error("Invalid channel assignment limit.");
}

export function channelAssignmentLimitRequest(path: string, value: unknown): TeamProtocolV2Json | null {
  if (teamRoutePathname(path) !== CHANNEL_ROUTES.command || !isDynamicRecord(value)) return null;
  if (value.type !== "set-assignment-limit") return null;
  const { operationId, channelId } = value;
  if (!isIdentifier(channelId) || !isIdentifier(operationId))
    throw new Error("Invalid channel assignment limit command.");
  return { type: value.type, operationId, channelId, limit: limit(value.limit) };
}

function channel(base: TeamProtocolV2Json, source: unknown): TeamProtocolV2Json {
  if (!isDynamicRecord(base) || !isDynamicRecord(source) || source.assignmentLimit === undefined) return base;
  return { ...base, assignmentLimit: limit(source.assignmentLimit) };
}

export function withChannelAssignmentLimit(
  path: string,
  base: TeamProtocolV2Json,
  source: unknown,
): TeamProtocolV2Json {
  const route = teamRoutePathname(path);
  if (route === CHANNEL_ROUTES.command) return channel(base, source);
  if (route === CHANNEL_ROUTES.list && Array.isArray(base) && Array.isArray(source))
    return base.map((item, index) => channel(item, source[index]));
  if (route !== CHANNEL_ROUTES.read || !isDynamicRecord(base) || !isDynamicRecord(source)) return base;
  return { ...base, channel: channel(base.channel ?? null, source.channel) };
}
