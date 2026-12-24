import { type AgentStatus, agentNextProviderAccountId, DEFAULT_PROVIDER_ACCOUNT_ID } from "@openbot/contracts/ipc";
import { CLAUDE_API_KEY_ACCOUNT_ID } from "@openbot/contracts/team-protocol/claude-api-key-v1";

export type AgentAccountChoice = Parameters<typeof agentNextProviderAccountId>[0] & { provider: string };

export function agentAccountUse(agents: readonly AgentAccountChoice[], providers: AgentStatus["providers"]) {
  const leftOut = new Map<string, readonly string[]>(
    (providers ?? []).flatMap((row) => (row.accountPool ? [[row.id, row.accountPool.leftOut] as const] : [])),
  );
  const used = new Set<string>();
  const pooled = new Set<string>();
  for (const agent of agents) {
    used.add(`${agent.provider}\n${agent.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID}`);
    used.add(
      `${agent.pendingRuntime?.provider ?? agent.provider}\n${agentNextProviderAccountId(agent) ?? DEFAULT_PROVIDER_ACCOUNT_ID}`,
    );
    if (leftOut.has(agent.provider) && agent.providerAccountId !== CLAUDE_API_KEY_ACCOUNT_ID)
      pooled.add(agent.provider);
  }
  return (provider: string, accountId: string) =>
    used.has(`${provider}\n${accountId}`) ||
    (pooled.has(provider) && leftOut.get(provider)?.includes(accountId) === false);
}
