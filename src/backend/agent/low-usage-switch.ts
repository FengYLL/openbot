import type { AccountUsageWindow, AgentModelChoice, AgentSummary } from "@openbot/contracts/ipc";
import type { AgentProvider } from "../agent-client";
import { RESET_GRACE_MS } from "./model-recovery";
import { agentProviderAccount } from "./thread-items";

export const LOW_USAGE_RETURN_CAUSE = "low-usage";
const LATE_READING_MARGIN_PERCENT = 10;
const SAME_RESET_SECONDS = 10 * 60;

export type UsageLeft = "enough" | "low" | "reading" | "unknown";

export interface LowUsageSwitchHooks {
  accounts(agent: AgentSummary, choice: AgentModelChoice): readonly AgentModelChoice[];
  windows(choice: AgentModelChoice): readonly AccountUsageWindow[] | null;
  readWhenStale(provider: AgentProvider): void;
  reading(provider: AgentProvider): boolean;
}

export class LowUsageSwitch {
  readonly #hooks: LowUsageSwitchHooks;
  readonly #chosen = new Map<string, AgentModelChoice>();
  readonly #lowWindows = new Map<string, readonly AccountUsageWindow[]>();

  constructor(hooks: LowUsageSwitchHooks) {
    this.#hooks = hooks;
  }

  refresh(agent: AgentSummary): void {
    if (switchPercent(agent) !== undefined) this.#hooks.readWhenStale((agent.usageLimitReturn ?? agent).provider);
  }

  left(agent: AgentSummary, choice: AgentModelChoice): UsageLeft {
    const percent = switchPercent(agent);
    if (percent === undefined) return "enough";
    const accounts = this.#hooks.accounts(agent, choice).map((account) => {
      const windows = this.#hooks.windows(account);
      return windows && this.#isLow(account, windows, percent);
    });
    if (accounts.includes(false)) return "enough";
    if (!accounts.includes(null)) return "low";
    return this.#hooks.reading(choice.provider) ? "reading" : "unknown";
  }

  leaves(agent: AgentSummary, current: AgentModelChoice): boolean {
    const left = this.left(agent, current);
    if (left === "enough") this.#chosen.delete(agent.id);
    const chosen = this.#chosen.get(agent.id);
    return left === "low" && !(chosen?.provider === current.provider && chosen.model === current.model);
  }

  chosen(agent: AgentSummary, choice: AgentModelChoice): void {
    if (this.left(agent, choice) === "enough") this.#chosen.delete(agent.id);
    else this.#chosen.set(agent.id, choice);
  }

  #isLow(account: AgentModelChoice, windows: readonly AccountUsageWindow[], percent: number): boolean {
    const key = JSON.stringify([account.provider, agentProviderAccount(account), account.model, percent]);
    const seen = this.#lowWindows.get(key) ?? [];
    const low = windows.filter(
      (window) =>
        hasAtMost(window, percent, 0) ||
        (hasAtMost(window, percent + LATE_READING_MARGIN_PERCENT, RESET_GRACE_MS) &&
          seen.some((earlier) => sameWindow(earlier, window))),
    );
    if (low.length > 0) this.#lowWindows.set(key, low);
    else this.#lowWindows.delete(key);
    return low.length > 0;
  }
}

function switchPercent(agent: AgentSummary): number | undefined {
  return agent.backupModels?.automatic ? agent.backupModels.switchAtPercentLeft : undefined;
}

function hasAtMost({ usedPercent, resetsAt }: AccountUsageWindow, percentLeft: number, resetGraceMs: number): boolean {
  return 100 - usedPercent <= percentLeft && (resetsAt === null || resetsAt * 1_000 + resetGraceMs > Date.now());
}

function sameWindow(left: AccountUsageWindow, right: AccountUsageWindow): boolean {
  return (
    left.windowDurationMins === right.windowDurationMins &&
    (left.resetsAt === null || right.resetsAt === null
      ? left.resetsAt === right.resetsAt
      : Math.abs(left.resetsAt - right.resetsAt) < SAME_RESET_SECONDS)
  );
}
