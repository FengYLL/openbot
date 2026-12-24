import { eachPromptResolution } from "./prompt-resolutions";
import { decodeTeamProtocolV2Json } from "./webrtc-framing";

export const TEAM_PROMPT_CLOSE_REASON_CAPABILITY = "prompt-close-reason-v1";

function closedByMessage(source: unknown): ReadonlySet<string> {
  const messageIds = new Set<string>();
  eachPromptResolution(source, "cancelled", (messageId, resolution) => {
    if (resolution.closedBy === "message") messageIds.add(messageId);
  });
  return messageIds;
}

function apply(target: unknown, messageIds: ReadonlySet<string>): void {
  eachPromptResolution(target, "cancelled", (messageId, resolution) => {
    if (messageIds.has(messageId)) Object.assign(resolution, { closedBy: "message" });
  });
}

export function addPromptCloseReasons(target: unknown, source: unknown): void {
  const messageIds = closedByMessage(source);
  if (messageIds.size > 0) apply(target, messageIds);
}

export function withPromptCloseReasons(encoded: string, source: unknown): string {
  const messageIds = closedByMessage(source);
  if (messageIds.size === 0) return encoded;
  const value = decodeTeamProtocolV2Json(JSON.parse(encoded));
  apply(value, messageIds);
  return JSON.stringify(value);
}
