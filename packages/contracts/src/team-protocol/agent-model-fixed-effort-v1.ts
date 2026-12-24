import { adminRoute, empty, fields, identifier, list, type OptionalRouteCodec, string } from "./admin-wire";

export const AGENT_MODEL_FIXED_EFFORT_CAPABILITY = "agent-model-fixed-effort-v1";

export const AGENT_MODEL_FIXED_EFFORT_ROUTES = {
  list: "/v1/agent-model-fixed-effort/list",
} as const;

const fixedEffortModel = fields({ provider: identifier, id: string(160) });

export const AGENT_MODEL_FIXED_EFFORT_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [AGENT_MODEL_FIXED_EFFORT_ROUTES.list, adminRoute(empty, fields({ models: list(fixedEffortModel, 10_000) }))],
]);
