import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AccountUsageLimit, ProviderAccountStatus } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Cause, Effect, Exit } from "effect";
import { ConversationRuntime } from "../src/backend/agent/conversation-runtime";
import { ProviderAccountStore } from "../src/backend/agent/provider-account-store";
import { ProviderRuntime } from "../src/backend/agent/provider-runtime";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { ProviderSignInError } from "../src/backend/provider-client-effects";
import { BUILT_IN_PROVIDER_DRIVERS, NO_PROVIDER_CREDENTIALS } from "../src/backend/provider-drivers";
import { completeLines } from "./complete-lines";

const OUT = resolve(import.meta.dirname, "../.openbot-build/antigravity-accounts-e2e");
const SAVED_KEY = "fake-gemini-key-for-the-first-account";
const GOOGLE_PAGE = "https://accounts.google.com/o/oauth2/auth?client_id=fake&state=fake&prompt=consent";
const GOOGLE_PAGE_WITH_CHOOSER =
  "https://accounts.google.com/o/oauth2/auth?client_id=fake&state=fake&prompt=consent+select_account";
const TOKEN_FILE = "antigravity-oauth-token";
const LEGACY_TOKEN_FILE = "acp_token.json";
const MARKER = "openbot-token-imported";
const SAME_EMAIL = "same.person@example.com";
const FAR_RESET = "2099-01-01T00:00:00Z";
const NEAR_RESET_MS = 2_000;
const ACCOUNT_KEY = "fake-gemini-key-of-a-key-account";
const REFUSED_KEY = "fake-gemini-key-that-google-refuses";

const fakeAntigravity = (version: string) => `#!/usr/bin/env node
if (process.argv[2] === "--version") {
  process.stdout.write("${version}\\n");
  process.exit(0);
}
if (process.argv[2] === "-p") {
  const fs = require("node:fs");
  const link = require("node:path").join(process.env.HOME, ".gemini", "antigravity-cli", "${TOKEN_FILE}");
  let target = null;
  try {
    target = fs.realpathSync(link);
  } catch {}
  fs.appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify({
    pid: process.pid, home: null, key: process.env.GEMINI_API_KEY ?? null, event: "usage", target,
  }) + String.fromCharCode(10));
  if (fs.existsSync(process.env.FAKE_AGY_VERIFY)) {
    process.stderr.write("Error: Eligibility check failed: Verify your account to continue." + String.fromCharCode(10));
    process.exit(1);
  }
  if (fs.existsSync(process.env.FAKE_AGY_OFFLINE)) process.exit(1);
  const resetIn = fs.existsSync(process.env.FAKE_AGY_RESET_IN) ? Number(fs.readFileSync(process.env.FAKE_AGY_RESET_IN, "utf8")) : 0;
  const resetTime = resetIn > 0 ? new Date(Date.now() + resetIn).toISOString() : "${FAR_RESET}";
  process.stdout.write(JSON.stringify({
    status: "SUCCESS", num_turns: 0, conversation_id: "",
    command: { name: "usage", data: { groups: process.env.FAKE_AGY_NO_USAGE ? [] : [{ name: "Gemini Models", buckets: [
      { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.5, reset_time: resetTime },
    ] }] } },
  }) + String.fromCharCode(10));
  process.exit(0);
}
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const NL = String.fromCharCode(10);
const flag = (name) => {
  const value = process.argv.find((arg) => arg.startsWith("--" + name + "="));
  return value === undefined ? null : value.slice(name.length + 3);
};
const geminiDir = flag("gemini-dir");
const appDataDir = flag("app-data-dir");
const home = geminiDir === null ? null : path.resolve(os.homedir(), geminiDir);
const token = home && appDataDir ? path.join(home, appDataDir, "${TOKEN_FILE}") : null;
const log = (entry) => fs.appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify({
  pid: process.pid, home, key: process.env.GEMINI_API_KEY ?? null, ...entry,
}) + NL);
log({
  event: "start",
  argv: process.argv.slice(2),
  wsl: process.env.WSL_DISTRO_NAME ?? null,
  tokenAtStart: token !== null && fs.existsSync(token),
});
let keyAuthenticated = false;
const listsAllModels =
  !fs.existsSync(process.env.FAKE_AGY_FULL_HOMES) ||
  JSON.parse(fs.readFileSync(process.env.FAKE_AGY_FULL_HOMES, "utf8")).includes(home);
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + NL);
function openPage(id) {
  const first = (process.env.PATH || "").split(path.delimiter)[0] || "";
  const program = path.join(first, process.platform === "darwin" ? "open" : "xdg-open");
  if (!path.basename(first).startsWith("openbot-sign-in-") || !fs.existsSync(program)) {
    write({ id, error: { code: -32603, message: "OpenBot's open command is not first on PATH." } });
    return false;
  }
  require("node:child_process").execFileSync(program, ["${GOOGLE_PAGE}"]);
  return true;
}
function handle(message) {
  if (message.id === undefined) return;
  if (message.method) log({ event: message.method, methodId: message.params?.methodId ?? null });
  switch (message.method) {
    case "initialize":
      return write({ id: message.id, result: {
        protocolVersion: 1,
        agentCapabilities: { auth: { logout: {} } },
        authMethods: [{ id: "oauth-personal", name: "Google" }, { id: "gemini-api-key", name: "Key" }],
      } });
    case "logout":
      if (token) fs.rmSync(token, { force: true });
      return write({ id: message.id, result: {} });
    case "authenticate":
      if (message.params.methodId === "gemini-api-key") {
        keyAuthenticated = Boolean(process.env.GEMINI_API_KEY);
        return write({ id: message.id, result: {} });
      }
      if (!token || !openPage(message.id)) return;
      const wait = setInterval(() => {
        if (!fs.existsSync(process.env.FAKE_AGY_APPROVE)) return;
        clearInterval(wait);
        fs.rmSync(process.env.FAKE_AGY_APPROVE);
        fs.mkdirSync(path.dirname(token), { recursive: true });
        fs.writeFileSync(token, JSON.stringify({
          token: {
            access_token: "access:" + home, token_type: "Bearer", refresh_token: "fake",
            expiry: new Date(Date.now() + 3600000).toISOString(),
          },
          auth_method: "consumer",
          id_token_email: process.env.FAKE_AGY_EMAIL ?? "",
        }), { mode: 0o600 });
        write({ id: message.id, result: {} });
      }, 20);
      return;
    case "session/new":
      if (!keyAuthenticated && !(token && fs.existsSync(token)))
        return write({ id: message.id, error: { code: -32000, message: "Authentication required" } });
      if (fs.existsSync(process.env.FAKE_AGY_WITHOUT_MODELS)) {
        const without = JSON.parse(fs.readFileSync(process.env.FAKE_AGY_WITHOUT_MODELS, "utf8"));
        if (without.home === home && without.versions.includes("${version}")) {
          const logs = path.join(home, appDataDir, "log");
          fs.mkdirSync(logs, { recursive: true });
          fs.writeFileSync(path.join(logs, "cli-" + process.pid + ".log"), without.log + NL);
          return write({ id: message.id, result: {
            sessionId: "s-" + message.id, models: { availableModels: [], currentModelId: "" },
          } });
        }
      }
      return write({ id: message.id, result: {
        sessionId: "s-" + message.id,
        models: {
          availableModels: [
            { modelId: "gemini-fake", name: "Gemini Fake" },
            ...(home === process.env.FAKE_AGY_FREE_HOME || !listsAllModels ? [] : [{ modelId: "gemini-fake-pro", name: "Gemini Fake Pro" }]),
          ],
          currentModelId: "gemini-fake",
        },
      } });
    case "session/prompt":
      return write({ id: message.id, result: { stopReason: "end_turn" } });
    default:
      return write({ id: message.id, result: {} });
  }
}
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf(NL)) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
`;

