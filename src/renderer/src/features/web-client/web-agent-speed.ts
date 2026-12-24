import {
  type AgentFastModeSettings,
  agentFastModeSettings,
  decodeAgentFastModeSettings,
  decodeAgentSpeedSettings,
  type UpdateAgentFastModeInput,
} from "@openbot/contracts/ipc";
import { AGENT_FAST_MODE_ROUTES } from "@openbot/contracts/team-protocol/agent-fast-mode-v1";
import { AGENT_SPEED_CAPABILITY, AGENT_SPEED_ROUTES } from "@openbot/contracts/team-protocol/agent-speed-v1";
import type { TeamApiRequest } from "@openbot/team-client/team-api-requests";
import { currentText } from "@openbot/ui/text";

export function readWebAgentSpeed(
  request: TeamApiRequest,
  capabilities: readonly string[],
  agentId: string,
): Promise<AgentFastModeSettings> {
  return capabilities.includes(AGENT_SPEED_CAPABILITY)
    ? request("POST", AGENT_SPEED_ROUTES.settings, decodeAgentSpeedSettings, { agentId }).then(agentFastModeSettings)
    : request("POST", AGENT_FAST_MODE_ROUTES.settings, decodeAgentFastModeSettings, { agentId });
}

export async function updateWebAgentSpeed(
  request: TeamApiRequest,
  capabilities: readonly string[],
  { agentId, fastMode, ultrafast }: UpdateAgentFastModeInput,
): Promise<AgentFastModeSettings> {
  if (capabilities.includes(AGENT_SPEED_CAPABILITY))
    return agentFastModeSettings(
      await request("POST", AGENT_SPEED_ROUTES.update, decodeAgentSpeedSettings, {
        agentId,
        speed: fastMode ? (ultrafast ? "ultrafast" : "fast") : "standard",
      }),
    );
  if (ultrafast) throw new Error(currentText().t("error.agent.settingsLocalOnly"));
  return request("POST", AGENT_FAST_MODE_ROUTES.update, decodeAgentFastModeSettings, { agentId, fastMode });
}
