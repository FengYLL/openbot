import { isDynamicRecord } from "../runtime-values";
import { type AdminDecoder, adminRoute, fields, identifier, list, type OptionalRouteCodec } from "./admin-wire";

export const AGENT_THREADS_ARCHIVE_CAPABILITY = "agent-threads-archive-v1";
export const AGENT_THREADS_ARCHIVE_ROUTES = {
  archive: "/v1/agent-threads/archive",
} as const;
export const AGENT_THREADS_ARCHIVE_LIMIT = 128;

const KEYS = ["agentId", "taskIds"];
const taskIds = list(identifier, AGENT_THREADS_ARCHIVE_LIMIT);
const requestFields = fields({ agentId: identifier, taskIds });
const request: AdminDecoder = (input) => {
  if (!isDynamicRecord(input) || Object.keys(input).some((key) => !KEYS.includes(key)))
    throw new Error("Invalid thread archive request.");
  return requestFields(input);
};

export const AGENT_THREADS_ARCHIVE_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [AGENT_THREADS_ARCHIVE_ROUTES.archive, adminRoute(request, fields({ taskIds }))],
]);
