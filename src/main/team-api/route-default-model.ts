import { isAgentModel, isAgentProvider, isReasoningEffort } from "@openbot/contracts/ipc";
import { DEFAULT_MODEL_CAPABILITY, DEFAULT_MODEL_ROUTES } from "@openbot/contracts/team-protocol/default-model-v1";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAdmin } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

export async function routeDefaultModel(
  context: TeamApiRequestContext,
  admin: TeamApiAdmin | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (
    method !== "POST" ||
    (url.pathname !== DEFAULT_MODEL_ROUTES.settings && url.pathname !== DEFAULT_MODEL_ROUTES.update)
  )
    return "unmatched";
  const setting = admin?.defaultProvider;
  if (!setting || !capabilities.has(DEFAULT_MODEL_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.providerDefaultUnsupported"));
  if (url.pathname === DEFAULT_MODEL_ROUTES.settings) return json(200, await runCauseEffect(setting.get()));
  requireAdmin(member);
  const { provider, model, effort } = await readJson(request);
  if (!isAgentProvider(provider)) throw new HttpError(400, "Unknown provider.");
  if (model !== null && !isAgentModel(model)) throw new HttpError(400, "Unknown model.");
  if (effort !== null && (model === null || !isReasoningEffort(effort)))
    throw new HttpError(400, "Unknown reasoning effort.");
  const saved = await runCauseEffect(
    setting.set({
      preferredProvider: provider,
      preferredModel: model,
      ...(effort === null ? {} : { preferredReasoningEffort: effort }),
    }),
  );
  return json(200, saved);
}
