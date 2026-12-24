import type { ClientSideConnection } from "@agentclientprotocol/sdk";
import { Effect, Option, Schema } from "effect";
import { isMethodNotFound } from "./acp-configuration";
import type { AccountRateLimitsReadResult, AccountRateLimitWindowResult } from "./protocol";
import { providerCall } from "./provider-client-effects";

const WEEKLY_WINDOW_MINS = 10_080;
const MONTHLY_WINDOW_MINS = 43_200;

const NO_USAGE: AccountRateLimitsReadResult = { rateLimits: null, rateLimitsByLimitId: null };

const ResetTime = Schema.optional(Schema.NullOr(Schema.String));
const VibeAccount = Schema.Struct({
  budget: Schema.Struct({
    usagePercentage: Schema.Finite,
    resetAt: ResetTime,
    paygEnabled: Schema.optional(Schema.Boolean),
    windows: Schema.optional(
      Schema.Array(Schema.Struct({ name: Schema.String, usagePercentage: Schema.Finite, resetsAt: ResetTime })),
    ),
  }),
});

export type MistralConnection = Pick<ClientSideConnection, "newSession" | "extMethod" | "closeSession">;

export const readMistralUsage = (connection: MistralConnection, cwd: string) =>
  Effect.suspend(() => {
    const opened = connection.newSession({ cwd, mcpServers: [] });
    const closeWhenOpened = Effect.sync(() => {
      void opened.then(({ sessionId }) => connection.closeSession({ sessionId })).catch(() => undefined);
    });
    return providerCall(() => opened).pipe(
      Effect.flatMap(({ sessionId }) => providerCall(() => connection.extMethod("_account/read", { sessionId }))),
      Effect.ensuring(closeWhenOpened),
    );
  }).pipe(
    Effect.map(mistralRateLimits),
    Effect.catch((failure) => (isMethodNotFound(failure.cause) ? Effect.succeed(NO_USAGE) : Effect.fail(failure))),
  );

function mistralRateLimits(value: unknown): AccountRateLimitsReadResult {
  const account = Schema.decodeUnknownOption(VibeAccount)(value);
  if (Option.isNone(account)) return NO_USAGE;
  const { budget } = account.value;
  const week = budget.windows?.find((window) => window.name === "week");
  return {
    rateLimits: {
      limitId: "mistral",
      primary: week ? budgetWindow(week.usagePercentage, WEEKLY_WINDOW_MINS, week.resetsAt) : null,
      secondary: budgetWindow(budget.usagePercentage, MONTHLY_WINDOW_MINS, budget.resetAt),
      credits: { available: budget.paygEnabled === true },
    },
    rateLimitsByLimitId: null,
  };
}

function budgetWindow(
  usedPercent: number,
  windowDurationMins: number,
  resetsAt: string | null | undefined,
): AccountRateLimitWindowResult {
  const resetMs = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  return { usedPercent, windowDurationMins, resetsAt: Number.isFinite(resetMs) ? resetMs / 1_000 : null };
}
