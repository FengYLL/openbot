import { parseStudioStarter, type StudioStarter } from "../game-studio";
import { INPUT_LIMITS } from "../input-limits";
import { type DynamicRecord, isString } from "../runtime-values";

export const AGENT_FIRST_REQUEST_CAPABILITY = "agent-first-request-v1";

export interface AgentFirstRequest {
  firstRequest: true;
  attachmentDraftIds?: string[];
  fastMode?: true;
  ultrafast?: true;
  starter?: StudioStarter;
}

export function agentFirstRequest(value: DynamicRecord): AgentFirstRequest | undefined {
  const { firstRequest, attachmentDraftIds, fastMode, ultrafast, starter } = value;
  if (firstRequest !== undefined && firstRequest !== true) throw new Error("Invalid first request flag.");
  if (!isFirstRequestFlag(fastMode, firstRequest) || !isFirstRequestFlag(ultrafast, fastMode))
    throw new Error("Invalid first request speed.");
  if (!firstRequest) {
    if (attachmentDraftIds !== undefined) throw new Error("Invalid first request files.");
    if (starter !== undefined) throw new Error("Invalid first request starter.");
    return undefined;
  }
  const request: AgentFirstRequest = {
    firstRequest,
    ...(fastMode ? { fastMode } : {}),
    ...(ultrafast ? { ultrafast } : {}),
    ...(starter === undefined ? {} : { starter: parseStudioStarter(starter) }),
  };
  if (attachmentDraftIds === undefined) return request;
  if (
    starter !== undefined ||
    !Array.isArray(attachmentDraftIds) ||
    attachmentDraftIds.length > INPUT_LIMITS.attachments ||
    !attachmentDraftIds.every((id) => isString(id) && !!id && id.length <= INPUT_LIMITS.identifier) ||
    new Set(attachmentDraftIds).size !== attachmentDraftIds.length
  )
    throw new Error("Invalid first request files.");
  return { ...request, attachmentDraftIds };
}

function isFirstRequestFlag(flag: unknown, allowed: unknown): flag is true | undefined {
  return flag === undefined || (flag === true && allowed === true);
}
