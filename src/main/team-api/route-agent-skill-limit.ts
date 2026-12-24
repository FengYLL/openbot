import { hostAgentSkillLimit, isAgentSkillLimit } from "@openbot/contracts/ipc";
import {
  AGENT_SKILL_LIMIT_CAPABILITY,
  AGENT_SKILL_LIMIT_ROUTES,
} from "@openbot/contracts/team-protocol/agent-skill-limit-v1";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAdmin } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

export async function routeAgentSkillLimit(
  context: TeamApiRequestContext,
  admin: TeamApiAdmin | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (
    method !== "POST" ||
    (url.pathname !== AGENT_SKILL_LIMIT_ROUTES.settings && url.pathname !== AGENT_SKILL_LIMIT_ROUTES.update)
  )
    return "unmatched";
  const setting = admin?.skillLimit;
  if (!setting || !capabilities.has(AGENT_SKILL_LIMIT_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.agentSkillLimitUnsupported"));
  requireAdmin(member);
  const body = await readJson(request);
  if (url.pathname === AGENT_SKILL_LIMIT_ROUTES.settings) return json(200, hostAgentSkillLimit(setting.get()));
  if (!isAgentSkillLimit(body.limit)) throw new HttpError(400, "Agent skill limit is required.");
  return json(200, hostAgentSkillLimit(await runCauseEffect(setting.set({ limit: body.limit }))));
}
