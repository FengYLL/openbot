import type { AccountUsageMoney } from "@openbot/contracts/ipc";
import { isUsageCurrency } from "@openbot/contracts/ipc";
import { Effect, Option, Schema } from "effect";
import type { AccountRateLimitsReadResult, AccountRateLimitWindowResult } from "./protocol";
import { withUsageFetch } from "./usage-fetch";

const OPENROUTER_KEY_URL = "https://openrouter.ai/api/v1/key";
const OPENROUTER_CREDITS_URL = "https://openrouter.ai/api/v1/credits";
const DEEPSEEK_BALANCE_URL = "https://api.deepseek.com/user/balance";
const REQUEST_TIMEOUT_MS = 10_000;

const NO_USAGE: AccountRateLimitsReadResult = { rateLimits: null, rateLimitsByLimitId: null };

class ApiKeyUsageFailed extends Schema.TaggedError<ApiKeyUsageFailed>()("ApiKeyUsageFailed", {
  cause: Schema.Defect(),
}) {}

const readWithKey = (url: string, key: string) =>
  withUsageFetch(url, (fetch) =>
    Effect.gen(function* () {
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          fetch({
            headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
          }),
        catch: (cause) => new ApiKeyUsageFailed({ cause }),
      });
      if (response.status === 401 || response.status === 403) return null;
      if (!response.ok)
        return yield* new ApiKeyUsageFailed({ cause: new Error(`Usage returned HTTP ${response.status}.`) });
      return yield* Effect.tryPromise({
        try: (): Promise<unknown> => response.json(),
        catch: (cause) => new ApiKeyUsageFailed({ cause }),
      });
    }),
  );

const ResetInterval = Schema.NullOr(Schema.String);
const OpenRouterKey = Schema.Struct({
  data: Schema.Struct({
    limit: Schema.NullOr(Schema.Finite),
    limit_remaining: Schema.NullOr(Schema.Finite),
    limit_reset: Schema.optional(ResetInterval),
    usage_monthly: Schema.Finite,
    effective_budget: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          limit_usd: Schema.Finite,
          remaining_usd: Schema.Finite,
          reset_interval: ResetInterval,
          resets_at: Schema.NullOr(Schema.String),
        }),
      ),
    ),
  }),
});
const OpenRouterCredits = Schema.Struct({
  data: Schema.Struct({ total_credits: Schema.Finite, total_usage: Schema.Finite }),
});

const INTERVAL_MINS: Readonly<Record<string, number>> = { daily: 1_440, weekly: 10_080, monthly: 43_200 };

export const readOpenRouterUsage = Effect.fn("OpenRouter.readUsage")(function* (key: string) {
  const [keyBody, creditsBody] = yield* Effect.all(
    [
      readWithKey(OPENROUTER_KEY_URL, key),
      readWithKey(OPENROUTER_CREDITS_URL, key).pipe(Effect.orElseSucceed(() => null)),
    ],
    { concurrency: "unbounded" },
  );
  if (keyBody === null) return NO_USAGE;
  const { data } = yield* Schema.decodeUnknownEffect(OpenRouterKey)(keyBody).pipe(
    Effect.mapError((cause) => new ApiKeyUsageFailed({ cause })),
  );
  const credits = Option.getOrUndefined(Schema.decodeUnknownOption(OpenRouterCredits)(creditsBody))?.data;
  return {
    rateLimits: { limitId: "openrouter", primary: openRouterWindow(data), secondary: null },
    rateLimitsByLimitId: null,
    money: [
      ...(credits
        ? [{ kind: "balance" as const, amount: credits.total_credits - credits.total_usage, currency: "USD" }]
        : []),
      { kind: "spentThisMonth" as const, amount: data.usage_monthly, currency: "USD" },
    ],
  } satisfies AccountRateLimitsReadResult;
});

function openRouterWindow(data: (typeof OpenRouterKey.Type)["data"]): AccountRateLimitWindowResult | null {
  const budget = data.effective_budget;
  if (budget) return spendWindow(budget.limit_usd, budget.remaining_usd, budget.reset_interval, budget.resets_at);
  if (data.limit === null || data.limit_remaining === null) return null;
  return spendWindow(data.limit, data.limit_remaining, data.limit_reset ?? null, null);
}

function spendWindow(
  limit: number,
  remaining: number,
  interval: string | null,
  resetsAt: string | null,
): AccountRateLimitWindowResult {
  const resetMs = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  return {
    usedPercent: remaining <= 0 || limit <= 0 ? 100 : Math.max(0, (1 - remaining / limit) * 100),
    windowDurationMins: interval ? (INTERVAL_MINS[interval] ?? null) : null,
    resetsAt: Number.isFinite(resetMs) ? resetMs / 1_000 : null,
  };
}

const DeepSeekBalance = Schema.Struct({
  balance_infos: Schema.Array(Schema.Struct({ currency: Schema.String, total_balance: Schema.FiniteFromString })),
});

export const readDeepSeekUsage = Effect.fn("DeepSeek.readUsage")(function* (key: string) {
  const body = yield* readWithKey(DEEPSEEK_BALANCE_URL, key);
  if (body === null) return NO_USAGE;
  const { balance_infos } = yield* Schema.decodeUnknownEffect(DeepSeekBalance)(body).pipe(
    Effect.mapError((cause) => new ApiKeyUsageFailed({ cause })),
  );
  const money = balance_infos
    .filter((balance) => isUsageCurrency(balance.currency))
    .map(({ currency, total_balance }): AccountUsageMoney => ({ kind: "balance", amount: total_balance, currency }));
  return {
    rateLimits: { limitId: "deepseek", primary: null, secondary: null },
    rateLimitsByLimitId: null,
    money,
  } satisfies AccountRateLimitsReadResult;
});
