import { runTeamEffect } from "@openbot/team-client";
import { listSharedTables, readSharedTable } from "@openbot/team-client/team-admin-requests";
import type { TeamApiRequest } from "@openbot/team-client/team-api-requests";
import type { TablesCalls } from "@openbot/ui/features/tables/table-records";
import { Effect } from "effect";

export function webTablesCalls(request: () => TeamApiRequest): TablesCalls {
  return {
    listTables: () => runTeamEffect(listSharedTables(request()).pipe(Effect.mapError((error) => error.cause))),
    readTable: (input) =>
      runTeamEffect(readSharedTable(request(), input).pipe(Effect.mapError((error) => error.cause))),
  };
}
