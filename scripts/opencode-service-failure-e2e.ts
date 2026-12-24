import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sourceText } from "@openbot/i18n/source";
import { isCauseCode } from "@openbot/telemetry";
import { Effect } from "effect";
import { shownFailureDetail } from "../src/backend/acp-flavor";
import { ConversationRuntime } from "../src/backend/agent/conversation-runtime";
import { CONTINUED_REQUEST_NOTE, withoutTurnContext } from "../src/backend/agent/developer-instructions";
import {
  generateTextWithoutTools,
  ProfileGenerationFailed,
  ProviderReportedError,
} from "../src/backend/agent/profile-generation";
import { providerResetDelayMs, reportedRetryAfter } from "../src/backend/agent/provider-diagnostics";
import { ProviderRuntime } from "../src/backend/agent/provider-runtime";
import { refusedSessionFailure } from "../src/backend/agent/thread-items";
import { FAILOVER_CAUSES } from "../src/backend/agent/turn-lifecycle";
import { USAGE_LIMIT_METHOD } from "../src/backend/agent/usage-limit-gate";
import { workflowGenerationError } from "../src/backend/agent/workflow-generation-error";
import { type AgentClient, ProviderModelNotOfferedError } from "../src/backend/agent-client";
import { AgentStore } from "../src/backend/agent-store";
import type { AgentCliInfo } from "../src/backend/cli";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { type AppServerNotification, isRecord } from "../src/backend/protocol";
import {
  BUILT_IN_PROVIDER_DRIVERS,
  NO_PROVIDER_CREDENTIALS,
  requireProviderDriver,
} from "../src/backend/provider-drivers";
import { installFakeAgent, readJsonl, runTurn, startThread, stopClients } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/opencode-service-failure-e2e");
const WAIT_MS = 30_000;
const CUSTOM_MODEL = "cc/claude-sonnet-5-5";
const LOADING_REFUSAL_MS = 4_500;

interface StartReport {
  state: string | undefined;
  message: string | null | undefined;
  starts: number;
  activationFailures: number;
}

interface ModelReport {
  refusals: number;
  prompts: number;
  notOffered: boolean;
  durationMs: number;
}

interface EffortGoneReport {
  status: string | null;
  error: string | null;
  reply: string;
  prompts: string[];
  sets: string[];
}

interface InvalidRequestReport {
  status: number;
  reason: string;
  newSession: boolean;
  error: string | null;
  causes: unknown[];
}

interface Report {
  passed: boolean;
  turn?: { error: string };
  oversizedEvent?: { error: string };
  workflowSteps?: Record<string, string>;
  usageLimits?: Record<string, string[]>;
  resetDelays?: Record<string, number | null>;
  storageFailure?: { error: string; diagnostics: string[] };
  providerLock?: { error: string | null };
  requestNotFound?: InvalidRequestReport[];
  slowPlugins?: StartReport;
  stuckPlugins?: StartReport;
  blockedLocalService?: StartReport;
  loadingModel?: ModelReport;
  goneModel?: ModelReport;
  stuckModel?: ModelReport;
  effortGone?: Record<string, EffortGoneReport>;
}

const root = await mkdtemp(join(tmpdir(), "openbot-opencode-service-failure-e2e-"));
const report: Report = { passed: false };
const clients: AgentClient[] = [];

async function waitFor(label: string, check: () => boolean): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((resume) => setTimeout(resume, 50));
  }
}

async function turnWithModelRefusals(name: string, refusals: number, refusalMs: number): Promise<ModelReport> {
  const folder = join(root, name);
  const log = join(folder, "fake.jsonl");
  const executable = join(folder, "bin", "opencode");
  await installFakeAgent(executable, "opencode-model-loading", {
    FAKE_LOG: log,
    FAKE_OPENCODE_MODEL_REFUSALS: String(refusals),
    FAKE_OPENCODE_REFUSAL_MS: String(refusalMs),
  });
  const client = requireProviderDriver("opencode").createClient(
    { executable, version: "2.6.6", source: "managed" },
    10_000,
    NO_PROVIDER_CREDENTIALS,
  );
  clients.push(client);
  client.start();
  const thread = await startThread(client, { cwd: folder });
  const startedAt = Date.now();
  const failure = await runTurn(client, thread, { model: CUSTOM_MODEL, timeoutMs: 60_000 }).then(
    () => null,
    (error: unknown) => error,
  );
  const durationMs = Date.now() - startedAt;
  if (failure !== null && !(failure instanceof ProviderModelNotOfferedError)) throw failure;
  const events = (await readJsonl<{ event: string }>(log)).map((entry) => entry.event);
  return {
    refusals: events.filter((event) => event === "model-refused").length,
    prompts: events.filter((event) => event === "prompt").length,
    notOffered: failure !== null,
    durationMs,
  };
}

