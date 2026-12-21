import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Result } from "effect";
import { withStartModels } from "../src/backend/acp-client";
import { ConversationRuntime } from "../src/backend/agent/conversation-runtime";
import { ProviderRuntime } from "../src/backend/agent/provider-runtime";
import type { AgentClient } from "../src/backend/agent-client";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { decodeModelListResponse } from "../src/backend/protocol";
import {
  BUILT_IN_PROVIDER_DRIVERS,
  NO_PROVIDER_CREDENTIALS,
  requireProviderDriver,
} from "../src/backend/provider-drivers";
import { installFakeAgent, stopClients, waitForProvider } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/antigravity-empty-models-e2e");

const LOAD_CODE_ASSIST =
  'failed to get load code assist response: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": ';
const TLS_TIMEOUT = `${LOAD_CODE_ASSIST}net/http: TLS handshake timeout`;
const NETWORK_FAILURES = [
  TLS_TIMEOUT,
  `${LOAD_CODE_ASSIST}unexpected EOF`,
  `${LOAD_CODE_ASSIST}EOF`,
  `${LOAD_CODE_ASSIST}proxyconnect tcp: dial tcp: lookup proxy.example on 127.0.0.53:53: no such host`,
  "failed to get load code assist response: context deadline exceeded",
];
const REFUSAL =
  "failed to get load code assist response: UNAUTHENTICATED (code 401): Request had invalid authentication credentials.";
const NO_MODELS = sourceText("error.provider.geminiNoModels");
const TRIES_AGAIN = sourceText("error.provider.serviceUnreachable", { provider: "Gemini" });
const STOPPED_TRYING = sourceText("error.provider.serviceUnreachableRefresh", { provider: "Gemini" });
const FIRST_RETRY_MS = 5_000;
const ALL_RETRIES_MS = 35_000;

interface StartResult {
  sessions: number;
  models: string[];
  error: string | null;
}

interface OutageResult {
  first: ProviderView;
  end: ProviderView;
  afterRequest?: ProviderView;
}

interface ProviderView {
  state: string | undefined;
  message: string | null | undefined;
  starts: number;
  errors: number;
}

interface Report {
  passed: boolean;
  networkCause?: StartResult;
  refusal?: StartResult;
  refusalAndNetwork?: StartResult;
  otherProcessLog?: StartResult;
  shortOutage?: OutageResult;
  longOutage?: OutageResult;
  refusedAccount?: OutageResult;
  emptyOnce?: StartResult;
  alwaysEmpty?: StartResult;
}

const root = await mkdtemp(join(tmpdir(), "openbot-antigravity-empty-models-e2e-"));
process.env.GEMINI_HOME = join(root, "gemini");
const report: Report = { passed: false };
const clients: AgentClient[] = [];

async function startAntigravity(
  name: string,
  emptySessions: number,
  failures: readonly string[] = [],
  env: Readonly<Record<string, string>> = {},
): Promise<StartResult> {
  const executable = join(root, name, "bin", "antigravity");
  const sessionLog = join(root, name, "sessions.log");
  const failureFile = join(root, name, "failures");
  await installFakeAgent(executable, "antigravity-empty-models", {
    FAKE_ANTIGRAVITY_EMPTY_SESSIONS: String(emptySessions),
    FAKE_ANTIGRAVITY_SESSION_LOG: sessionLog,
    FAKE_ANTIGRAVITY_FAILURE_FILE: failureFile,
    ...env,
  });
  await writeFile(failureFile, failures.join("\n"));
  const client = requireProviderDriver("antigravity").createClient(
    { executable, version: "1.5.18", source: "managed" },
    10_000,
    NO_PROVIDER_CREDENTIALS,
  );
  clients.push(client);
  client.start();
  const listed = await Effect.runPromise(
    Effect.result(client.request("model/list", withStartModels({}), decodeModelListResponse)),
  );
  const sessions = (await readFile(sessionLog, "utf8").catch(() => "")).split("\n").filter(Boolean).length;
  if (Result.isSuccess(listed))
    return { sessions, models: listed.success.data.map((model) => model.model ?? ""), error: null };
  const cause = listed.failure.cause;
  return { sessions, models: [], error: cause instanceof Error ? cause.message : String(cause) };
}

