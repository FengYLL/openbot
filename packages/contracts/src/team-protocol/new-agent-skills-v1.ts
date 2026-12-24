import { adminRoute, boolean, empty, fields, list, type OptionalRouteCodec, string } from "./admin-wire";

export const NEW_AGENT_SKILLS_CAPABILITY = "new-agent-skills-v1";

export const NEW_AGENT_SKILLS_ROUTES = {
  settings: "/v1/admin/host/new-agent-skills",
  update: "/v1/admin/host/new-agent-skills/update",
} as const;

const skillId = string(512);
const snapshot = fields({ skillIds: list(skillId, 256) });

export const NEW_AGENT_SKILLS_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [NEW_AGENT_SKILLS_ROUTES.settings, adminRoute(empty, snapshot)],
  [NEW_AGENT_SKILLS_ROUTES.update, adminRoute(fields({ skillId, enabled: boolean }), snapshot)],
]);
