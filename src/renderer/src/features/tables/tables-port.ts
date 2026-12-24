import type { TablesCalls } from "@openbot/ui/features/tables/table-records";

export function desktopTablesCalls(serverId: string): TablesCalls {
  return {
    listTables: () => window.openbot.agent.listTables(serverId),
    readTable: (input) => window.openbot.agent.readTable(input, serverId),
  };
}