interface LogEntry {
  pid: number;
  home: string | null;
  key: string | null;
  event: string;
  methodId?: string | null;
  argv?: string[];
  wsl?: string | null;
  tokenAtStart?: boolean;
  target?: string | null;
}

interface Report {
  passed: boolean;
  oldRuntime?: { accounts: boolean; connectError: string };
  tokenImport?: {
    tokenAtFirstStart: boolean | undefined;
    mode: string;
    refreshTokenKept: boolean;
    accessToken: string;
    authState: unknown;
    marker: boolean;
    legacyKept: boolean;
  };
  signIn?: { pageOpened: string[]; accountState: string | undefined; tokenInAccount: boolean };
  models?: { firstAccount: string[]; account: string[] };
  processes?: {
    firstAccountHasKey: boolean;
    accountProcesses: number;
    accountProcessesWithKey: number;
    argv: string[][];
    wsl: (string | null | undefined)[];
  };
  accountUsage?: { googleRequests: string[]; reading: boolean; tokenLinks: (string | null | undefined)[] };
  pool?: { error: string; savedPoolIgnored: boolean; turnedOff: boolean };
  idleUsage?: { processesStarted: number };
  idleReset?: { resetPassed: boolean; usageReads: number; processesStarted: number; freshReading: boolean };
  idleVerify?: Record<
    "unverified" | "waiting" | "verified",
    { sent: number; reading: boolean; verifyAccount: boolean }
  >;
  idleOffline?: Record<
    "afterReconnect" | "offline" | "recovered",
    { sent: number; reading: boolean; verifyAccount: boolean; failed: boolean }
  >;
  busyReconnect?: { error: string; loggedOut: boolean; agentProcessKept: boolean };
  reconnect?: { logoutFirst: boolean; agentProcessStopped: boolean; accountState: string | undefined };
  remove?: { folderLeft: boolean; rows: number };
  signInAgain?: { googleRequests: string[]; stored: number; accountState: string | undefined };
  unreadAccount?: { accountState: string | undefined; limit: AccountUsageLimit | null; otherReading: boolean };
  agentModels?: {
    afterShortCheck: string[];
    afterAgentStart: string[];
    afterShortAgentStart: string[];
    afterRestart?: string[];
  };
  firstAccountTokens?: { legacyUnchanged: boolean; importedUnchanged: boolean };
  noSecondImport?: { tokenAtStart: boolean | undefined; tokenFile: boolean; legacyUnchanged: boolean };
  otherSignIn?: { tokenFile: boolean; marker: boolean; legacyUnchanged: boolean; started: boolean };
  sameLogin?: { ownEmailAtStart: string | null; error: string; stored: number; rows: number };
  keyAccount?: {
    refused: string;
    storedAfterRefused: number;
    row: ProviderAccountStatus | undefined;
    accountProcesses: number;
    accountProcessesWithKey: number;
    keyAuthenticate: boolean;
    firstAccountKeys: (string | null)[];
    usageReads: number;
    keyChecks: string[];
    removed: { key: string | null; rows: number };
  };
  updateWithoutModels?: Record<string, UpdateWithoutModels>;
  shortGoogleFailure?: ShortFailure;
}

interface UpdateWithoutModels {
  before: string | undefined;
  updateError: string | null;
  state: string | undefined;
  version: string | null | undefined;
  message: string | null | undefined;
  accounts: (string | undefined)[];
  ownAccountMessage: string | null | undefined;
  addedAccountAgent: string | null;
  ownAgent: string | null;
  accountsAfterRestart: (string | undefined)[] | null;
  ownMessageAfterIdleStop: string | null | undefined;
  accountsAfterFailedSignIn: (string | undefined)[] | null;
  ownAgentAfterFailedSignIn: string | null;
  ownMessageAfterRefusedSignIn: string | null | undefined;
  stateAfterRemoval: string | null | undefined;
  messageAfterRemoval: string | null | undefined;
  ownAgentAfterAccess: string | null;
}

const root = await mkdtemp(join(tmpdir(), "openbot-antigravity-accounts-e2e-"));
const log = join(root, "agy.jsonl");
const approve = join(root, "approve");
const resetIn = join(root, "reset-in");
const verifyFlag = join(root, "verify");
const offlineFlag = join(root, "offline");
const fullHomes = join(root, "full-homes.json");
const withoutModels = join(root, "without-models.json");
const defaultHome = join(root, "default-gemini");
const defaultData = join(defaultHome, "antigravity-acp");
const report: Report = { passed: false };
const savedEnvironment = { GEMINI_HOME: process.env.GEMINI_HOME };
process.env.FAKE_AGY_LOG = log;
process.env.FAKE_AGY_APPROVE = approve;
process.env.FAKE_AGY_RESET_IN = resetIn;
process.env.FAKE_AGY_VERIFY = verifyFlag;
process.env.FAKE_AGY_OFFLINE = offlineFlag;
process.env.FAKE_AGY_FULL_HOMES = fullHomes;
process.env.FAKE_AGY_FREE_HOME = defaultHome;
process.env.FAKE_AGY_WITHOUT_MODELS = withoutModels;
process.env.GEMINI_HOME = defaultHome;
delete process.env.OPENBOT_ANTIGRAVITY_PATH;

const googleRequests: string[] = [];
const keyChecks: string[] = [];
const sendRequest = globalThis.fetch;
globalThis.fetch = Object.assign(
  (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!url.hostname.endsWith("googleapis.com")) return sendRequest(input, init);
    if (url.hostname === "generativelanguage.googleapis.com" && url.pathname === "/v1beta/models") {
      const key = new Headers(init?.headers).get("x-goog-api-key");
      keyChecks.push(key === ACCOUNT_KEY ? "good" : "other");
      return Promise.resolve(new Response("{}", { status: key === ACCOUNT_KEY ? 200 : 400 }));
    }
    googleRequests.push(url.origin + url.pathname);
    return Promise.reject(new Error("This check sends nothing to Google."));
  },
  { preconnect: sendRequest.preconnect },
);

