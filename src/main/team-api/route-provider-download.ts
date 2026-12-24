import type { ManagedProviderId } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import {
  PROVIDER_DOWNLOAD_CAPABILITY,
  PROVIDER_DOWNLOAD_ROUTES,
} from "@openbot/contracts/team-protocol/provider-download-v1";
import { sourceText } from "@openbot/i18n/source";
import { redactText } from "@openbot/logging";
import { runCauseEffect } from "../../backend/effect-boundary";
import { parseManagedProviderId } from "../ipc/provider-handlers";
import type { TeamApiAdmin } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

export async function routeProviderDownload(
  context: TeamApiRequestContext,
  admin: TeamApiAdmin | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  const path = url.pathname;
  if (method !== "POST" || (path !== PROVIDER_DOWNLOAD_ROUTES.measure && path !== PROVIDER_DOWNLOAD_ROUTES.remove))
    return "unmatched";
  const runtimes = admin?.providers?.runtimes;
  if (!runtimes || !capabilities.has(PROVIDER_DOWNLOAD_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.providersUnsupported"));
  requireAdmin(member);
  const provider = managedProvider(await readJson(request));
  try {
    if (path === PROVIDER_DOWNLOAD_ROUTES.measure)
      return json(200, await runCauseEffect(runtimes.measureDownload(provider)));
    await runCauseEffect(runtimes.removeDownload(provider));
    return json(200, {});
  } catch (error) {
    if (error instanceof Error) throw new HttpError(409, redactText(error.message));
    throw error;
  }
}

function managedProvider(body: unknown): ManagedProviderId {
  try {
    return parseManagedProviderId(isDynamicRecord(body) ? body.provider : undefined);
  } catch {
    throw new HttpError(400, sourceText("error.team.providerNotManaged"));
  }
}