async function runOutage(
  name: string,
  failure: string,
  during: (runtime: ProviderRuntime, view: () => ProviderView, endOutage: () => Promise<void>) => Promise<OutageResult>,
): Promise<OutageResult> {
  const folder = join(root, name);
  const executable = join(folder, "bin", "antigravity");
  const failureFile = join(folder, "failures");
  await installFakeAgent(executable, "antigravity-empty-models", { FAKE_ANTIGRAVITY_FAILURE_FILE: failureFile });
  await writeFile(failureFile, failure);
  const store = new AgentStore(
    join(folder, "profile"),
    join(folder, "home"),
    new OpenBotDatabase(join(folder, "profile")),
  );
  let starts = 0;
  let errors = 0;
  const runtime = new ProviderRuntime({
    offProviders: BUILT_IN_PROVIDER_DRIVERS.map((driver) => driver.id).filter((id) => id !== "antigravity"),
    conversation: new ConversationRuntime(
      store,
      () => undefined,
      () => store.list(),
    ),
    hooks: {
      bindClient: () => {
        starts += 1;
      },
      onProvidersReady: () => Effect.void,
      onProviderLost: () => undefined,
      onClientStopped: () => Effect.void,
      isStopping: () => false,
      isProviderBusy: () => false,
      isAgentBusy: () => false,
      isProviderAssigned: () => true,
      onAgentClientLost: () => Effect.void,
      sharedRoot: () => join(folder, "shared"),
      onProviderResumed: () => undefined,
      onProviderActivated: () => Effect.void,
      captureConfigRevision: () => 0,
    },
    emit: () => undefined,
    emitError: () => {
      errors += 1;
    },
    requestTimeoutMs: 10_000,
    preferredProvider: "antigravity",
    clientFactory: null,
    bundledExecutables: { antigravity: executable },
    credentials: NO_PROVIDER_CREDENTIALS,
    redactMcp: (text) => text,
  });
  const view = (): ProviderView => {
    const row = runtime.status().providers?.find((candidate) => candidate.id === "antigravity");
    return { state: row?.state, message: row?.message, starts, errors };
  };
  try {
    await runCauseEffect(runtime.start());
    return await during(runtime, view, () => rm(failureFile, { force: true }));
  } finally {
    for (const client of await runCauseEffect(runtime.dispose())) await runCauseEffect(client.stop());
    store.database.close();
  }
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

try {
  const outages = Promise.all([
    runOutage("short-outage", TLS_TIMEOUT, async (_runtime, view, endOutage) => {
      const first = view();
      await endOutage();
      await waitForProvider("Gemini to start again by itself", () => view().state === "available");
      return { first, end: view() };
    }),
    runOutage("long-outage", TLS_TIMEOUT, async (runtime, view, endOutage) => {
      const first = view();
      await waitForProvider(
        "the last start retry to fail",
        () => view().state === "error" && view().message === STOPPED_TRYING,
        ALL_RETRIES_MS + 20_000,
      );
      const end = view();
      await endOutage();
      await runCauseEffect(runtime.ensureProvider("antigravity"));
      return { first, end, afterRequest: view() };
    }),
    runOutage("refused-account", REFUSAL, async (_runtime, view) => {
      const first = view();
      await pause(FIRST_RETRY_MS + 3_000);
      return { first, end: view() };
    }),
  ]);
  outages.catch(() => undefined);

  report.emptyOnce = await startAntigravity("empty-once", 1);
  assert.equal(report.emptyOnce.error, null, "Gemini starts when its second model list has models.");
  assert.deepEqual(report.emptyOnce.models, ["gemini-4-carbon", "gemini-4-argon"], "The second model list is used.");
  assert.equal(report.emptyOnce.sessions, 2, "OpenBot asks Gemini for its models one more time.");

  report.alwaysEmpty = await startAntigravity("always-empty", Number.MAX_SAFE_INTEGER);
  assert.equal(report.alwaysEmpty.sessions, 2, "OpenBot asks Gemini again only once.");
  assert.ok(
    report.alwaysEmpty.error?.startsWith(sourceText("error.provider.geminiNoModels")),
    "The error tells the user what to do in plain words.",
  );
  assert.ok(
    !report.alwaysEmpty.error?.includes(sourceText("error.provider.acpNoModels")),
    "The error has no protocol words.",
  );

  report.networkCause = { sessions: 0, models: [], error: null };
  for (const [index, failure] of NETWORK_FAILURES.entries()) {
    report.networkCause = await startAntigravity(`network-${index}`, 0, [failure]);
    assert.equal(report.networkCause.error, STOPPED_TRYING, `A network failure is named: ${failure}`);
  }

  report.refusal = await startAntigravity("refusal", 0, [REFUSAL]);
  assert.equal(report.refusal.error, NO_MODELS, "A refused account keeps the sign-in text.");

  report.refusalAndNetwork = await startAntigravity("refusal-and-network", 0, [REFUSAL, TLS_TIMEOUT]);
  assert.equal(report.refusalAndNetwork.error, NO_MODELS, "A refusal wins over a network failure in the same start.");

  report.otherProcessLog = await startAntigravity("other-process-log", 0, [TLS_TIMEOUT], {
    FAKE_ANTIGRAVITY_LOG_PID: "1",
  });
  assert.equal(report.otherProcessLog.error, NO_MODELS, "The log of another Gemini process does not decide.");

  [report.shortOutage, report.longOutage, report.refusedAccount] = await outages;
  assert.equal(report.shortOutage.first.state, "error");
  assert.equal(report.shortOutage.first.message, TRIES_AGAIN, "The text says that OpenBot tries again.");
  assert.equal(report.shortOutage.end.starts, 2, "Gemini starts again one time after a short outage.");
  assert.equal(report.longOutage.end.starts, 4, "Gemini gets all 3 start retries.");
  assert.equal(report.longOutage.end.errors, 4, "Each failed start is reported once.");
  assert.equal(
    report.longOutage.afterRequest?.state,
    "available",
    "The next request starts Gemini after a long outage.",
  );
  assert.equal(report.refusedAccount.first.message, NO_MODELS);
  assert.deepEqual(report.refusedAccount.end, report.refusedAccount.first, "A refused account gets no start retry.");

  report.passed = true;
} finally {
  await stopClients(clients);
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
