import { appPort } from "../../app-port";
import { useNavigation } from "../../navigation";
import { desktopAgentLevels } from "../conversation/message-delete-access";
import { useServers } from "../servers/servers-context";
import { useUsage } from "../usage/usage-context";
import { filesPort } from "./files-port";
import { ServerLibrary } from "./ServerLibrary";

export function LibraryPanel(props: { serverId: string }) {
  const { servers, activeServerId } = useServers();
  const { gameStudioAvailable } = useUsage();
  const navigation = useNavigation();
  const playGame = () =>
    gameStudioAvailable() && props.serverId === activeServerId() ? navigation.playGame : undefined;
  return (
    <ServerLibrary
      serverId={props.serverId}
      server={servers().find((candidate) => candidate.id === props.serverId)}
      calls={filesPort}
      levels={desktopAgentLevels}
      onShowInChat={navigation.selectGlobalSearchMessage}
      onPlayGame={playGame()}
      onOpenUrl={(url) => void appPort().openUrl(url)}
    />
  );
}
