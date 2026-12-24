import {
  APP_STUDIO_SETTING_CAPABILITY,
  APP_STUDIO_SETTING_ROUTES,
} from "@openbot/contracts/team-protocol/app-studio-setting-v1";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAdmin } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

export async function routeAppStudio(
  context: TeamApiRequestContext,
  admin: TeamApiAdmin | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (
    method !== "POST" ||
    (url.pathname !== APP_STUDIO_SETTING_ROUTES.settings && url.pathname !== APP_STUDIO_SETTING_ROUTES.update)
  )
    return "unmatched";
  const setting = admin?.appStudio;
  if (!setting || !capabilities.has(APP_STUDIO_SETTING_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.appStudioUnsupported"));
  requireAdmin(member);
  const body = await readJson(request);
  if (url.pathname === APP_STUDIO_SETTING_ROUTES.settings) return json(200, setting.get());
  return json(200, await runCauseEffect(setting.set(body.enabled === true)));
}