async function turnWithGoneEffort(name: string, env: Record<string, string>): Promise<EffortGoneReport> {
  const folder = join(root, name);
  const log = join(folder, "fake.jsonl");
  const executable = join(folder, "bin", "opencode");
  await installFakeAgent(executable, "opencode-effort-gone", { FAKE_LOG: log, ...env });
  const client = requireProviderDriver("opencode").createClient(
    { executable, version: "2.4.5", source: "managed" },
    10_000,
    NO_PROVIDER_CREDENTIALS,
  );
  clients.push(client);
  client.start();
  const thread = await startThread(client, { cwd: folder });
  const model = "ollama/qwen38-64k:latest";
  const { status, error, reply } = await runTurn(client, thread, { model, effort: "medium", text: "List the files." });
  const events = await readJsonl<{ event: string; text?: string; configId?: string; value?: string }>(log);
  const firstPrompt = events.findIndex(({ event }) => event === "prompt");
  return {
    status,
    error,
    reply,
    prompts: events.flatMap(({ event, text }) => (event === "prompt" && text !== undefined ? [text] : [])),
    sets: events
      .slice(firstPrompt)
      .flatMap(({ event, configId, value }) => (event === "set" ? [`${configId}=${value}`] : [])),
  };
}

async function runInvalidRequestTurn(status: number, reason: string): Promise<InvalidRequestReport> {
  const folder = await mkdtemp(join(root, "opencode-invalid-request-"));
  const executable = join(folder, "bin", "opencode");
  await installFakeAgent(executable, "opencode-service-failure", {
    FAKE_OPENCODE_ERROR_NAME: "provider.invalid-request",
    FAKE_OPENCODE_ERROR_MESSAGE: `Internal error: ${reason}`,
    FAKE_OPENCODE_ERROR_STATUS: String(status),
  });
  const client = requireProviderDriver("opencode").createClient(
    { executable, version: "2.1.3", source: "managed" },
    10_000,
    NO_PROVIDER_CREDENTIALS,
  );
  clients.push(client);
  const causes: unknown[] = [];
  let refusedRequest = false;
  client.on("notification", (notification: AppServerNotification) => {
    if (notification.method !== "error" || !isRecord(notification.params)) return;
    causes.push(notification.params.causeCode);
    refusedRequest = notification.params.refusedRequest === true;
  });
  client.start();
  const workspace = join(folder, "workspace");
  await mkdir(workspace);
  const { error } = await runTurn(client, await startThread(client, { cwd: workspace }));
  const newSession = refusedRequest || refusedSessionFailure("opencode", error ?? "") !== null;
  return { status, reason, error, causes, newSession };
}

async function workflowStepError(
  name: string,
  env: Record<string, string>,
  provider: "opencode" | "antigravity" | "grok" = "opencode",
  closesOutputBeforeExit = false,
): Promise<[string, string]> {
  const executable = join(root, `step ${name}`, "bin", provider);
  await installFakeAgent(executable, "opencode-service-failure", env);
  if (closesOutputBeforeExit) {
    await rename(executable, `${executable}-agent`);
    await writeFile(executable, `#!/bin/sh\n"${executable}-agent" "$@"\nexec 1>&-\nsleep 0.7\nexit 1\n`);
    await chmod(executable, 0o755);
  }
  const client = requireProviderDriver(provider).createClient(
    { executable, version: "2.6.6", source: "managed" },
    10_000,
    NO_PROVIDER_CREDENTIALS,
  );
  clients.push(client);
  const failure = await Effect.runPromise(
    generateTextWithoutTools(
      client,
      {
        id: "opencode/big-pickle",
        provider,
        name: "Big Pickle",
        description: "",
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["medium"],
      },
      "Translate this line.",
    ).pipe(Effect.flip),
  );
  assert.ok(failure instanceof ProfileGenerationFailed, `The ${name} step fails as a generation.`);
  return [name, workflowGenerationError(failure.cause, provider)];
}

