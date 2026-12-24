import { accountUsageHasReading } from "../agent-providers";
import type { AccountUsage } from "../ipc-agent-status";
import { isAccountUsageMoneyList } from "../ipc-agent-status";
import { isDynamicRecord } from "../runtime-values";
import type { TeamProtocolV8BaseJsonValue } from "./v8-base";

export const TEAM_USAGE_MONEY_CAPABILITY = "usage-money-v1";

export function usageWithoutMoney(usage: AccountUsage): AccountUsage {
  if (!usage.limits.some((limit) => limit.money)) return usage;
  return {
    ...usage,
    limits: usage.limits.flatMap(({ money, ...limit }) => (money && !accountUsageHasReading(limit) ? [] : [limit])),
  };
}

export function withUsageMoney(
  projected: TeamProtocolV8BaseJsonValue,
  source: unknown,
  sending = false,
): TeamProtocolV8BaseJsonValue {
  if (!isDynamicRecord(projected) || !Array.isArray(projected.limits)) return projected;
  if (!isDynamicRecord(source) || !Array.isArray(source.limits)) return projected;
  const sourceLimits: unknown[] = source.limits;
  const limits = projected.limits.map((limit, index) => {
    const from = sourceLimits[index];
    if (!isDynamicRecord(limit) || !isDynamicRecord(from) || from.money === undefined) return limit;
    if (from.id !== limit.id) return limit;
    if (isAccountUsageMoneyList(from.money))
      return { ...limit, money: from.money.map(({ kind, amount, currency }) => ({ kind, amount, currency })) };
    if (sending) return limit;
    throw new Error("Invalid usage money.");
  });
  return { ...projected, limits };
}

export function withUsageEventMoney(
  projected: TeamProtocolV8BaseJsonValue,
  source: unknown,
  sending = false,
): TeamProtocolV8BaseJsonValue {
  if (!isDynamicRecord(projected) || projected.type !== "usage-changed" || !isDynamicRecord(source)) return projected;
  if (projected.usage === undefined) return projected;
  return { ...projected, usage: withUsageMoney(projected.usage, source.usage, sending) };
}
