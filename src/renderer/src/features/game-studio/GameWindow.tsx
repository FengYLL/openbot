import { type ChatWindowTarget, LOCAL_SERVER_ID } from "@openbot/contracts/ipc";
import { GameWindowView } from "@openbot/ui/features/game-studio/GameWindowView";
import { useText } from "@openbot/ui/text";
import { createEffect, createSignal, onCleanup, onSettled, untrack } from "solid-js";
import { agentsPort } from "../agents/agents-port";
import { conversationPort } from "../conversation/conversation-port";
import { connectGameWindow, desktopEngine, desktopStudioConversation } from "./desktop-studio-port";
import { GamePlayPanel } from "./GamePlayPanel";
import { createGameEngineStatus } from "./game-engine-status";
import { localGameStudio } from "./game-studio-port";
import { createStudioMessages } from "./studio-messages";

export function GameWindow(props: { target: ChatWindowTarget }) {
  const { t } = useText();
  const target = untrack(() => props.target);
  const { agentId, serverId } = target;
  const [name, setName] = createSignal<string>();
  const [revision, setRevision] = createSignal(1);
  const [fullScreen, setFullScreen] = createSignal(false);
  const [macOS, setMacOS] = createSignal(true);
  const title = () => name() ?? t("app.gameStudio.myGame");
  const engine = createGameEngineStatus(serverId === LOCAL_SERVER_ID ? desktopEngine : undefined);
  const studio = connectGameWindow(target, () => setRevision((value) => value + 1));
  onCleanup(studio.stop);
  const messages = createStudioMessages(
    agentId,
    {
      ...desktopStudioConversation(() => serverId),
      markRead: async () => undefined,
      prompt: () => undefined,
      approval: () => undefined,
      suggestion: () => undefined,
    },
    () => true,
  );
  createEffect(title, (next) => {
    document.title = next;
  });
  onSettled(() => {
    const close = () => void localGameStudio().closeWindow(target);
    const showAgents = (agents: readonly { id: string; name: string }[]) => {
      const agent = agents.find((item) => item.id === agentId);
      if (agent) setName(agent.name);
      else close();
    };
    const stops = [
      localGameStudio().onFullScreen(setFullScreen),
      conversationPort().agent.onScopedEvent((scoped) => {
        if (scoped.serverId === serverId && scoped.event.type === "agents-changed") showAgents(scoped.event.agents);
      }),
      window.openbot.servers.onEvent((servers) => {
        if (serverId !== LOCAL_SERVER_ID && !servers.some((server) => server.id === serverId)) close();
      }),
    ];
    void window.openbot.getAppInfo().then(
      (info) => setMacOS(info.platform === "darwin"),
      () => undefined,
    );
    void agentsPort()
      .agent.listAgents(serverId)
      .then(showAgents, () => undefined);
    return () => {
      for (const stop of stops) stop();
    };
  });
  const toggleFullScreen = () => void localGameStudio().toggleFullScreen();
  const build = () =>
    void localGameStudio()
      .build({ agentId })
      .catch(() => undefined);
  return (
    <GameWindowView title={title()} windowButtons={macOS() && !fullScreen()}>
      <GamePlayPanel
        projectId={agentId}
        serverId={serverId}
        serverKind={serverId === LOCAL_SERVER_ID ? "local" : "remote"}
        revision={revision()}
        previewOpen
        downloading={engine().downloading}
        building={engine().building.includes(agentId)}
        problem={engine().problems[agentId]}
        active
        name={title()}
        messages={messages.messages()}
        loaded={!!messages.page()}
        unreachable={messages.failed() && !messages.page()}
        onReconnect={() => void messages.refresh()}
        working={messages.working()}
        started={messages.started()}
        canSend={!messages.working() && !!messages.page()}
        screenAction={{ kind: fullScreen() ? "exitFullScreen" : "fullScreen", run: toggleFullScreen }}
        onPlaying={studio.playing}
        onAsk={(request) => void messages.send(request)}
        onBuild={serverId === LOCAL_SERVER_ID ? build : undefined}
      />
    </GameWindowView>
  );
}