async function startWithActivationFailures(
  name: string,
  activationFailures: number,
  requestTimeoutMs: number,
  activationDelayMs: number,
  settled: (row: { state: string; message: string | null } | undefined) => boolean,
  activationError?: "server-unavailable",
  startCount = 1,
): Promise<StartReport> {
  const folder = join(root, name);
  const log = join(folder, "fake.jsonl");
  const executable = join(folder, "runtime", "opencode", "bin", "opencode");
  await installFakeAgent(executable, "opencode-plugin-activation", {
    FAKE_LOG: log,
    FAKE_OPENCODE_ACTIVATION_FAILURES: String(activationFailures),
    FAKE_OPENCODE_ACTIVATION_DELAY_MS: String(activationDelayMs),
    ...(activationError ? { FAKE_OPENCODE_ACTIVATION_ERROR: activationError } : {}),
  });
  const store = new AgentStore(
    join(folder, "profile"),
    join(folder, "home"),
    new OpenBotDatabase(join(folder, "profile")),
  );
  const providers = new ProviderRuntime({
    offProviders: BUILT_IN_PROVIDER_DRIVERS.map((driver) => driver.id).filter((id) => id !== "opencode"),
    conversation: new ConversationRuntime(
      store,
      () => undefined,
      () => store.list(),
    ),
    hooks: {
      bindClient: () => undefined,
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
    emitError: () => undefined,
    requestTimeoutMs,
    preferredProvider: "opencode",
    clientFactory: null,
    bundledExecutables: { opencode: executable },
    saveInstalledCliChoice: () => Effect.void,
    credentials: { ...NO_PROVIDER_CREDENTIALS, providerTempDirectory: join(folder, "temp") },
    redactMcp: (text) => text,
  });
  const row = () => providers.status().providers?.find((candidate) => candidate.id === "opencode");
  try {
    for (let start = 0; start < startCount; start++) {
      await runCauseEffect(providers.ensureProvider("opencode").pipe(Effect.ignore));
      await waitFor(`${name} to settle`, () => settled(row()));
    }
    const entries = await readJsonl<{ event: string }>(log);
    return {
      state: row()?.state,
      message: row()?.message,
      starts: entries.filter((entry) => entry.event === "start").length,
      activationFailures: entries.filter((entry) => entry.event === "plugins-activating").length,
    };
  } finally {
    for (const client of await runCauseEffect(providers.dispose())) await runCauseEffect(client.stop());
  }
}

try {
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const executable = join(root, "opencode", "bin", "opencode");
  await installFakeAgent(executable, "opencode-service-failure");
  const cli: AgentCliInfo = { executable, version: "2.1.3", source: "managed" };
  const client = requireProviderDriver("opencode").createClient(cli, 10_000, NO_PROVIDER_CREDENTIALS);
  clients.push(client);
  client.start();
  const { error } = await runTurn(client, await startThread(client, { cwd: workspace }));
  assert.equal(error, sourceText("error.provider.opencodeServiceFailure"), "A failed turn names OpenCode's service.");
  report.turn = { error };

  const oversizedExecutable = join(root, "opencode-oversized-event", "bin", "opencode");
  await installFakeAgent(oversizedExecutable, "opencode-service-failure", { FAKE_OPENCODE_ERROR_NAME: "SseError" });
  const oversizedClient = requireProviderDriver("opencode").createClient(
    { ...cli, executable: oversizedExecutable },
    10_000,
    NO_PROVIDER_CREDENTIALS,
  );
  clients.push(oversizedClient);
  oversizedClient.start();
  const { error: oversizedError } = await runTurn(
    oversizedClient,
    await startThread(oversizedClient, { cwd: workspace }),
  );
  assert.equal(
    oversizedError,
    sourceText("error.provider.opencodeEventTooLarge"),
    "A turn that OpenCode stopped for an oversized event names the large file.",
  );
  report.oversizedEvent = { error: oversizedError };

  const refusal = (errorName: string, message: string) => ({
    FAKE_OPENCODE_ERROR_NAME: errorName,
    FAKE_OPENCODE_ERROR_MESSAGE: `Internal error: ${message}`,
  });
  report.workflowSteps = Object.fromEntries(
    await Promise.all([
      workflowStepError("service failure", {}),
      workflowStepError("no answer", { FAKE_OPENCODE_PROMPT: "empty" }),
      workflowStepError("stopped", { FAKE_OPENCODE_PROMPT: "exit" }),
      workflowStepError("stopped, exit first", { FAKE_OPENCODE_PROMPT: "exit-with-open-output" }),
      workflowStepError("stopped, closed output first", { FAKE_OPENCODE_PROMPT: "exit" }, "opencode", true),
      workflowStepError("no answer with a provider name", { FAKE_OPENCODE_PROMPT: "empty" }, "grok"),
      workflowStepError("output limit", refusal("output-limit", "The reply is too long.")),
      workflowStepError("out of memory", refusal("provider.internal", "CUDA out of memory")),
      workflowStepError("provider reason", refusal("unknown", "The widget is upside down.")),
      workflowStepError("no credit", refusal("unknown", "402 Payment Required")),
      workflowStepError("signed out", { FAKE_OPENCODE_PROMPT: "signed-out" }, "antigravity"),
    ]),
  );
  assert.deepEqual(
    report.workflowSteps,
    {
      "service failure": sourceText("error.provider.opencodeServiceFailure"),
      "no answer": sourceText("error.workflow.modelNoAnswer"),
      stopped: sourceText("error.workflow.modelStopped"),
      "stopped, exit first": sourceText("error.workflow.modelStopped"),
      "stopped, closed output first": sourceText("error.workflow.modelStopped"),
      "no answer with a provider name": sourceText("error.workflow.modelNoAnswer"),
      "output limit": sourceText("error.provider.opencodeOutputLimitNoLowerEffort"),
      "out of memory": sourceText("error.provider.opencodeOutOfMemory"),
      "provider reason": sourceText("error.workflow.providerRefused", {
        reason: "Internal error: The widget is upside down.",
      }),
      "no credit": sourceText("error.workflow.providerBilling"),
      "signed out": sourceText("error.provider.antigravitySignIn"),
    },
    "A failed workflow model step says why, and keeps a reason that it showed before.",
  );
  const writtenOutput = sourceText("error.provider.acpProcessStoppedWithOutput", {
    provider: "OpenCode",
    detail: "The plugin folder is missing.",
  });
  const exitError = (text: string) =>
    workflowGenerationError(
      new Error(sourceText("error.agent.profileFailed"), { cause: new ProviderReportedError(text, "provider_exited") }),
      "opencode",
    );
  assert.equal(
    exitError(writtenOutput),
    sourceText("error.workflow.providerRefused", { reason: writtenOutput }),
    "What a provider wrote before it stopped stays in the step error.",
  );
  assert.equal(
    exitError(sourceText("error.provider.cpuUnsupported")),
    sourceText("error.provider.cpuUnsupported"),
    "A known cause of a stopped provider stays, because the same step fails again.",
  );
  assert.equal(
    exitError(sourceText("error.provider.piThreadStopped")),
    sourceText("error.workflow.modelStopped"),
    "A stopped Pi does not tell a workflow user to send a message.",
  );

  const usageLimitSignals = async (errorName: string): Promise<[string, string[]]> => {
    const limitExecutable = join(root, errorName, "bin", "opencode");
    await installFakeAgent(limitExecutable, "opencode-service-failure", {
      FAKE_OPENCODE_ERROR_NAME: errorName,
      FAKE_OPENCODE_ERROR_MESSAGE: "Internal error: This model is paused.",
    });
    const limitClient = requireProviderDriver("opencode").createClient(
      { ...cli, executable: limitExecutable },
      10_000,
      NO_PROVIDER_CREDENTIALS,
    );
    clients.push(limitClient);
    const signals: string[] = [];
    limitClient.on("notification", ({ method }) => {
      if (method === USAGE_LIMIT_METHOD || method === "error") signals.push(method);
    });
    limitClient.start();
    await runTurn(limitClient, await startThread(limitClient, { cwd: workspace }));
    return [errorName, signals];
  };
  const heldLimits = ["provider.go-limit", "provider.budget-limit"];
  const refusedLimits = ["provider.free-limit", "provider.model-budget-limit", "provider.quota"];
  report.usageLimits = Object.fromEntries(await Promise.all([...heldLimits, ...refusedLimits].map(usageLimitSignals)));
  assert.deepEqual(
    report.usageLimits,
    Object.fromEntries([
      ...heldLimits.map((errorName) => [errorName, [USAGE_LIMIT_METHOD, "error"]]),
      ...refusedLimits.map((errorName) => [errorName, ["error"]]),
    ]),
    "Only an OpenCode Go or workspace limit asks to hold the message, whatever its text.",
  );

  const resetDelay = async (name: string, errorName: string, retryAfterMs: number, text = "This model is paused.") => {
    const resetExecutable = join(root, `reset ${name}`, "bin", "opencode");
    await installFakeAgent(resetExecutable, "opencode-service-failure", {
      FAKE_OPENCODE_ERROR_NAME: errorName,
      FAKE_OPENCODE_ERROR_MESSAGE: `Internal error: ${text}`,
      FAKE_OPENCODE_ERROR_STATUS: "429",
      FAKE_OPENCODE_RETRY_AFTER_MS: String(retryAfterMs),
    });
    const resetClient = requireProviderDriver("opencode").createClient(
      { ...cli, executable: resetExecutable },
      10_000,
      NO_PROVIDER_CREDENTIALS,
    );
    clients.push(resetClient);
    const errors: AppServerNotification[] = [];
    resetClient.on("notification", (notification) => {
      if (notification.method === "error") errors.push(notification);
    });
    resetClient.start();
    const { error } = await runTurn(resetClient, await startThread(resetClient, { cwd: workspace }));
    assert.equal(errors.length, 1, `The limit "${name}" reports one error.`);
    const { retryAfterMs: reported } = reportedRetryAfter(errors[0]?.params);
    return [name, providerResetDelayMs(error ?? "", reported)] as const;
  };
  const day = 24 * 60 * 60_000;
  report.resetDelays = Object.fromEntries(
    await Promise.all([
      resetDelay("quota", "provider.quota", 8_273_000),
      resetDelay("rate limit", "provider.rate-limit", 8_273_000),
      resetDelay("longer time in the text", "provider.quota", 8_273_000, "Usage limit reached, resets in 3 hours."),
      resetDelay("shorter time in the text", "provider.quota", 8_273_000, "Usage limit reached, resets in 1 hour."),
      resetDelay("short default", "provider.quota", 30_000),
      resetDelay("months away", "provider.quota", 200 * day),
      resetDelay("server failure", "provider.internal", 8_273_000),
    ]),
  );
  assert.deepEqual(
    report.resetDelays,
    {
      quota: 8_273_000,
      "rate limit": 8_273_000,
      "longer time in the text": 10_800_000,
      "shorter time in the text": 8_273_000,
      "short default": null,
      "months away": null,
      "server failure": null,
    },
    "A limit ends at the provider's Retry-After time, unless that time is very short or months away.",
  );

  const storageExecutable = join(root, "opencode-storage-failure", "bin", "opencode");
  await installFakeAgent(storageExecutable, "opencode-service-failure", {
    FAKE_OPENCODE_ERROR_NAME: "unknown",
    FAKE_OPENCODE_ERROR_MESSAGE: "Internal error: Failed to execute statement",
  });
  const storageClient = requireProviderDriver("opencode").createClient(
    { ...cli, executable: storageExecutable },
    10_000,
    NO_PROVIDER_CREDENTIALS,
  );
  clients.push(storageClient);
  const storageDiagnostics: string[] = [];
  storageClient.on("diagnostic", (message) => storageDiagnostics.push(message));
  storageClient.start();
  const { error: storageError } = await runTurn(storageClient, await startThread(storageClient, { cwd: workspace }));
  assert.equal(
    storageError,
    sourceText("error.provider.opencodeStorageFailure"),
    "A turn that OpenCode could not save shows plain text, not the SQL error.",
  );
  assert.deepEqual(
    storageDiagnostics,
    [],
    "A turn that OpenCode could not save sends no diagnostic, so no notification shows the SQL error.",
  );
  report.storageFailure = { error: storageError, diagnostics: storageDiagnostics };

  const providerLockExecutable = join(root, "opencode-provider-lock", "bin", "opencode");
  await installFakeAgent(providerLockExecutable, "opencode-service-failure", {
    FAKE_OPENCODE_ERROR_NAME: "provider.internal",
    FAKE_OPENCODE_ERROR_MESSAGE: "Internal error: database is locked",
  });
  const providerLockClient = requireProviderDriver("opencode").createClient(
    { ...cli, executable: providerLockExecutable },
    10_000,
    NO_PROVIDER_CREDENTIALS,
  );
  clients.push(providerLockClient);
  providerLockClient.start();
  const { error: providerLockError } = await runTurn(
    providerLockClient,
    await startThread(providerLockClient, { cwd: workspace }),
  );
  assert.notEqual(
    providerLockError,
    sourceText("error.provider.opencodeStorageFailure"),
    "A model provider's own lock error is not shown as an OpenCode storage failure.",
  );
  report.providerLock = { error: providerLockError };

  const missing = await Promise.all(
    [
      "Provider request failed with HTTP 404: 404 page not found",
      "Provider request failed with HTTP 404 (POST https://models.example/v1/chat/completions)",
      "Provider request failed with HTTP 404: <h1>Not Found</h1>",
      "Provider request failed with HTTP 404: {'msg':'no such page'}",
      "Provider request failed with HTTP 404",
      "Not Found",
      "Resource not found",
      "Invalid URL (POST /v1/chat/completions)",
      'model "llama9" not found, try pulling it first',
      "The model 'gpt-9.1' does not exist or you do not have access to it.",
    ].map((reason) => runInvalidRequestTurn(404, reason)),
  );
  for (const { reason, error, causes, newSession } of missing) {
    assert.equal(
      error,
      sourceText("error.provider.opencodeRequestNotFound", { detail: shownFailureDetail(reason, 100) }),
      `An HTTP 404 with "${reason}" shows plain text.`,
    );
    assert.equal(newSession, false, `An HTTP 404 with "${reason}" is not sent again to the same address.`);
    assert.ok(
      causes.length === 1 && causes.every((cause) => isCauseCode(cause) && FAILOVER_CAUSES.has(cause)),
      `An HTTP 404 with "${reason}" starts a backup model.`,
    );
  }
  const refused = await Promise.all([
    runInvalidRequestTurn(404, "Item with id 'rs_1' not found. Items are not persisted when store is set to false."),
    runInvalidRequestTurn(404, "Provider request failed with HTTP 404: {'msg':'Item with id rs_1 not found.'}"),
    runInvalidRequestTurn(404, "No endpoints found that support input audio"),
    runInvalidRequestTurn(404, "Encrypted payloads can only be replayed to the endpoint that created them."),
    runInvalidRequestTurn(400, "Encrypted reasoning for this model is not supported"),
    runInvalidRequestTurn(400, "The model gpt-9 does not exist"),
  ]);
  for (const { status, reason, newSession } of refused)
    assert.equal(newSession, true, `An HTTP ${status} with "${reason}" still starts a new session.`);
  report.requestNotFound = [...missing, ...refused];

  report.slowPlugins = await startWithActivationFailures(
    "slow-plugins",
    2,
    10_000,
    0,
    (row) => row?.state !== "starting",
  );
  assert.equal(report.slowPlugins.state, "available", "OpenCode starts once its plugins finish loading.");
  assert.equal(report.slowPlugins.starts, 1, "The first start waits for the plugins; it does not fail.");
  assert.equal(report.slowPlugins.activationFailures, 2);

  report.stuckPlugins = await startWithActivationFailures(
    "stuck-plugins",
    -1,
    6_000,
    1_500,
    (row) => row?.state === "error",
  );
  assert.equal(
    report.stuckPlugins.message,
    sourceText("error.provider.opencodeStillStarting"),
    "A start that OpenCode's plugins never let finish shows plain text.",
  );
  assert.equal(report.stuckPlugins.starts, 1, "The model list is asked again inside the same start.");
  assert.ok(report.stuckPlugins.activationFailures > 1, "The start asks again before it gives up.");

  report.blockedLocalService = await startWithActivationFailures(
    "blocked-local-service",
    -1,
    6_000,
    0,
    (row) => row?.state === "error",
    "server-unavailable",
    3,
  );
  assert.equal(report.blockedLocalService.starts, 3, "Each request starts OpenCode again.");
  assert.equal(
    report.blockedLocalService.message,
    sourceText("error.provider.opencodeLocalServiceBlocked"),
    "Starts that fail many times in a row still say what can block OpenCode's local service.",
  );

  [report.loadingModel, report.goneModel, report.stuckModel] = await Promise.all([
    turnWithModelRefusals("loading-model", 2, LOADING_REFUSAL_MS),
    turnWithModelRefusals("gone-model", -1, 0),
    turnWithModelRefusals("stuck-model", -1, LOADING_REFUSAL_MS),
  ]);
  assert.equal(report.loadingModel.notOffered, false, "A turn waits for a model that OpenCode still loads.");
  assert.equal(report.loadingModel.refusals, 2);
  assert.equal(report.loadingModel.prompts, 1, "The message is sent one time, after the model is set.");
  assert.equal(report.goneModel.notOffered, true, "A model that OpenCode does not have is refused.");
  assert.equal(report.goneModel.refusals, 1, "A quick refusal is final, so the agent can use its backup at once.");
  assert.equal(report.goneModel.prompts, 0);
  assert.equal(report.stuckModel.notOffered, true, "A load that never ends does not hold the turn without end.");
  assert.ok(report.stuckModel.refusals > 1);
  assert.ok(report.stuckModel.durationMs <= WAIT_MS + LOADING_REFUSAL_MS, "The wait for the model has a limit.");
  assert.equal(report.stuckModel.prompts, 0);

  const [beforeAnswer, afterTool, goneTwice, notReset, otherRoute] = await Promise.all([
    turnWithGoneEffort("effort-gone-before-answer", {}),
    turnWithGoneEffort("effort-gone-after-tool", { FAKE_OPENCODE_WORK_BEFORE_FAILURE: "1" }),
    turnWithGoneEffort("effort-gone-twice", { FAKE_OPENCODE_FAILING_PROMPTS: "2" }),
    turnWithGoneEffort("effort-gone-not-reset", { FAKE_OPENCODE_REFUSES_MODEL_RESET: "1" }),
    turnWithGoneEffort("effort-other-route", {
      FAKE_OPENCODE_ERROR_MESSAGE: "Internal error: No route for ollama/qwen38-64k:latest",
    }),
  ]);
  report.effortGone = { beforeAnswer, afterTool, goneTwice, notReset, otherRoute };
  for (const continued of [beforeAnswer, afterTool]) {
    assert.equal(continued.status, "completed", "A turn continues after OpenCode drops the effort of its model.");
    assert.equal(continued.error, null);
    assert.deepEqual(continued.sets, ["model=ollama/qwen38-64k:latest"], "Only the model is set again.");
    assert.equal(continued.prompts.length, 2);
    assert.equal(continued.prompts[1], CONTINUED_REQUEST_NOTE, "The second prompt does not repeat the message.");
    assert.equal(withoutTurnContext(CONTINUED_REQUEST_NOTE).trim(), "", "The note never shows as a user message.");
  }
  assert.equal(beforeAnswer.reply, "Finished.");
  assert.ok(afterTool.reply.startsWith("I list the files."), "The text from before the error stays.");
  assert.ok(afterTool.reply.endsWith("Finished."));
  const unavailable = "Variant unavailable for ollama/qwen38-64k:latest: medium";
  for (const failed of [goneTwice, notReset]) {
    assert.equal(failed.status, "failed");
    assert.ok(failed.error?.includes(unavailable), "A turn that cannot continue shows OpenCode's error.");
  }
  assert.equal(goneTwice.prompts.length, 2, "A turn continues one time only.");
  assert.equal(notReset.prompts.length, 1, "No prompt follows when the model cannot be set again.");
  assert.equal(otherRoute.status, "failed");
  assert.equal(otherRoute.prompts.length, 1, "Another missing route is not sent again.");
  report.passed = true;
} finally {
  await stopClients(clients);
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
