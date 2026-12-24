import { canAdministerServer, isNullableRoutineModel } from "@openbot/contracts/ipc";
import { ROUTINE_MODELS_CAPABILITY, ROUTINE_MODELS_ROUTES } from "@openbot/contracts/team-protocol/routine-models-v1";
import { sourceText } from "@openbot/i18n/source";
import { RoutineInputError } from "@openbot/team-client/routine-schedule";
import type { TeamApiAgents, TeamApiRoutineRunPlaces } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import {
  readJson,
  requireAgentLevel,
  requireListedAgent,
  requireVisibleBodyAgent,
  stringField,
} from "./request-helpers";

export async function routeRoutineModels(
  context: TeamApiRequestContext,
  agents: Pick<TeamApiAgents, "listAgents" | "listRoutineModels" | "setRoutineModel">,
  records: TeamApiRoutineRunPlaces | undefined,
  hiddenAgentIds: ReadonlySet<string>,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || !Object.values(ROUTINE_MODELS_ROUTES).some((path) => path === url.pathname))
    return "unmatched";
  if (!records || !capabilities.has(ROUTINE_MODELS_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.routineModelsUnsupported"));
  const body = await readJson(request);
  requireVisibleBodyAgent(body, hiddenAgentIds);
  const agentId = stringField(body, "agentId");
  if (context.agentLevel(agentId) === "none") throw new HttpError(404, sourceText("error.team.agentNotFound"));
  requireListedAgent(agents, agentId);
  const owner = { kind: "agent", id: agentId } as const;
  const admin = canAdministerServer(member.role);
  const shown = (routineId: string) => {
    const routine = records.get(owner, routineId);
    return routine !== null && (routine.trigger.kind === "schedule" || admin);
  };
  if (url.pathname === ROUTINE_MODELS_ROUTES.list)
    return json(200, { routines: agents.listRoutineModels({ agentId }).filter(({ routineId }) => shown(routineId)) });
  requireAgentLevel(context, agentId, "manage");
  const routineId = stringField(body, "routineId");
  if (!shown(routineId)) throw new HttpError(404, sourceText("error.backend.routineGone"));
  const { model } = body;
  if (!isNullableRoutineModel(model)) throw new HttpError(400, sourceText("error.agent.modelUnavailable"));
  try {
    return json(200, { model: agents.setRoutineModel({ agentId, routineId, model }) });
  } catch (error) {
    if (error instanceof RoutineInputError) throw new HttpError(400, error.message);
    throw error;
  }
}
