import type { MobileWorkspaceContextValue } from "@/features/workspace/model/workspace-types";

export function agentDeleteBodyKey(
  { knownServerChecks }: Pick<MobileWorkspaceContextValue, "knownServerChecks">,
  serverId: string,
) {
  return knownServerChecks(serverId)?.agentDeleteRemovesProviderHistory(serverId)
    ? "mobile.agent.menu.deleteBodyWithProviderHistory"
    : "mobile.agent.menu.deleteBody";
}
