import { LOCAL_SERVER_ID } from "@openbot/contracts/ipc";
import { AGENT_FAST_MODE_CAPABILITY } from "@openbot/contracts/team-protocol/agent-fast-mode-v1";
import { AGENT_SPEED_CAPABILITY } from "@openbot/contracts/team-protocol/agent-speed-v1";
import { computeSidebarAgentStates } from "@openbot/ui/features/sidebar/sidebar-agent-states";
import type { SidebarAgentState } from "@openbot/ui/features/sidebar/sidebar-types";
import { createMemo, Show } from "solid-js";
import { useProviders } from "../../providers";
import { useTurns } from "../../turns";
import { attentionKey, keepEqualRecord } from "../agents/agent-runtime-snapshot";
import { agentThreadAttention } from "../agents/agent-thread-attention";
import { useAgents } from "../agents/agents-context";
import { agentsPort } from "../agents/agents-port";
import { useConversation } from "../conversation/conversation-context";
import { useConversationController } from "../conversation/conversation-controller-context";
import { composerDraftKey } from "../conversation/conversation-keys";
import { useDesktopMediaApproval } from "../conversation/desktop-media-approval";
import { useServerUsageLimitAsk } from "../conversation/server-usage-limit-ask";
import { useSetup } from "../onboarding/onboarding-context";
import { serverSupportsCapability } from "../servers/server-capabilities";
import { useServerSettings } from "../servers/server-settings";
import { useServers } from "../servers/servers-context";
import { useUsage } from "../usage/usage-context";
import { createGameWindowPort, desktopEngine, desktopStudioConversation } from "./desktop-studio-port";
import { GameStudioScreen } from "./GameStudioScreen";
import { localGameStudio } from "./game-studio-port";
import { type StudioProjectPort, type StudioSpeedPort, studioLimit } from "./studio-project-port";

function activeOnly(turns: Record<string, string | null>) {
  return Object.fromEntries(Object.entries(turns).filter(([, turn]) => turn));
}

export function GameStudioPage(props: { serverId: string }) {
  const agents = useAgents();
  const turns = useTurns();
  const media = useDesktopMediaApproval();
  const { activeServer } = useServers();
  const { setupState } = useSetup();
  const { activeCustomProviders } = useProviders();
  const { gameStudioDraft, gameStudioAvailable } = useUsage();
  const { openServerSettings } = useServerSettings();
  const { promptSuggestions } = useConversationController();
  const limitAsk = useServerUsageLimitAsk();
  const { unreadReplies, markAgentMessagesRead } = useConversation();
  const projectStates = createMemo<Record<string, SidebarAgentState>>((previous) => {
    const projects = agents.studioProjects();
    const states = computeSidebarAgentStates({
      agentIds: projects.map((project) => project.id),
      activeTurns: { ...turns.subagentTurns(), ...activeOnly(turns.activeTurns()) },
      queues: turns.queues(),
      workingAgentIds: new Set(turns.workingAgentIds()),
      unreadReplies: unreadReplies(),
      recentReplies: {},
      ...agentThreadAttention({
        agents: projects,
        pendingPrompts: turns.pendingPrompts(),
        approvals: turns.approvals(),
      }),
      failedTurns: {},
    });
    return previous ? keepEqualRecord(previous, states) : states;
  });
  const localSpeed: StudioSpeedPort = {
    async read(id) {
      const agent = agents.studioProjects().find((project) => project.id === id);
      return { fastMode: agent?.fastMode ?? null, ultrafast: agent?.ultrafast === true };
    },
    async change(id, fastMode, ultrafast) {
      await agents.updateAgent(id, { fastMode, ...(ultrafast ? { ultrafast } : {}) });
      return { fastMode, ultrafast };
    },
  };
  const remoteSpeed: StudioSpeedPort = {
    read: (id) => agentsPort().agent.getAgentFastMode(id, props.serverId),
    change: (agentId, fastMode, ultrafast) =>
      agentsPort().agent.updateAgentFastMode(
        { agentId, fastMode, ...(ultrafast ? { ultrafast } : {}) },
        props.serverId,
      ),
  };
  const speed = () => {
    const server = activeServer();
    if (server?.kind === "local") return localSpeed;
    return serverSupportsCapability(server, AGENT_SPEED_CAPABILITY) ||
      serverSupportsCapability(server, AGENT_FAST_MODE_CAPABILITY)
      ? remoteSpeed
      : undefined;
  };
  const port: StudioProjectPort = {
    ...desktopStudioConversation(() => props.serverId),
    markRead: (id, through) => markAgentMessagesRead(id, through, props.serverId),
    engine: props.serverId === LOCAL_SERVER_ID ? desktopEngine : undefined,
    gameWindow: createGameWindowPort(() => props.serverId),
    get saveApp() {
      return activeServer()?.kind === "local" ? (agentId: string) => localGameStudio().saveApp({ agentId }) : undefined;
    },
    get build() {
      return activeServer()?.kind === "local" ? (agentId: string) => localGameStudio().build({ agentId }) : undefined;
    },
    limit: (id) =>
      studioLimit(turns.usageLimits(), id, () => limitAsk(agents.studioProjects().find((agent) => agent.id === id))),
    history: (input) => localGameStudio().history(input, props.serverId),
    share: (input) => localGameStudio().share(input, props.serverId),
    changeModel: (id, choice) => agents.updateAgent(id, choice),
    get speed() {
      return speed();
    },
    rename: (id, name) => agents.updateAgent(id, { name }),
    async remove(id) {
      await agentsPort().agent.deleteAgent(id, props.serverId);
      agents.forgetStudioProject(id);
    },
    approval: turns.approvalOfThread,
    approve: (request, decision) => turns.respondToApprovalRequest(request.agentId, request.requestId, decision),
    prompt: (id, threadId) => {
      const prompt = turns.pendingPrompts()[attentionKey(id, threadId)];
      return prompt?.type === "prompt" ? prompt : undefined;
    },
    answer: (prompt, answers) => turns.answerPromptRequest(prompt.agentId, prompt.threadId, prompt.requestId, answers),
    suggestion: (agentId) => promptSuggestions[composerDraftKey({ agentId, serverId: props.serverId })],
    media,
  };
  const ready = () => {
    const server = activeServer();
    return (
      server?.id === props.serverId &&
      agents.agentListSettled() &&
      gameStudioAvailable() &&
      (server.kind === "local" || server.state === "online")
    );
  };
  return (
    <Show when={gameStudioDraft()} keyed>
      {(draft) => (
        <GameStudioScreen
          draft={draft}
          ready={ready()}
          models={agents.modelOptions()}
          status={agents.agentStatus()}
          preference={agents.creationPreference() ?? setupState()}
          development={agents.developmentCreation()}
          customProviders={activeCustomProviders()}
          agentNames={agents.agentList().map((agent) => agent.name)}
          create={(input) => agentsPort().agent.createAgent(input, props.serverId)}
          projects={agents.studioProjects()}
          states={projectStates()}
          server={activeServer()}
          port={port}
          onCreated={agents.rememberStudioProject}
          onConnect={() => openServerSettings(props.serverId, null, "providers")}
        />
      )}
    </Show>
  );
}
