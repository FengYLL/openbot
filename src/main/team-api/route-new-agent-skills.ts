import { decodeSetNewAgentSkillInput, type SetNewAgentSkillInput } from "@openbot/contracts/ipc";
import {
  NEW_AGENT_SKILLS_CAPABILITY,
  NEW_AGENT_SKILLS_ROUTES,
} from "@openbot/contracts/team-protocol/new-agent-skills-v1";
import { matchingSourceKeys, sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAdmin } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

function readInput(body: unknown): SetNewAgentSkillInput {
  try {
    return decodeSetNewAgentSkillInput(body);
  } catch {
    throw new HttpError(400, "A skill for new agents is required.");
  }
}

export async function routeNewAgentSkills(
  context: TeamApiRequestContext,
  admin: TeamApiAdmin | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (
    method !== "POST" ||
    (url.pathname !== NEW_AGENT_SKILLS_ROUTES.settings && url.pathname !== NEW_AGENT_SKILLS_ROUTES.update)
  )
    return "unmatched";
  const skills = admin?.skills;
  if (!skills?.newAgentSkills || !capabilities.has(NEW_AGENT_SKILLS_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.newAgentSkillsUnsupported"));
  requireAdmin(member);
  const body = await readJson(request);
  if (url.pathname === NEW_AGENT_SKILLS_ROUTES.settings) return json(200, skills.newAgentSkills.get());
  const input = readInput(body);
  try {
    return json(200, await runCauseEffect(skills.setNewAgentSkill(input)));
  } catch (error) {
    if (error instanceof Error && matchingSourceKeys(error.message).length > 0) throw new HttpError(409, error.message);
    throw error;
  }
}