async function entries(): Promise<LogEntry[]> {
  const text = await readFile(log, "utf8").catch(() => "");
  return completeLines(text)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(what: string, done: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!(await done())) {
    assert.ok(Date.now() < deadline, `Timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function cli(version: string): Promise<string> {
  const executable = join(root, "antigravity", version, "bin", "antigravity");
  await mkdir(join(root, "antigravity", version, "bin"), { recursive: true });
  await writeFile(executable, fakeAntigravity(version));
  await chmod(executable, 0o755);
  return executable;
}

async function legacyFolder(folder: string, refreshToken: string, signIn?: string): Promise<string> {
  await mkdir(folder, { recursive: true });
  const legacy = JSON.stringify({
    access_token: "old-access",
    refresh_token: refreshToken,
    token_type: "Bearer",
    expiry: "2026-10-01T00:00:00Z",
  });
  await writeFile(join(folder, LEGACY_TOKEN_FILE), legacy, { mode: 0o600 });
  if (signIn) await writeFile(join(folder, "settings.json"), JSON.stringify({ auth: { type: signIn } }));
  return legacy;
}

const database = new OpenBotDatabase(join(root, "profile"));
const agents = new AgentStore(join(root, "profile"), join(root, "home"), database);

const busyAgents = new Set<string>();
let providerBusy = false;
const accountKeys = new Map<string, string>();

function createRuntime(
  executable: string,
  accounts: ProviderAccountStore,
  savedKey: string | null = SAVED_KEY,
): ProviderRuntime {
  return new ProviderRuntime({
    offProviders: BUILT_IN_PROVIDER_DRIVERS.map((driver) => driver.id).filter((id) => id !== "antigravity"),
    conversation: new ConversationRuntime(
      agents,
      () => undefined,
      () => agents.list(),
    ),
    hooks: {
      bindClient: () => undefined,
      onProvidersReady: () => Effect.void,
      onProviderLost: () => undefined,
      onClientStopped: () => Effect.void,
      isStopping: () => false,
      isProviderBusy: () => providerBusy,
      isAgentBusy: (agentId) => busyAgents.has(agentId),
      isProviderAssigned: () => true,
      onAgentClientLost: () => Effect.void,
      sharedRoot: () => join(root, "shared"),
      onProviderResumed: () => undefined,
      onProviderActivated: () => Effect.void,
      captureConfigRevision: () => 0,
    },
    emit: () => undefined,
    emitError: () => undefined,
    requestTimeoutMs: 5_000,
    preferredProvider: "antigravity",
    clientFactory: null,
    bundledExecutables: { antigravity: executable },
    credentials: {
      ...NO_PROVIDER_CREDENTIALS,
      apiKey: (provider) => (provider === "antigravity" ? savedKey : null),
      accountKeys: {
        get: (provider, accountId) => accountKeys.get(`${provider}:${accountId}`) ?? null,
        set: (provider, accountId, key) =>
          Effect.sync(() => {
            if (key) accountKeys.set(`${provider}:${accountId}`, key);
            else accountKeys.delete(`${provider}:${accountId}`);
          }),
      },
    },
    accounts,
    redactMcp: (text) => text,
  });
}

function accountRows(runtime: ProviderRuntime): ProviderAccountStatus[] | undefined {
  return runtime.status().providers?.find((row) => row.id === "antigravity")?.accounts;
}

async function stop(runtime: ProviderRuntime): Promise<void> {
  for (const client of await runCauseEffect(runtime.dispose())) await runCauseEffect(client.stop());
}

const REFUSED_LOG = "failed to get model config: rpc error: PERMISSION_DENIED (code 403): not eligible";
const BUSY_LOG = "failed to get model config: rpc error: UNAVAILABLE (code 503): The service is currently unavailable.";
const NETWORK_LOG = "failed to get model config: Post https://example.com: net/http: TLS handshake timeout";

function failureText(exit: Exit.Exit<unknown, unknown>): string | null {
  if (Exit.isSuccess(exit)) return null;
  const error = Cause.squash(exit.cause);
  return error instanceof Error && error.cause instanceof Error ? error.cause.message : String(error);
}

async function restartEnded(runtime: ProviderRuntime): Promise<void> {
  await until("the restart to end", async () => {
    const row = runtime.status().providers?.find((candidate) => candidate.id === "antigravity");
    return !row?.restartPending && !runtime.hasPendingOperation();
  });
}

async function geminiFolders(name: string, options: { versions: string[]; log: string; addedAccount: boolean }) {
  const home = join(root, `${name}-gemini`);
  const token = JSON.stringify({
    token: { access_token: "a", token_type: "Bearer", refresh_token: "r", expiry: FAR_RESET },
    auth_method: "consumer",
    id_token_email: "",
  });
  const signIn = async (folder: string) => {
    await mkdir(join(folder, "antigravity-acp"), { recursive: true });
    await writeFile(join(folder, "antigravity-acp", TOKEN_FILE), token, { mode: 0o600 });
  };
  await signIn(home);
  process.env.GEMINI_HOME = home;
  const accounts = new ProviderAccountStore(join(root, `${name}-accounts.json`), join(root, `${name}-accounts`));
  await runCauseEffect(accounts.load());
  const added = options.addedAccount ? await runCauseEffect(accounts.create("antigravity")) : null;
  if (added) await signIn(accounts.home(added));
  const loseModels = (log = options.log) =>
    writeFile(withoutModels, JSON.stringify({ home, versions: options.versions, log }));
  return { accounts, added, loseModels };
}

async function updateWithoutModels(
  name: string,
  options: {
    versions: string[];
    log: string;
    addedAccount: boolean;
    lostWhileRunning?: boolean;
    removesAccount?: "idle" | "busy";
    failsSignIn?: boolean;
    restartsFirst?: boolean;
    logAfterIdleStop?: string;
  },
): Promise<UpdateWithoutModels> {
  const { accounts, added, loseModels } = await geminiFolders(name, options);
  if (!options.lostWhileRunning) await loseModels();
  const updated = createRuntime(await cli("1.6.1"), accounts, null);
  try {
    const row = () => updated.status().providers?.find((candidate) => candidate.id === "antigravity");
    const own = await runCauseEffect(
      agents.createAgent({ name: `Own ${name}`, description: "", avatarSeed: "own", avatarHue: null }),
    );
    const start = async (providerAccountId?: string) =>
      failureText(
        await Effect.runPromiseExit(
          updated.ensureAgentClient({
            ...own,
            provider: "antigravity" as const,
            ...(providerAccountId ? { providerAccountId } : {}),
          }),
        ),
      );
    await runCauseEffect(updated.ensureProvider("antigravity").pipe(Effect.ignore));
    const before = row()?.state;
    if (options.lostWhileRunning) await loseModels();
    let accountsAfterRestart: (string | undefined)[] | null = null;
    if (options.restartsFirst) {
      await runCauseEffect(updated.restartProviderWhenIdle("antigravity"));
      await restartEnded(updated);
      await until("the restart without the first account", async () => row()?.accounts?.[0]?.state === "signed-out");
      accountsAfterRestart = row()?.accounts?.map((account) => account.state) ?? [];
    }
    if (options.logAfterIdleStop) {
      await runCauseEffect(updated.releaseSharedProcess("antigravity"));
      await loseModels(options.logAfterIdleStop);
    }
    const newer = await cli("1.6.2");
    const updateError = failureText(
      await Effect.runPromiseExit(
        updated.updateProviderCli(
          "antigravity",
          () => Effect.succeed(newer),
          new AbortController().signal,
          () => undefined,
        ),
      ),
    );
    const after = row();
    const addedAccountAgent = added ? await start(added.id) : null;
    const ownAgent = await start();
    let accountsAfterFailedSignIn: (string | undefined)[] | null = null;
    let ownMessageAfterIdleStop: string | null | undefined = null;
    let ownAgentAfterFailedSignIn: string | null = null;
    let ownMessageAfterRefusedSignIn: string | null | undefined = null;
    if (options.failsSignIn) {
      await runCauseEffect(updated.releaseSharedProcess("antigravity"));
      ownMessageAfterIdleStop = row()?.accounts?.[0]?.message;
      await Effect.runPromiseExit(
        updated.connectProvider("antigravity", () => Promise.reject(new Error("This check has no browser."))),
      );
      await until("the failed sign-in", async () => !updated.hasPendingOperation() && !row()?.connectionState);
      accountsAfterFailedSignIn = row()?.accounts?.map((account) => account.state) ?? [];
      ownAgentAfterFailedSignIn = await start();
      await runCauseEffect(updated.connectProvider("antigravity", openPage));
      await until("the refused sign-in", async () => !updated.hasPendingOperation() && !row()?.connectionState);
      ownMessageAfterRefusedSignIn = row()?.accounts?.[0]?.message;
    }
    if (added && options.removesAccount) {
      providerBusy = options.removesAccount === "busy";
      await runCauseEffect(updated.removeProviderAccount("antigravity", added.id));
      providerBusy = false;
      await until("Gemini to stop without an account", async () => {
        const state = row()?.state;
        return state === "sign-in-required" || state === "error";
      });
      await restartEnded(updated);
    }
    const stateAfterRemoval = options.removesAccount ? row()?.state : null;
    const messageAfterRemoval = options.removesAccount ? row()?.message : null;
    await rm(withoutModels, { force: true });
    return {
      before,
      updateError,
      state: after?.state,
      version: after?.version,
      message: after?.message,
      accounts: after?.accounts?.map((account) => account.state) ?? [],
      ownAccountMessage: after?.accounts?.[0]?.message,
      addedAccountAgent,
      ownAgent,
      accountsAfterRestart,
      ownMessageAfterIdleStop,
      accountsAfterFailedSignIn,
      ownAgentAfterFailedSignIn,
      ownMessageAfterRefusedSignIn,
      stateAfterRemoval,
      messageAfterRemoval,
      ownAgentAfterAccess: await start(),
    };
  } finally {
    await rm(withoutModels, { force: true });
    await stop(updated);
  }
}

interface ShortFailure {
  ownAfterRestart: string | null;
  updateError: string | null;
  version: string | null | undefined;
  ownAfterUpdate: string | null;
  duringFailure: string | null;
  mayRetry: boolean;
  afterFailure: string | null;
  addedProcessKept: boolean;
}

async function shortGoogleFailure(): Promise<ShortFailure> {
  const versions = ["1.6.1", "1.6.2"];
  const { accounts, added, loseModels } = await geminiFolders("short", { versions, log: BUSY_LOG, addedAccount: true });
  assert.ok(added);
  const gemini = createRuntime(await cli("1.6.1"), accounts, null);
  try {
    const [own, team] = await Promise.all(
      ["Own short", "Team short"].map((name) =>
        runCauseEffect(agents.createAgent({ name, description: "", avatarSeed: "short", avatarHue: null })),
      ),
    );
    assert.ok(own && team);
    const start = () => Effect.runPromiseExit(gemini.ensureAgentClient({ ...own, provider: "antigravity" as const }));
    const startTeam = () =>
      runCauseEffect(
        gemini.ensureAgentClient({ ...team, provider: "antigravity" as const, providerAccountId: added.id }),
      );
    assert.equal(failureText(await start()), null);
    await loseModels();
    await runCauseEffect(gemini.restartProviderWhenIdle("antigravity"));
    await restartEnded(gemini);
    const ownAfterRestart = failureText(await start());
    const newer = await cli("1.6.2");
    const updateError = failureText(
      await Effect.runPromiseExit(
        gemini.updateProviderCli(
          "antigravity",
          () => Effect.succeed(newer),
          new AbortController().signal,
          () => undefined,
        ),
      ),
    );
    const version = gemini.status().providers?.find((row) => row.id === "antigravity")?.version;
    const ownAfterUpdate = failureText(await start());
    await runCauseEffect(gemini.releaseSharedProcess("antigravity"));
    const teamProcess = await startTeam();
    providerBusy = true;
    const failed = await start();
    const error = Exit.isFailure(failed) ? Cause.squash(failed.cause) : null;
    await rm(withoutModels, { force: true });
    const afterFailure = failureText(await start());
    return {
      ownAfterRestart,
      updateError,
      version,
      ownAfterUpdate,
      duringFailure: failureText(failed),
      mayRetry: error instanceof Error && !(error.cause instanceof ProviderSignInError),
      afterFailure,
      addedProcessKept: (await startTeam()) === teamProcess && teamProcess.running,
    };
  } finally {
    providerBusy = false;
    await rm(withoutModels, { force: true });
    await stop(gemini);
  }
}

const pageOpened: string[] = [];
async function openPage(url: string): Promise<void> {
  pageOpened.push(url);
  await writeFile(approve, "");
}

function startedIn(entry: LogEntry, home: string): boolean {
  const geminiDir = entry.argv?.find((arg) => arg.startsWith("--gemini-dir="))?.slice("--gemini-dir=".length);
  return (
    entry.argv?.[0] === "acp" &&
    geminiDir !== undefined &&
    geminiDir === home &&
    entry.argv.includes("--app-data-dir=antigravity-acp") &&
    entry.wsl === "OpenBot"
  );
}

let runtime: ProviderRuntime | undefined;
try {
  const defaultLegacy = await legacyFolder(defaultData, "first-account", "oauth-personal");

  const oldStore = new ProviderAccountStore(join(root, "old-accounts.json"), join(root, "old-accounts"));
  await runCauseEffect(oldStore.load());
  runtime = createRuntime(await cli("1.5.2"), oldStore);
  await runCauseEffect(runtime.ensureProvider("antigravity"));
  assert.equal(runtime.status().providers?.find((row) => row.id === "antigravity")?.state, "available");
  const oldExit = await Effect.runPromiseExit(runtime.connectProviderAccount("antigravity", null, openPage));
  assert.ok(Exit.isFailure(oldExit));
  const oldError = Cause.squash(oldExit.cause);
  const connectError = oldError instanceof Error && oldError.cause instanceof Error ? oldError.cause.message : "";
  report.oldRuntime = { accounts: accountRows(runtime) !== undefined, connectError };
  assert.equal(report.oldRuntime.accounts, false);
  assert.equal(connectError, sourceText("error.provider.accountsUnsupported", { provider: "Gemini" }));
  assert.equal(oldStore.list().length, 0);

  const imported = await readFile(join(defaultData, TOKEN_FILE), "utf8");
  const importedToken = JSON.parse(imported);
  report.tokenImport = {
    tokenAtFirstStart: (await entries()).find((entry) => entry.event === "start")?.tokenAtStart,
    mode: ((await stat(join(defaultData, TOKEN_FILE))).mode & 0o777).toString(8),
    refreshTokenKept: importedToken.token?.refresh_token === "first-account",
    accessToken: importedToken.token?.access_token,
    authState: JSON.parse(await readFile(join(defaultData, "cache", "acp-auth-state.json"), "utf8")),
    marker: await exists(join(defaultData, MARKER)),
    legacyKept: (await readFile(join(defaultData, LEGACY_TOKEN_FILE), "utf8")) === defaultLegacy,
  };
  assert.equal(report.tokenImport.tokenAtFirstStart, true, "the copy is made before the CLI starts");
  assert.equal(report.tokenImport.mode, "600");
  assert.ok(report.tokenImport.refreshTokenKept, "the same refresh token");
  assert.deepEqual(importedToken, {
    token: { access_token: "", token_type: "Bearer", refresh_token: "first-account", expiry: "2000-01-01T00:00:00Z" },
    auth_method: "consumer",
    id_token_email: "",
  });
  assert.deepEqual(report.tokenImport.authState, { methodId: "oauth-personal" });
  assert.ok(report.tokenImport.marker, "the marker is written");
  assert.ok(report.tokenImport.legacyKept, "the old token file stays");
  await stop(runtime);
  runtime = undefined;

  await rm(log, { force: true });
  const store = new ProviderAccountStore(join(root, "accounts.json"), join(root, "accounts"));
  await runCauseEffect(store.load());
  runtime = createRuntime(await cli("1.5.20"), store);
  await runCauseEffect(runtime.ensureProvider("antigravity"));
  assert.equal(accountRows(runtime)?.length, 1, "the first account only");
  await runCauseEffect(runtime.signInProviderAccountOnHost("antigravity", null, openPage));
  const [account] = store.list("antigravity");
  assert.ok(account);
  const accountHome = store.home(account);
  const tokenInAccount = await exists(join(accountHome, "antigravity-acp", TOKEN_FILE));
  report.signIn = { pageOpened: [...pageOpened], accountState: accountRows(runtime)?.[1]?.state, tokenInAccount };
  assert.deepEqual(pageOpened, [GOOGLE_PAGE_WITH_CHOOSER], "Google shows the account chooser for a new account");
  assert.equal(report.signIn.accountState, "connected");
  assert.ok(tokenInAccount);
  assert.equal(await readFile(join(defaultData, TOKEN_FILE), "utf8"), imported);
  assert.equal(await readFile(join(defaultData, LEGACY_TOKEN_FILE), "utf8"), defaultLegacy);

  report.models = {
    firstAccount: runtime
      .listModels()
      .filter((model) => model.provider === "antigravity")
      .map((model) => model.id),
    account: accountRows(runtime)?.[1]?.models?.map((model) => model.id) ?? [],
  };
  assert.deepEqual(report.models.account, ["gemini-fake-pro"], "the row carries only the account's own model");
  assert.ok(!report.models.firstAccount.includes("gemini-fake-pro"), "the first account does not list it");
  assert.deepEqual(
    runtime.accountModels("antigravity", account.id).map((model) => model.id),
    ["gemini-fake", "gemini-fake-pro"],
  );

  const starts = (await entries()).filter((entry) => entry.event === "start");
  const firstAccount = starts.filter((entry) => entry.home === defaultHome);
  const accountProcesses = starts.filter((entry) => entry.home === accountHome);
  report.processes = {
    firstAccountHasKey: firstAccount.length > 0 && firstAccount.every((entry) => entry.key === SAVED_KEY),
    accountProcesses: accountProcesses.length,
    accountProcessesWithKey: accountProcesses.filter((entry) => entry.key !== null).length,
    argv: starts.map((entry) => entry.argv ?? []),
    wsl: starts.map((entry) => entry.wsl),
  };
  assert.ok(report.processes.firstAccountHasKey);
  assert.ok(accountProcesses.length >= 2, "a sign-in process and a check process");
  assert.equal(report.processes.accountProcessesWithKey, 0);
  assert.equal(starts.length, firstAccount.length + accountProcesses.length, "no process in another folder");
  assert.ok(
    firstAccount.every((entry) => startedIn(entry, defaultHome)),
    "the first account's flags",
  );
  assert.ok(
    accountProcesses.every((entry) => startedIn(entry, accountHome)),
    "the account's flags",
  );
  assert.ok(
    !(await entries()).some((entry) => entry.home === accountHome && entry.methodId === "gemini-api-key"),
    "an account process never authenticates with the key",
  );

  const usage = await runCauseEffect(runtime.accountUsage());
  report.accountUsage = {
    googleRequests: [...googleRequests],
    reading: usage.limits.some((limit) => limit.accountId === account.id && (limit.primary || limit.secondary)),
    tokenLinks: (await entries()).filter((entry) => entry.event === "usage").map((entry) => entry.target),
  };
  assert.deepEqual(report.accountUsage.googleRequests, [], "the usage read sends nothing to Google");
  assert.equal(report.accountUsage.reading, true, "the account shows its Gemini plan usage");
  assert.equal(runtime.remainingForBackground("antigravity", account.id, "gemini-fake"), 50);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 11 * 60_000;
    const cached = await runCauseEffect(runtime.accountUsage());
    assert.ok(cached.limits.some((limit) => limit.accountId === account.id && limit.secondary?.usedPercent === 50));
    assert.equal(
      runtime.remainingForBackground("antigravity", account.id, "gemini-fake"),
      null,
      "an idle usage poll cannot renew the quota for a background check",
    );
  } finally {
    Date.now = realNow;
  }
  const accountToken = await realpath(join(accountHome, "antigravity-acp", TOKEN_FILE));
  assert.ok(report.accountUsage.tokenLinks.length > 0, "the Antigravity CLI read the usage");
  assert.ok(
    report.accountUsage.tokenLinks.every((target) => target === accountToken),
    "the usage command reads only the account's own token",
  );

  const poolExit = await Effect.runPromiseExit(runtime.setProviderAccountPool("antigravity", true, []));
  const poolError = Exit.isFailure(poolExit) ? Cause.squash(poolExit.cause) : null;
  await runCauseEffect(store.setPool("antigravity", { leftOut: [] }));
  const savedPoolIgnored = runtime.accountPool("antigravity") === null;
  await runCauseEffect(runtime.setProviderAccountPool("antigravity", false, []));
  report.pool = {
    error: poolError instanceof Error && poolError.cause instanceof Error ? poolError.cause.message : "",
    savedPoolIgnored,
    turnedOff: store.pool("antigravity") === null,
  };
  assert.equal(report.pool.error, sourceText("error.provider.accountPoolUnsupported", { provider: "Gemini" }));
  assert.ok(report.pool.savedPoolIgnored, "a Gemini pool from an older version does not move agents");
  assert.ok(report.pool.turnedOff, "the user can still turn the old pool off");

  await runCauseEffect(agents.initialize());
  const created = await runCauseEffect(
    agents.createAgent({ name: "Second", description: "", avatarSeed: "second", avatarHue: null }),
  );
  const agent = { ...created, provider: "antigravity" as const, providerAccountId: account.id };
  await runCauseEffect(runtime.ensureAgentClient(agent));
  assert.ok(runtime.runsOnOwnProcess(agent.id), "the agent runs on the account's own process");
  await rm(log, { force: true });
  busyAgents.add(agent.id);
  const busyExit = await Effect.runPromiseExit(
    runtime.signInProviderAccountOnHost("antigravity", account.id, openPage),
  );
  busyAgents.delete(agent.id);
  const busyError = Exit.isFailure(busyExit) ? Cause.squash(busyExit.cause) : null;
  report.busyReconnect = {
    error: busyError instanceof Error && busyError.cause instanceof Error ? busyError.cause.message : "",
    loggedOut: (await entries()).some((entry) => entry.event === "logout"),
    agentProcessKept: runtime.runsOnOwnProcess(agent.id),
  };
  assert.equal(report.busyReconnect.error, sourceText("error.provider.cliBusyReconnect", { provider: "Gemini" }));
  assert.equal(report.busyReconnect.loggedOut, false);
  assert.ok(report.busyReconnect.agentProcessKept);

  await writeFile(resetIn, String(NEAR_RESET_MS));
  await runCauseEffect(runtime.signInProviderAccountOnHost("antigravity", account.id, openPage));
  const reconnect = (await entries()).filter(
    (entry) => entry.home === accountHome && (entry.event === "logout" || entry.event === "authenticate"),
  );
  report.reconnect = {
    logoutFirst: reconnect[0]?.event === "logout" && reconnect[1]?.methodId === "oauth-personal",
    agentProcessStopped: !runtime.runsOnOwnProcess(agent.id),
    accountState: accountRows(runtime)?.[1]?.state,
  };
  assert.ok(report.reconnect.logoutFirst);
  assert.ok(report.reconnect.agentProcessStopped);
  assert.equal(report.reconnect.accountState, "connected");
  assert.deepEqual(pageOpened, [GOOGLE_PAGE_WITH_CHOOSER, GOOGLE_PAGE_WITH_CHOOSER]);

  const startsBeforeUsage = (await entries()).filter((entry) => entry.event === "start").length;
  const idleReading = await runCauseEffect(runtime.accountUsage());
  report.idleUsage = {
    processesStarted: (await entries()).filter((entry) => entry.event === "start").length - startsBeforeUsage,
  };
  assert.equal(report.idleUsage.processesStarted, 0);

  await writeFile(resetIn, "0");
  const nearReset = idleReading.limits.find((limit) => limit.accountId === account.id)?.secondary?.resetsAt;
  assert.ok(
    nearReset && nearReset * 1_000 < Date.parse(FAR_RESET),
    "the idle account keeps a reading with a near reset",
  );
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, nearReset * 1_000 - Date.now() + 1)));
  const beforeReset = await entries();
  const afterReset = await runCauseEffect(runtime.accountUsage());
  const afterEntries = await entries();
  const count = (list: LogEntry[], event: string) => list.filter((entry) => entry.event === event).length;
  report.idleReset = {
    resetPassed: nearReset * 1_000 <= Date.now(),
    usageReads: count(afterEntries, "usage") - count(beforeReset, "usage"),
    processesStarted: count(afterEntries, "start") - count(beforeReset, "start"),
    freshReading:
      afterReset.limits.find((limit) => limit.accountId === account.id)?.secondary?.resetsAt ===
      Date.parse(FAR_RESET) / 1_000,
  };
  assert.ok(report.idleReset.resetPassed);
  assert.equal(report.idleReset.usageReads, 1, "an idle account reads its usage again after a window reset");
  assert.equal(report.idleReset.processesStarted, 0, "the read starts no agent process");
  assert.ok(report.idleReset.freshReading, "the ring shows the new reading, not the expired one");

  const idleRuntime = runtime;
  const clockNow = Date.now;
  let skewMs = 0;
  const readAfter = async (minutes: number) => {
    skewMs += minutes * 60_000;
    const before = count(await entries(), "usage");
    const usage = await runCauseEffect(idleRuntime.accountUsage());
    const limit = usage.limits.find((entry) => entry.accountId === account.id);
    return {
      sent: count(await entries(), "usage") - before,
      reading: Boolean(limit?.primary || limit?.secondary),
      verifyAccount: limit?.readFailedReason === "accountVerification",
      failed: limit?.readFailed === true,
    };
  };
  Date.now = () => clockNow() + skewMs;
  try {
    await writeFile(verifyFlag, "");
    const unverified = await readAfter((Date.parse(FAR_RESET) - clockNow()) / 60_000 + 1);
    await rm(verifyFlag);
    const waiting = await readAfter(0.5);
    const verified = await readAfter(0.5 + 1 / 60);
    report.idleVerify = { unverified, waiting, verified };
  } finally {
    Date.now = clockNow;
  }
  assert.ok(report.idleVerify.unverified.verifyAccount, "an idle account shows that Google must verify it");
  assert.equal(report.idleVerify.waiting.sent, 0, "no read half a minute after the failed read");
  assert.equal(
    report.idleVerify.verified.sent,
    1,
    "an idle account reads again one minute after a verification failure",
  );
  assert.ok(report.idleVerify.verified.reading && !report.idleVerify.verified.verifyAccount);

  await writeFile(verifyFlag, "");
  await runCauseEffect(runtime.signInProviderAccountOnHost("antigravity", account.id, openPage));
  skewMs = 0;
  Date.now = () => clockNow() + skewMs;
  try {
    const afterReconnect = await readAfter(0);
    await rm(verifyFlag);
    await writeFile(offlineFlag, "");
    const offline = await readAfter(1 + 1 / 60);
    await rm(offlineFlag);
    const recovered = await readAfter(10 + 1 / 60);
    report.idleOffline = { afterReconnect, offline, recovered };
  } finally {
    Date.now = clockNow;
  }
  assert.ok(
    report.idleOffline.afterReconnect.verifyAccount,
    "the account with no reading shows that Google must verify it",
  );
  assert.ok(
    report.idleOffline.offline.sent === 1 && report.idleOffline.offline.failed,
    "an offline read replaces the verification failure",
  );
  assert.ok(
    report.idleOffline.recovered.sent === 1 && report.idleOffline.recovered.reading,
    "an idle account with no reading reads again after an offline failure",
  );

  await runCauseEffect(runtime.removeProviderAccount("antigravity", account.id));
  report.remove = { folderLeft: await exists(accountHome), rows: accountRows(runtime)?.length ?? 0 };
  assert.equal(report.remove.folderLeft, false);
  assert.equal(report.remove.rows, 1);

  await rm(log, { force: true });
  await runCauseEffect(runtime.signInProviderAccountOnHost("antigravity", null, openPage));
  report.signInAgain = {
    googleRequests: [...googleRequests],
    stored: store.list("antigravity").length,
    accountState: accountRows(runtime)?.[1]?.state,
  };
  assert.deepEqual(report.signInAgain.googleRequests, [], "the sign-in check sends nothing to Google");
  assert.equal(report.signInAgain.stored, 1);
  assert.equal(report.signInAgain.accountState, "connected");

  const [readAccount] = store.list("antigravity");
  assert.ok(readAccount);
  await writeFile(fullHomes, JSON.stringify([store.home(readAccount)]));
  process.env.FAKE_AGY_NO_USAGE = "1";
  await runCauseEffect(runtime.signInProviderAccountOnHost("antigravity", null, openPage));
  delete process.env.FAKE_AGY_NO_USAGE;
  const unread = store.list("antigravity").find((stored) => stored.id !== readAccount?.id);
  assert.ok(readAccount && unread);
  const unreadUsage = await runCauseEffect(runtime.accountUsage());
  report.unreadAccount = {
    accountState: accountRows(runtime)?.find((row) => row.id === unread.id)?.state,
    limit: unreadUsage.limits.find((limit) => limit.accountId === unread.id) ?? null,
    otherReading: unreadUsage.limits.some(
      (limit) => limit.accountId === readAccount.id && (limit.primary || limit.secondary),
    ),
  };
  assert.equal(report.unreadAccount.accountState, "connected");
  assert.deepEqual(
    report.unreadAccount.limit,
    { id: "antigravity", accountId: unread.id, primary: null, secondary: null, readFailed: true },
    "a connected account with no usage reading stays in Usage as not read",
  );
  assert.ok(report.unreadAccount.otherReading, "the other account keeps its reading");

  const accountsRuntime = runtime;
  const ownModels = (accountId: string) =>
    accountRows(accountsRuntime)
      ?.find((row) => row.id === accountId)
      ?.models?.map((model) => model.id) ?? [];
  const pidsIn = async (home: string) =>
    new Set((await entries()).filter((entry) => entry.home === home).map((entry) => entry.pid));
  await until("the account checks to end", async () =>
    [...(await pidsIn(store.home(unread))), ...(await pidsIn(store.home(readAccount)))].every((pid) => !isRunning(pid)),
  );
  const afterShortCheck = ownModels(unread.id);
  await writeFile(fullHomes, JSON.stringify([store.home(unread)]));
  await rm(log, { force: true });
  const startAgent = async (name: string, accountId: string) => {
    const worker = await runCauseEffect(
      agents.createAgent({ name, description: "", avatarSeed: name, avatarHue: null }),
    );
    await runCauseEffect(
      accountsRuntime.ensureAgentClient({ ...worker, provider: "antigravity" as const, providerAccountId: accountId }),
    );
  };
  await startAgent("full-list", unread.id);
  await writeFile(fullHomes, "[]");
  await startAgent("newer-short-list", unread.id);
  await startAgent("short-list", readAccount.id);
  const eventsIn = async (home: string, event: string) =>
    (await entries()).filter((entry) => entry.home === home && entry.event === event).length;
  const readsAtStart = await eventsIn(store.home(readAccount), "session/new");
  await until("both agent processes to list their models again", async () => {
    const reads = await eventsIn(store.home(readAccount), "session/new");
    const ended = await eventsIn(store.home(readAccount), "session/close");
    return ownModels(unread.id).length > 0 && reads > readsAtStart && ended === reads;
  });
  report.agentModels = {
    afterShortCheck,
    afterAgentStart: ownModels(unread.id),
    afterShortAgentStart: ownModels(readAccount.id),
  };
  assert.deepEqual(report.agentModels.afterShortCheck, [], "the account check found no model of its own");
  assert.deepEqual(
    report.agentModels.afterAgentStart,
    ["gemini-fake-pro"],
    "the agent process adds the model, also when a newer one lists less",
  );
  assert.deepEqual(report.agentModels.afterShortAgentStart, ["gemini-fake-pro"], "a short list removes no model");

  await writeFile(fullHomes, JSON.stringify([store.home(unread)]));
  await startAgent("before-restart", unread.id);
  await writeFile(fullHomes, "[]");
  await rm(log, { force: true });
  const nowBeforeRestart = Date.now;
  Date.now = () => nowBeforeRestart() + 6 * 60_000;
  try {
    await runCauseEffect(runtime.restartProviderWhenIdle("antigravity"));
    await until("the account check after a restart", async () => {
      const row = accountRows(accountsRuntime)?.find((entry) => entry.id === unread.id);
      const checks = (await entries()).filter((entry) => entry.home === store.home(unread) && entry.event === "start");
      return row?.state === "connected" && checks.length > 0 && checks.every(({ pid }) => !isRunning(pid));
    });
    await rm(log, { force: true });
    await startAgent("after-restart", unread.id);
    await until("the agent process after the restart to list its models again", async () => {
      const own = (await entries()).filter((entry) => entry.home === store.home(unread));
      const newest = own.findLast((entry) => entry.event === "start")?.pid;
      const count = (event: string) => own.filter((entry) => entry.pid === newest && entry.event === event).length;
      return count("session/new") > 1 && count("session/close") === count("session/new");
    });
  } finally {
    Date.now = nowBeforeRestart;
  }
  report.agentModels.afterRestart = ownModels(unread.id);
  assert.deepEqual(report.agentModels.afterRestart, [], "a process from before the restart adds no lost model");

  report.firstAccountTokens = {
    legacyUnchanged: (await readFile(join(defaultData, LEGACY_TOKEN_FILE), "utf8")) === defaultLegacy,
    importedUnchanged: (await readFile(join(defaultData, TOKEN_FILE), "utf8")) === imported,
  };
  assert.ok(report.firstAccountTokens.legacyUnchanged);
  assert.ok(report.firstAccountTokens.importedUnchanged);
  await stop(runtime);
  runtime = undefined;

  await rm(join(defaultData, TOKEN_FILE));
  await rm(log, { force: true });
  runtime = createRuntime(await cli("1.5.4"), store);
  await runCauseEffect(runtime.ensureProvider("antigravity"));
  const restart = (await entries()).find((entry) => entry.event === "start" && entry.home === defaultHome);
  report.noSecondImport = {
    tokenAtStart: restart?.tokenAtStart,
    tokenFile: await exists(join(defaultData, TOKEN_FILE)),
    legacyUnchanged: (await readFile(join(defaultData, LEGACY_TOKEN_FILE), "utf8")) === defaultLegacy,
  };
  assert.equal(report.noSecondImport.tokenAtStart, false, "the process started");
  assert.equal(report.noSecondImport.tokenFile, false, "no second copy");
  assert.ok(report.noSecondImport.legacyUnchanged);
  await stop(runtime);
  runtime = undefined;

  const keyHome = join(root, "key-gemini");
  const keyData = join(keyHome, "antigravity-acp");
  const keyLegacy = await legacyFolder(keyData, "not-a-google-sign-in", "gemini-api-key");
  process.env.GEMINI_HOME = keyHome;
  await rm(log, { force: true });
  runtime = createRuntime(await cli("1.5.4"), store);
  await runCauseEffect(runtime.ensureProvider("antigravity"));
  report.otherSignIn = {
    tokenFile: await exists(join(keyData, TOKEN_FILE)),
    marker: await exists(join(keyData, MARKER)),
    legacyUnchanged: (await readFile(join(keyData, LEGACY_TOKEN_FILE), "utf8")) === keyLegacy,
    started: (await entries()).some((entry) => entry.event === "start" && startedIn(entry, keyHome)),
  };
  assert.ok(report.otherSignIn.started, "a process started in the folder");
  assert.equal(report.otherSignIn.tokenFile, false, "another sign-in is not copied");
  assert.equal(report.otherSignIn.marker, false);
  assert.ok(report.otherSignIn.legacyUnchanged);
  await stop(runtime);
  runtime = undefined;

  const sameHome = join(root, "same-gemini");
  const sameData = join(sameHome, "antigravity-acp");
  const ownToken = (email: string) =>
    JSON.stringify({
      token: { access_token: "own", token_type: "Bearer", refresh_token: "own", expiry: "2099-01-01T00:00:00Z" },
      auth_method: "consumer",
      id_token_email: email,
    });
  await mkdir(sameData, { recursive: true });
  await writeFile(join(sameData, MARKER), "");
  await writeFile(join(sameData, TOKEN_FILE), ownToken(""), { mode: 0o600 });
  process.env.GEMINI_HOME = sameHome;
  process.env.FAKE_AGY_EMAIL = SAME_EMAIL;
  const sameStore = new ProviderAccountStore(join(root, "same-accounts.json"), join(root, "same-accounts"));
  await runCauseEffect(sameStore.load());
  runtime = createRuntime(await cli("1.5.4"), sameStore, null);
  await runCauseEffect(runtime.ensureProvider("antigravity"));
  const ownEmailAtStart = accountRows(runtime)?.[0]?.email ?? null;
  await writeFile(join(sameData, TOKEN_FILE), ownToken(SAME_EMAIL), { mode: 0o600 });
  const sameExit = await Effect.runPromiseExit(runtime.signInProviderAccountOnHost("antigravity", null, openPage));
  delete process.env.FAKE_AGY_EMAIL;
  const sameError = Exit.isFailure(sameExit) ? Cause.squash(sameExit.cause) : null;
  report.sameLogin = {
    ownEmailAtStart,
    error: sameError instanceof Error && sameError.cause instanceof Error ? sameError.cause.message : "",
    stored: sameStore.list("antigravity").length,
    rows: accountRows(runtime)?.length ?? 0,
  };
  assert.equal(report.sameLogin.ownEmailAtStart, null, "the first account had no email when Gemini started");
  assert.equal(report.sameLogin.error, sourceText("error.provider.accountAlreadyAdded", { provider: "Gemini" }));
  assert.equal(report.sameLogin.stored, 0, "the second sign-in with the same Google account is not kept");
  assert.equal(report.sameLogin.rows, 1);

  await rm(log, { force: true });
  const refusedExit = await Effect.runPromiseExit(runtime.connectProviderAccountKey("antigravity", null, REFUSED_KEY));
  const refusedError = Exit.isFailure(refusedExit) ? Cause.squash(refusedExit.cause) : null;
  const storedAfterRefused = sameStore.list("antigravity").length;
  await runCauseEffect(runtime.connectProviderAccountKey("antigravity", null, ACCOUNT_KEY));
  const [keyAccount] = sameStore.list("antigravity");
  assert.ok(keyAccount, "the key account is saved");
  const keyAccountHome = sameStore.home(keyAccount);
  const keyEntries = await entries();
  const keyAccountProcesses = keyEntries.filter((entry) => entry.event === "start" && entry.home === keyAccountHome);
  const keyAccountRow = accountRows(runtime)?.find((row) => row.id === keyAccount.id);
  await runCauseEffect(runtime.removeProviderAccount("antigravity", keyAccount.id));
  report.keyAccount = {
    refused: refusedError instanceof Error && refusedError.cause instanceof Error ? refusedError.cause.message : "",
    storedAfterRefused,
    row: keyAccountRow,
    accountProcesses: keyAccountProcesses.length,
    accountProcessesWithKey: keyAccountProcesses.filter((entry) => entry.key === ACCOUNT_KEY).length,
    keyAuthenticate: keyEntries.some(
      (entry) => entry.home === keyAccountHome && entry.event === "authenticate" && entry.methodId === "gemini-api-key",
    ),
    firstAccountKeys: keyEntries.filter((entry) => entry.home === sameHome).map((entry) => entry.key),
    usageReads: keyEntries.filter((entry) => entry.event === "usage").length,
    keyChecks: [...keyChecks],
    removed: { key: accountKeys.get(`antigravity:${keyAccount.id}`) ?? null, rows: accountRows(runtime)?.length ?? 0 },
  };
  assert.equal(report.keyAccount.refused, sourceText("error.provider.accountKeyRefused", { provider: "Gemini" }));
  assert.equal(report.keyAccount.storedAfterRefused, 0, "a refused key leaves no account");
  assert.equal(report.keyAccount.row?.state, "connected");
  assert.equal(report.keyAccount.row?.usesApiKey, true, "the row shows that the account uses an API key");
  assert.ok(report.keyAccount.accountProcesses > 0, "the account check started Gemini in the account folder");
  assert.equal(report.keyAccount.accountProcessesWithKey, report.keyAccount.accountProcesses);
  assert.ok(report.keyAccount.keyAuthenticate, "the account signs in with its key");
  assert.ok(
    report.keyAccount.firstAccountKeys.every((key) => key === null),
    "the first account does not get the key of the key account",
  );
  assert.equal(report.keyAccount.usageReads, 0, "a key account does not read the plan usage");
  assert.deepEqual(report.keyAccount.keyChecks, ["other", "good"]);
  assert.deepEqual(report.keyAccount.removed, { key: null, rows: 1 });
  await stop(runtime);
  runtime = undefined;

  const both = ["1.6.1", "1.6.2"];
  const refused = sourceText("error.provider.geminiModelsAccountRefused");
  const addedAccount = await updateWithoutModels("refused", { versions: both, log: REFUSED_LOG, addedAccount: true });
  const onlyAccount = await updateWithoutModels("only", { versions: both, log: REFUSED_LOG, addedAccount: false });
  const brokenCli = await updateWithoutModels("broken", { versions: ["1.6.2"], log: "", addedAccount: true });
  const network = await updateWithoutModels("network", { versions: both, log: NETWORK_LOG, addedAccount: true });
  const lost = { versions: both, log: REFUSED_LOG, lostWhileRunning: true };
  const addedAccountLost = await updateWithoutModels("added-lost", {
    ...lost,
    addedAccount: true,
    removesAccount: "idle",
  });
  const onlyAccountLost = await updateWithoutModels("only-lost", { ...lost, addedAccount: false });
  const failedSignIn = await updateWithoutModels("failed-sign-in", {
    versions: both,
    log: REFUSED_LOG,
    addedAccount: true,
    failsSignIn: true,
    lostWhileRunning: true,
    restartsFirst: true,
  });
  const networkAfterIdleStop = await updateWithoutModels("idle-network", {
    versions: both,
    log: REFUSED_LOG,
    addedAccount: true,
    logAfterIdleStop: NETWORK_LOG,
  });
  report.updateWithoutModels = {
    networkAfterIdleStop,
    failedSignIn,
    addedAccount,
    onlyAccount,
    brokenCli,
    network,
    addedAccountLost,
    onlyAccountLost,
  };
  assert.deepEqual(
    addedAccountLost,
    { ...addedAccount, stateAfterRemoval: "sign-in-required", messageAfterRemoval: refused },
    "the same result when the account loses its models while it runs",
  );
  assert.equal(failedSignIn.accountsAfterRestart?.[0], "signed-out", "a restart ends the first account only");
  assert.deepEqual(
    failedSignIn.accountsAfterFailedSignIn,
    ["signed-out", "connected"],
    "a failed sign-in of the first account keeps the added account",
  );
  assert.equal(failedSignIn.ownMessageAfterIdleStop, refused, "the reason stays when the idle process stops");
  assert.equal(
    failedSignIn.ownAgentAfterFailedSignIn,
    "Sign in with Google to use Gemini.",
    "after the sign-out, the first account needs a sign-in and shows no old refusal",
  );
  assert.equal(failedSignIn.ownMessageAfterRefusedSignIn, refused, "a new sign-in that Google refuses shows why");
  assert.equal(failedSignIn.ownAgentAfterAccess, null, "the first account works again when it gets its models");
  assert.deepEqual(addedAccount, {
    before: "available",
    updateError: null,
    state: "available",
    version: "1.6.2",
    message: null,
    accounts: ["signed-out", "connected"],
    ownAccountMessage: refused,
    addedAccountAgent: null,
    ownAgent: refused,
    accountsAfterRestart: null,
    ownMessageAfterIdleStop: null,
    accountsAfterFailedSignIn: null,
    ownAgentAfterFailedSignIn: null,
    ownMessageAfterRefusedSignIn: null,
    stateAfterRemoval: null,
    messageAfterRemoval: null,
    ownAgentAfterAccess: null,
  });
  const noModels = sourceText("error.provider.geminiNoModels");
  report.shortGoogleFailure = await shortGoogleFailure();
  assert.deepEqual(
    report.shortGoogleFailure,
    {
      ownAfterRestart: null,
      updateError: sourceText("error.provider.cliUpdateFailed", { provider: "Gemini", reason: noModels }),
      version: "1.6.1",
      ownAfterUpdate: null,
      duringFailure: noModels,
      mayRetry: true,
      afterFailure: null,
      addedProcessKept: true,
    },
    "a short failure at Google does not sign out the first account",
  );
  for (const removesAccount of ["idle", "busy"] as const) {
    const removed = await updateWithoutModels(`short-removal-${removesAccount}`, {
      versions: both,
      log: BUSY_LOG,
      addedAccount: true,
      removesAccount,
    });
    assert.equal(removed.updateError, null);
    assert.equal(removed.stateAfterRemoval, "error", "routines do not wait for a sign-in that is not needed");
    assert.equal(removed.messageAfterRemoval, noModels);
    assert.equal(removed.ownAgentAfterAccess, null);
  }
  const removedWhileBusy = await updateWithoutModels("busy-removal", {
    ...lost,
    addedAccount: true,
    removesAccount: "busy",
  });
  assert.deepEqual(removedWhileBusy, addedAccountLost, "the same result when Gemini is busy at the removal");
  assert.equal(onlyAccount.updateError, null, "the new CLI stays when the only account has no models");
  assert.equal(onlyAccount.version, "1.6.2");
  assert.equal(onlyAccount.message, refused, "the row shows the account problem, not a failed update");
  assert.equal(onlyAccount.ownAgentAfterAccess, null);
  assert.equal(onlyAccountLost.updateError, null);
  assert.equal(onlyAccountLost.state, "sign-in-required");
  assert.equal(onlyAccountLost.version, "1.6.2");
  assert.equal(onlyAccountLost.message, refused);
  assert.equal(onlyAccountLost.ownAgentAfterAccess, null);
  assert.equal(
    brokenCli.updateError,
    sourceText("error.provider.cliUpdateFailed", {
      provider: "Gemini",
      reason: sourceText("error.provider.geminiNoModels"),
    }),
  );
  assert.equal(brokenCli.version, "1.6.1", "a CLI that loses the models of a working account is not kept");
  assert.equal(brokenCli.ownAgent, null, "the own account keeps its working process");
  assert.equal(brokenCli.addedAccountAgent, null);
  assert.equal(
    network.updateError,
    sourceText("error.provider.cliUpdateFailed", {
      provider: "Gemini",
      reason: sourceText("error.provider.serviceUnreachableRefresh", { provider: "Gemini" }),
    }),
    "a network failure does not count as an account without models",
  );
  assert.equal(networkAfterIdleStop.before, "available");
  assert.equal(
    networkAfterIdleStop.updateError,
    network.updateError,
    "the reason from before an idle stop does not hide a failed start",
  );

  report.passed = true;
} finally {
  if (runtime) await stop(runtime);
  for (const [name, value] of Object.entries(savedEnvironment)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  database.close();
}
process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
