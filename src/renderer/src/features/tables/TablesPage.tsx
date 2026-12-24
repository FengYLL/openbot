import { SHARED_TABLE_ROWS_CAPABILITY } from "@openbot/contracts/team-protocol/shared-table-rows-v1";
import { Show } from "solid-js";
import { appPort } from "../../app-port";
import { useAgents } from "../agents/agents-context";
import { serverCanAdminister } from "../servers/server-capabilities";
import { useServers } from "../servers/servers-context";
import { useUsage } from "../usage/usage-context";
import { TablesScreen } from "./TablesScreen";
import { desktopTablesCalls } from "./tables-port";

export function TablesPage(props: { serverId: string }) {
  const { servers } = useServers();
  const { agentList } = useAgents();
  const usage = useUsage();
  const allowed = () =>
    serverCanAdminister(
      servers().find((server) => server.id === props.serverId),
      SHARED_TABLE_ROWS_CAPABILITY,
    );
  return (
    <Show when={allowed() ? props.serverId : null} keyed>
      {(serverId) => (
        <TablesScreen
          calls={desktopTablesCalls(serverId)}
          agents={agentList()}
          initialTable={usage.tableRequest(serverId)}
          onOpenUrl={(url) => void appPort().openUrl(url)}
        />
      )}
    </Show>
  );
}
