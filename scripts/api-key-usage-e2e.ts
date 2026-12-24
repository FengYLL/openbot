import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { AccountUsageLimit } from "@openbot/contracts/ipc";
import { withUsageEvent } from "@openbot/team-client/plan-limits";
import { Effect } from "effect";
import { normalizeAccountUsage } from "../src/backend/agent/account-usage";
import { readDeepSeekUsage, readOpenRouterUsage } from "../src/backend/api-key-usage";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { type MistralConnection, readMistralUsage } from "../src/backend/mistral-usage";

const OUT = resolve(import.meta.dirname, "../.openbot-build/api-key-usage-e2e");
const OPENROUTER_KEY = "https://openrouter.ai/api/v1/key";
const OPENROUTER_CREDITS = "https://openrouter.ai/api/v1/credits";
const DEEPSEEK_BALANCE = "https://api.deepseek.com/user/balance";
const RESETS_AT = "2027-01-01T00:00:00.000Z";
const KEY = "fake-usage-key";

type Answers = Readonly<Record<string, { status: number; body: unknown }>>;

let answers: Answers = {};
let sent: string[] = [];
const cases: { name: string; sent: readonly string[]; limit: AccountUsageLimit | null }[] = [];
let passed = false;
const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
  async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const answer = answers[url];
    if (!answer) throw new Error(`Unexpected request to ${url}.`);
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${KEY}`);
    assert.equal(init?.redirect, "error", "a redirect must not carry the key to another host");
    sent.push(url);
    return Response.json(answer.body, { status: answer.status });
  },
  { preconnect: realFetch.preconnect },
);

const ok = (body: unknown) => ({ status: 200, body });
const refused = { status: 403, body: { error: { message: "refused" } } };
const openRouterKey = (data: object) =>
  ok({ data: { limit: null, limit_remaining: null, limit_reset: null, usage_monthly: 7.25, ...data } });

async function readLimit(name: string, read: typeof readOpenRouterUsage | typeof readDeepSeekUsage, next: Answers) {
  answers = next;
  sent = [];
  const limit = normalizeAccountUsage(await runCauseEffect(read(KEY))).limits[0] ?? null;
  cases.push({ name, sent, limit });
  return limit;
}

try {
  const limited = await readLimit("openRouterKeyLimit", readOpenRouterUsage, {
    [OPENROUTER_KEY]: openRouterKey({ limit: 20, limit_remaining: 5, limit_reset: "monthly" }),
    [OPENROUTER_CREDITS]: refused,
  });
  assert.deepEqual(limited, {
    id: "openrouter",
    primary: { usedPercent: 75, windowDurationMins: 43_200, resetsAt: null },
    secondary: null,
    money: [{ kind: "spentThisMonth", amount: 7.25, currency: "USD" }],
  });

  const budget = await readLimit("openRouterBudgetAndBalance", readOpenRouterUsage, {
    [OPENROUTER_KEY]: openRouterKey({
      limit: 20,
      limit_remaining: 20,
      effective_budget: { limit_usd: 10, remaining_usd: 0, reset_interval: "daily", resets_at: RESETS_AT },
    }),
    [OPENROUTER_CREDITS]: ok({ data: { total_credits: 50, total_usage: 37.5 } }),
  });
  assert.deepEqual(budget?.primary, {
    usedPercent: 100,
    windowDurationMins: 1_440,
    resetsAt: Date.parse(RESETS_AT) / 1_000,
  });
  assert.deepEqual(budget?.money, [
    { kind: "balance", amount: 12.5, currency: "USD" },
    { kind: "spentThisMonth", amount: 7.25, currency: "USD" },
  ]);

  const unlimited = await readLimit("openRouterNoLimit", readOpenRouterUsage, {
    [OPENROUTER_KEY]: openRouterKey({}),
    [OPENROUTER_CREDITS]: { status: 500, body: {} },
  });
  assert.equal(unlimited?.primary, null);
  assert.equal(unlimited?.money?.length, 1, "a failed balance read keeps the spend and shows no zero balance");

  const refusedKey = await readLimit("openRouterRefused", readOpenRouterUsage, {
    [OPENROUTER_KEY]: { status: 401, body: {} },
    [OPENROUTER_CREDITS]: { status: 401, body: {} },
  });
  assert.equal(refusedKey, null);

  const deepSeek = await readLimit("deepSeekBalances", readDeepSeekUsage, {
    [DEEPSEEK_BALANCE]: ok({
      is_available: true,
      balance_infos: [
        { currency: "CNY", total_balance: "110.00", granted_balance: "10.00", topped_up_balance: "100.00" },
        { currency: "USD", total_balance: "-0.42", granted_balance: "0", topped_up_balance: "-0.42" },
      ],
    }),
  });
  assert.deepEqual(deepSeek?.money, [
    { kind: "balance", amount: 110, currency: "CNY" },
    { kind: "balance", amount: -0.42, currency: "USD" },
  ]);

  for (const answer of [{ status: 503, body: {} }, ok({ balance_infos: [{ currency: "USD", total_balance: "n/a" }] })])
    await assert.rejects(
      readLimit("deepSeekFailed", readDeepSeekUsage, { [DEEPSEEK_BALANCE]: answer }),
      "a failed or malformed read is an error, not a zero balance",
    );

  const closed: string[] = [];
  let openLate: (session: { sessionId: string }) => void = () => undefined;
  let markClosed: () => void = () => undefined;
  const lateClosed = new Promise<void>((resolveClosed) => {
    markClosed = resolveClosed;
  });
  const silentConnection: MistralConnection = {
    newSession: () =>
      new Promise((open) => {
        openLate = open;
      }),
    extMethod: async () => ({}),
    closeSession: async ({ sessionId }) => {
      closed.push(sessionId);
      markClosed();
      return {};
    },
  };
  const silent = await runCauseEffect(
    readMistralUsage(silentConnection, "/").pipe(
      Effect.timeoutOrElse({ duration: 100, orElse: () => Effect.succeed("timed out" as const) }),
    ),
  );
  assert.equal(silent, "timed out", "a Vibe that does not answer cannot hold the usage read");
  openLate({ sessionId: "late" });
  await lateClosed;
  assert.deepEqual(closed, ["late"], "a session that opens after the timeout closes");

  const balance = { id: "deepseek", primary: null, secondary: null } as const;
  const money = [{ kind: "balance" as const, amount: 5, currency: "USD" }];
  assert.deepEqual(
    withUsageEvent({ limits: [{ ...balance, money }] }, { limits: [{ ...balance, readFailed: true }] }).limits,
    [{ ...balance, money }],
    "a failed read keeps the last balance",
  );

  passed = true;
} finally {
  globalThis.fetch = realFetch;
  await mkdir(OUT, { recursive: true });
  await writeFile(resolve(OUT, "report.json"), `${JSON.stringify({ passed, cases }, null, 2)}\n`);
}
process.stdout.write(`API key usage E2E passed. Report: ${resolve(OUT, "report.json")}\n`);
