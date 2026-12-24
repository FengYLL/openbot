import { parseStudioShareInput, type StudioShareInput } from "@openbot/contracts/game-studio";
import { STUDIO_SHARE_CAPABILITY, STUDIO_SHARE_ROUTE } from "@openbot/contracts/team-protocol/studio-share-v1";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAgents } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAgentLevel } from "./request-helpers";

export async function routeStudioShare(
  context: TeamApiRequestContext,
  agents: Pick<TeamApiAgents, "studioShare" | "listAgents">,
  hiddenAgentIds: ReadonlySet<string>,
): Promise<RouteOutcome> {
  const { method, url, capabilities, request, json } = context;
  if (method !== "POST" || url.pathname !== STUDIO_SHARE_ROUTE) return "unmatched";
  if (!capabilities.has(STUDIO_SHARE_CAPABILITY) || !agents.studioShare)
    throw new HttpError(400, sourceText("error.team.requestFailed"));
  const body = await readJson(request);
  let input: StudioShareInput;
  try {
    input = parseStudioShareInput(body);
  } catch {
    throw new HttpError(400, sourceText("error.team.requestFailed"));
  }
  const { agentId } = input;
  if (hiddenAgentIds.has(agentId) || !agents.listAgents().some((agent) => agent.id === agentId))
    throw new HttpError(404, sourceText("error.team.agentNotFound"));
  requireAgentLevel(context, agentId, "chat");
  return json(200, await runCauseEffect(agents.studioShare(input)));
}
