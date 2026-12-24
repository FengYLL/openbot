import { sameAgentModelChoice } from "@openbot/contracts/ipc";
import { useTurns } from "../../turns";
import { useAgents } from "../agents/agents-context";
import { serverSupportsCapability } from "../servers/server-capabilities";
import { useServers } from "../servers/servers-context";
import { createAgentConversationAccess, desktopAgentMessageDeleteAccess } from "./message-delete-access";
import { usageLimitAskFrom } from "./usage-limit-ask";

export function useServerUsageLimitAsk() {
  const { agentStatus, modelOptions, updateAgent } = useAgents();
  const { usageLimits, usageLimitedModels, waitedUsageLimits, setWaitedUsageLimits } = useTurns();
  const { activeServer } = useServers();
  const { deletesAnyAgentMessage } = createAgentConversationAccess(desktopAgentMessageDeleteAccess(activeServer));
  const remote = () => activeServer()?.kind === "remote";
  return usageLimitAskFrom({
    available: (agentId) =>
      serverSupportsCapability(activeServer(), "agent-usage-limit-v1") &&
      (!remote() || deletesAnyAgentMessage(agentId)),
    rememberable: () => !remote(),
    usageLimits,
    waited: waitedUsageLimits,
    wait: (agentId, resetsAt) => setWaitedUsageLimits((current) => ({ ...current, [agentId]: resetsAt })),
    modelOptions,
    providers: () => agentStatus().providers,
    limited: (choice) => usageLimitedModels().some((held) => sameAgentModelChoice(held, choice)),
    update: async (agentId, updates) => {
      await updateAgent(agentId, updates);
    },
  });
}
