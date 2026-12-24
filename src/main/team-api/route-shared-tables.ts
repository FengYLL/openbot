import { isDeleteSharedTableInput, isReadSharedTableInput } from "@openbot/contracts/ipc";
import {
  SHARED_TABLE_ROWS_CAPABILITY,
  SHARED_TABLE_ROWS_ROUTE,
} from "@openbot/contracts/team-protocol/shared-table-rows-v1";
import { SHARED_TABLES_CAPABILITY, SHARED_TABLES_ROUTES } from "@openbot/contracts/team-protocol/shared-tables-v1";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAdmin } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

export async function routeSharedTables(
  context: TeamApiRequestContext,
  admin: TeamApiAdmin | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  const list = method === "POST" && url.pathname === SHARED_TABLES_ROUTES.list;
  const remove = method === "POST" && url.pathname === SHARED_TABLES_ROUTES.delete;
  const read = method === "POST" && url.pathname === SHARED_TABLE_ROWS_ROUTE;
  if (!list && !remove && !read) return "unmatched";
  const tables = admin?.sharedTables;
  if (!tables || !capabilities.has(read ? SHARED_TABLE_ROWS_CAPABILITY : SHARED_TABLES_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.sharedDataUnsupported"));
  requireAdmin(member);
  const body = await readJson(request);
  if (list) return json(200, await runCauseEffect(tables.listTables()));
  if (read) {
    if (!isReadSharedTableInput(body)) throw new HttpError(400, "Invalid table read request.");
    return json(200, await runCauseEffect(tables.readTable(body)).catch(conflict));
  }
  if (!isDeleteSharedTableInput(body)) throw new HttpError(400, "Invalid table deletion request.");
  await runCauseEffect(tables.deleteTable({ name: body.name })).catch(conflict);
  return json(200, {});
}

function conflict(error: unknown): never {
  if (error instanceof Error) throw new HttpError(409, error.message);
  throw error;
}
