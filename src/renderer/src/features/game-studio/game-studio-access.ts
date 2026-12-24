import type { ServerSummary } from "@openbot/contracts/ipc";
import {
  AGENT_FIRST_REQUEST_CAPABILITY,
  supportsTeamCapability,
  TEAM_AGENT_CREATE_MODEL_CAPABILITY,
} from "@openbot/contracts/team-protocol/current";
import { STUDIO_HISTORY_CAPABILITY } from "@openbot/contracts/team-protocol/studio-history-v1";
import { WORKSPACE_DIRECTORY_CAPABILITY } from "@openbot/contracts/team-protocol/workspace-directory-v1";

export function supportsGameStudio(capabilities: readonly string[]): boolean {
  return (
    supportsTeamCapability(capabilities, STUDIO_HISTORY_CAPABILITY) &&
    supportsTeamCapability(capabilities, AGENT_FIRST_REQUEST_CAPABILITY) &&
    supportsTeamCapability(capabilities, WORKSPACE_DIRECTORY_CAPABILITY) &&
    supportsTeamCapability(capabilities, TEAM_AGENT_CREATE_MODEL_CAPABILITY)
  );
}

export function serverHasGameStudio(server: ServerSummary | undefined): boolean {
  return server?.kind === "local" || supportsGameStudio(server?.compatibility?.capabilities ?? []);
}
