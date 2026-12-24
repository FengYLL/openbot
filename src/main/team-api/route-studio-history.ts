import { parseStudioHistoryInput, type StudioHistoryInput } from "@openbot/contracts/game-studio";
import { agentAccessRank } from "@openbot/contracts/ipc";
import { STUDIO_HISTORY_CAPABILITY, STUDIO_HISTORY_ROUTE } from "@openbot/contracts/team-protocol/studio-history-v1";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAgents } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAgentLevel } from "./request-helpers";

export async function routeStudioHistory(
  context: TeamApiRequestContext,
  agents: Pick<TeamApiAgents, "studioHistory" | "listAgents">,
  hiddenAgentIds: ReadonlySet<string>,
): Promise<RouteOutcome> {
  const { method, url, capabilities, request, response, json } = context;
  if (method !== "POST" || url.pathname !== STUDIO_HISTORY_ROUTE) return "unmatched";
  if (!capabilities.has(STUDIO_HISTORY_CAPABILITY) || !agents.studioHistory)
    throw new HttpError(400, sourceText("error.team.requestFailed"));
  const body = await readJson(request);
  let input: StudioHistoryInput;
  try {
    input = parseStudioHistoryInput(body);
  } catch {
    throw new HttpError(400, sourceText("error.team.requestFailed"));
  }
  const { agentId } = input;
  if (hiddenAgentIds.has(agentId) || !agents.listAgents().some((agent) => agent.id === agentId))
    throw new HttpError(404, sourceText("error.team.agentNotFound"));
  requireAgentLevel(context, agentId, input.kind === "restore" ? "chat" : "view");
  const canRestore = agentAccessRank(context.agentLevel(agentId)) >= agentAccessRank("chat");
  const result = await runCauseEffect(agents.studioHistory(input, { canRestore }));
  if (result.kind !== "web") return json(200, result);
  const page = Buffer.from(result.html);
  response.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": String(page.byteLength),
    "Content-Disposition": "attachment; filename*=UTF-8''index.html",
  });
  response.end(page);
  return "handled";
}
