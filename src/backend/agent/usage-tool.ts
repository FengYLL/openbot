import {
  type AccountUsage,
  type AgentProviderStatus,
  type AgentSummary,
  DEFAULT_PROVIDER_ACCOUNT_ID,
} from "@openbot/contracts/ipc";
import { usageWithoutMoney } from "@openbot/contracts/team-protocol/usage-money-v1";
import { type PlanLimitListedWindow, planLimitRows, planLimitWindowKind } from "@openbot/team-client/plan-limits";
import { z } from "zod";
import { type AgentAccountChoice, agentAccountUse } from "./agent-account-use";

export const READ_USAGE_TOOL = "read_usage";

export const readUsageToolSchema = z.object({}).strict();

export interface UsageToolRequest {
  usage: AccountUsage;
  statuses: readonly AgentProviderStatus[];
  reader: Pick<AgentSummary, "provider" | "providerAccountId">;
  onlyAccountsOf: readonly AgentAccountChoice[] | null;
}

export function usageOfAccounts({
  usage,
  statuses,
  onlyAccountsOf,
}: Pick<UsageToolRequest, "usage" | "statuses" | "onlyAccountsOf">): AccountUsage {
  if (!onlyAccountsOf) return usage;
  const mayRead = agentAccountUse(onlyAccountsOf, [...statuses]);
  return {
    limits: usageWithoutMoney(usage).limits.filter(
      (limit) => limit.accountId === undefined || mayRead(limit.id, limit.accountId),
    ),
  };
}

export function usageToolPayload({ usage, statuses, reader, onlyAccountsOf }: UsageToolRequest) {
  const rows = planLimitRows(usageOfAccounts({ usage, statuses, onlyAccountsOf }));
  const read = new Set<string>(rows.map((row) => row.provider));
  return {
    accounts: rows.map((row) => {
      const id = row.accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
      const label = statuses
        .find((status) => status.id === row.provider)
        ?.accounts?.find((account) => account.id === id)?.label;
      const yours =
        reader.provider === row.provider && (reader.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID) === id;
      return {
        provider: row.provider,
        providerAccountId: id,
        ...(label && !onlyAccountsOf ? { label } : {}),
        ...(yours ? { yours: true as const } : {}),
        ...(row.unavailable ? { unavailable: row.unavailable } : { windows: row.listedWindows.map(usageWindow) }),
        ...(row.money.length > 0 ? { money: row.money } : {}),
      };
    }),
    notReported: statuses
      .filter((status) => !status.off && status.state === "available" && !read.has(status.id))
      .map((status) => status.id),
  };
}

function usageWindow(window: PlanLimitListedWindow) {
  return {
    window: windowName(window.durationMins),
    ...(window.group ? { models: window.group.name } : window.pool ? { models: window.pool } : {}),
    percentLeft: window.remainingPercent,
    resetsAt: window.resetsAt === null ? null : new Date(window.resetsAt * 1_000).toISOString(),
  };
}

function windowName(durationMins: number | null): string {
  const name = planLimitWindowKind(durationMins);
  switch (name.kind) {
    case "fiveHour":
      return "5 hours";
    case "hours":
      return `${name.hours} hours`;
    case "minutes":
      return `${name.minutes} minutes`;
    default:
      return name.kind;
  }
}
