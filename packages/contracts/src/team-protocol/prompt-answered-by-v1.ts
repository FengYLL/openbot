import { INPUT_LIMITS } from "../input-limits";
import { isString } from "../runtime-values";
import { eachPromptResolution } from "./prompt-resolutions";
import { decodeTeamProtocolV2Json } from "./webrtc-framing";

export const TEAM_PROMPT_ANSWERED_BY_CAPABILITY = "prompt-answered-by-v1";

function answeringAgents(source: unknown): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  eachPromptResolution(source, "answered", (messageId, { answeredBy }) => {
    if (isString(answeredBy) && answeredBy.length > 0 && answeredBy.length <= INPUT_LIMITS.identifier)
      names.set(messageId, answeredBy);
  });
  return names;
}

function apply(target: unknown, names: ReadonlyMap<string, string>): void {
  eachPromptResolution(target, "answered", (messageId, resolution) => {
    const answeredBy = names.get(messageId);
    if (answeredBy !== undefined) Object.assign(resolution, { answeredBy });
  });
}

export function addPromptAnsweringAgents(target: unknown, source: unknown): void {
  const names = answeringAgents(source);
  if (names.size > 0) apply(target, names);
}

export function withPromptAnsweringAgents(encoded: string, source: unknown): string {
  const names = answeringAgents(source);
  if (names.size === 0) return encoded;
  const value = decodeTeamProtocolV2Json(JSON.parse(encoded));
  apply(value, names);
  return JSON.stringify(value);
}
