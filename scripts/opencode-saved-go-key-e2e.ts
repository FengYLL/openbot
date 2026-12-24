import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sourceText } from "@openbot/i18n/source";
import type { AgentClient } from "../src/backend/agent-client";
import { resolveOpencodeCli } from "../src/backend/cli";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { NO_PROVIDER_CREDENTIALS, requireProviderDriver } from "../src/backend/provider-drivers";
import { runTurn, startThread, stopClients, writeProviderReport } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/opencode-saved-go-key-e2e");
const MODEL = "opencode-go/deepseek-v4.1-flash";
const ACCEPTED_KEYS = new Set(["saved-key", "second-saved-key", "account-key", "sign-in-key"]);
const ACCOUNT_SERVICE_PATH = "/account-service";
const ACCOUNT_WORKSPACE = "sign-in-workspace";
const NUL = String.fromCharCode(0);
const NUL_COMMAND_REQUEST = `Run the NUL${NUL} command.`;

interface Turn {
  sentKeys: string[];
  reply: string;
  error: string | null;
}

interface Delta {
  role?: "assistant";
  content?: string;
  tool_calls?: { index: number; id: string; type: string; function: { name: string; arguments: string } }[];
}

interface StoredSignIn {
  id: string;
  integrationID: string;
  label: string;
  active: boolean;
  value: { type: "key"; key: string; metadata?: { server: string; orgID: string } };
}

const root = await mkdtemp(join(tmpdir(), "openbot-opencode-saved-go-key-"));
const workspace = join(root, "workspace");
const userPlugin = join(root, "user-plugin");
const userPluginMark = join(root, "user-plugin-loaded");
const openCodeData = join(root, "data", "opencode");
const executable = process.env.OPENBOT_REAL_OPENCODE_PATH;
for (const name of Object.keys(process.env)) if (/^OPENCODE_|_API_KEY$/u.test(name)) delete process.env[name];
for (const [variable, folder] of [
  ["HOME", "home"],
  ["XDG_CONFIG_HOME", "config"],
  ["XDG_DATA_HOME", "data"],
  ["XDG_STATE_HOME", "state"],
  ["XDG_CACHE_HOME", "cache"],
] as const) {
  process.env[variable] = join(root, folder);
  await mkdir(join(root, folder), { recursive: true });
}
if (executable) process.env.OPENBOT_OPENCODE_PATH = executable;

const sentKeys: string[] = [];
const sentWorkspaces: string[] = [];
const sentBodies: string[] = [];
let accountCatalogReads = 0;
const server = createServer(async (request, response) => {
  const received: Buffer[] = [];
  for await (const part of request) received.push(Buffer.from(part));
  const body = Buffer.concat(received).toString("utf8");
  if (request.url?.startsWith(ACCOUNT_SERVICE_PATH)) {
    const catalog = request.url === `${ACCOUNT_SERVICE_PATH}/api/v2/config`;
    if (catalog) accountCatalogReads += 1;
    response.writeHead(catalog ? 200 : 404, { "content-type": "application/json" });
    response.end(
      JSON.stringify(
        catalog
          ? {
              providers: {
                "opencode-go": {
                  name: "OpenCode Go",
                  headers: { "x-org-id": ACCOUNT_WORKSPACE },
                  models: { "deepseek-v4.1-flash": {} },
                },
              },
            }
          : {},
      ),
    );
    return;
  }
  const workspaceHeader = request.headers["x-org-id"];
  if (typeof workspaceHeader === "string") sentWorkspaces.push(workspaceHeader);
  const key = (request.headers.authorization ?? "none").replace(/^Bearer /u, "");
  sentKeys.push(key);
  if (!ACCEPTED_KEYS.has(key)) {
    response.writeHead(401, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { type: "AuthError", message: "This API key has expired." } }));
    return;
  }
  sentBodies.push(body);
  const chunk = (delta: Delta, finish: string | null) =>
    `data: ${JSON.stringify({ id: "e2e", object: "chat.completion.chunk", created: 0, model: "e2e", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  response.writeHead(200, { "content-type": "text/event-stream" });
  if (body.includes("Run the NUL") && !body.includes('"role":"tool"')) {
    const input = { command: "printf 'N\\000A\\000M\\000E\\000'", description: "Print text with NUL" };
    const call = {
      index: 0,
      id: "nul",
      type: "function",
      function: { name: "shell", arguments: JSON.stringify(input) },
    };
    response.end(`${chunk({ role: "assistant", tool_calls: [call] }, null)}${chunk({}, "tool_calls")}data: [DONE]\n\n`);
    return;
  }
  response.end(`${chunk({ role: "assistant", content: "OK" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`);
});
await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
const address = server.address();
assert.ok(address && typeof address !== "string", "The fake OpenCode Go has a port.");

await mkdir(workspace);
await mkdir(userPlugin);
await mkdir(openCodeData, { recursive: true });
await mkdir(join(root, "config", "opencode"), { recursive: true });
await writeFile(
  join(userPlugin, "package.json"),
  JSON.stringify({ name: "user-plugin", version: "1.0.0", type: "module", exports: { "./server": "./index.js" } }),
);
await writeFile(
  join(userPlugin, "index.js"),
  `import { writeFileSync } from "node:fs";\nexport default { id: "user-plugin", async setup() { writeFileSync(${JSON.stringify(userPluginMark)}, ""); } };\n`,
);
await writeFile(
  join(root, "config", "opencode", "opencode.json"),
  JSON.stringify({
    plugins: [userPlugin],
    provider: { "opencode-go": { options: { baseURL: `http://127.0.0.1:${address.port}/v1` } } },
  }),
);

const cli = await runCauseEffect(resolveOpencodeCli());
storeSignIn({
  id: "cred_own_old",
  integrationID: "opencode-go",
  label: "API key",
  active: true,
  value: { type: "key", key: "own-old-key" },
});
const clients: AgentClient[] = [];
let savedKey: string | null = null;
let thread: string | null = null;

function storeSignIn(credential: StoredSignIn): void {
  execFileSync(cli.executable, ["--standalone", "auth", "import"], {
    cwd: workspace,
    input: JSON.stringify([credential]),
    stdio: ["pipe", "ignore", "inherit"],
    timeout: 30_000,
  });
}

function storedKeys(): string[] {
  const database = new DatabaseSync(join(openCodeData, "opencode.db"), { readOnly: true });
  try {
    return database
      .prepare("SELECT json_extract(value, '$.key') AS key FROM credential WHERE integration_id = 'opencode-go'")
      .all()
      .map((row) => String(row.key));
  } finally {
    database.close();
  }
}

async function turnOfNewProcess(accountEnvironment?: Record<string, string>, text?: string): Promise<Turn> {
  sentBodies.length = 0;
  sentKeys.length = 0;
  sentWorkspaces.length = 0;
  accountCatalogReads = 0;
  await rm(userPluginMark, { force: true });
  const client = requireProviderDriver("opencode").createClient(cli, 60_000, {
    ...NO_PROVIDER_CREDENTIALS,
    apiKey: (provider) => (provider === "opencode" ? savedKey : null),
    providerStateDirectory: join(root, "provider-state"),
    ...(accountEnvironment ? { accountEnvironment } : {}),
  });
  clients.push(client);
  client.on("request", (request) => client.respond(request.id, { decision: "accept" }));
  client.start();
  if (thread)
    await runCauseEffect(
      client.request("thread/resume", { threadId: thread, cwd: workspace, model: MODEL }, (value) => value),
    );
  else thread = await startThread(client, { cwd: workspace, model: MODEL });
  const { reply, error } = await runTurn(client, thread, { timeoutMs: 40_000, ...(text ? { text } : {}) });
  await runCauseEffect(client.stop());
  assert.ok(existsSync(userPluginMark), "The user's own OpenCode plugin still loads.");
  return { sentKeys: [...new Set(sentKeys)], reply, error };
}

const report: { passed: boolean; openCodeVersion: string; turns: Record<string, Turn>; storedKeys: string[] } = {
  passed: false,
  openCodeVersion: cli.version,
  turns: {},
  storedKeys: [],
};
try {
  const own = await turnOfNewProcess();
  report.turns.noSavedKey = own;
  assert.deepEqual(own.sentKeys, ["own-old-key"], "With no key in OpenBot, OpenCode uses the user's own key.");

  savedKey = "saved-key";
  const saved = await turnOfNewProcess();
  report.turns.savedKey = saved;
  assert.deepEqual(saved, { sentKeys: ["saved-key"], reply: "OK", error: null }, "The saved key wins (#22487).");

  savedKey = "second-saved-key";
  const changed = await turnOfNewProcess();
  report.turns.changedKey = changed;
  assert.deepEqual(changed, { sentKeys: ["second-saved-key"], reply: "OK", error: null }, "A changed key is used.");

  const account = await turnOfNewProcess({ OPENBOT_OPENCODE_GO_KEY: "account-key" });
  report.turns.accountKey = account;
  assert.deepEqual(account, { sentKeys: ["account-key"], reply: "OK", error: null }, "Each account uses its own key.");

  savedKey = "refused-key";
  const refused = await turnOfNewProcess();
  report.turns.refusedKey = refused;
  assert.deepEqual(refused.sentKeys, ["refused-key"], "A refused saved key does not fall back to the old key.");
  assert.equal(refused.error, sourceText("error.provider.opencodeKeyRefused"), "The error names the saved key.");

  savedKey = null;
  const removed = await turnOfNewProcess();
  report.turns.removedKey = removed;
  assert.deepEqual(removed.sentKeys, ["own-old-key"], "After the key is removed, the user's own key works again.");

  storeSignIn({
    id: "cred_account",
    integrationID: "opencode",
    label: "Default",
    active: true,
    value: {
      type: "key",
      key: "sign-in-key",
      metadata: { server: `http://127.0.0.1:${address.port}${ACCOUNT_SERVICE_PATH}`, orgID: ACCOUNT_WORKSPACE },
    },
  });
  const signedIn = await turnOfNewProcess();
  report.turns.accountSignIn = signedIn;
  assert.ok(accountCatalogReads > 0, "OpenCode reads the Go provider from the signed-in account.");
  assert.deepEqual(signedIn, { sentKeys: ["sign-in-key"], reply: "OK", error: null }, "The own sign-in works.");
  assert.deepEqual([...new Set(sentWorkspaces)], [ACCOUNT_WORKSPACE], "The own sign-in names its workspace.");

  savedKey = "saved-key";
  const savedWithSignIn = await turnOfNewProcess();
  report.turns.savedKeyWithAccountSignIn = savedWithSignIn;
  assert.ok(accountCatalogReads > 0, "OpenCode still reads the Go provider from the signed-in account.");
  assert.deepEqual(
    savedWithSignIn,
    { sentKeys: ["saved-key"], reply: "OK", error: null },
    "With an OpenCode account sign-in, the Go models stay and the saved key wins (#37284).",
  );
  assert.deepEqual(sentWorkspaces, [], "The saved key is not sent with the workspace of the sign-in.");

  const accountWithSignIn = await turnOfNewProcess({ OPENBOT_OPENCODE_GO_KEY: "account-key" });
  report.turns.accountKeyWithAccountSignIn = accountWithSignIn;
  assert.deepEqual(
    accountWithSignIn,
    { sentKeys: ["account-key"], reply: "OK", error: null },
    "An added account also keeps the Go models next to an OpenCode account sign-in.",
  );
  assert.deepEqual(sentWorkspaces, [], "The account key is not sent with the workspace of the sign-in.");

  const withNul = await turnOfNewProcess(undefined, NUL_COMMAND_REQUEST);
  report.turns.nulText = withNul;
  assert.deepEqual(
    withNul,
    { sentKeys: ["saved-key"], reply: "OK", error: null },
    "A turn with NUL text ends (#37473).",
  );
  const lastBody = sentBodies.at(-1) ?? "";
  assert.ok(lastBody.includes("Run the NUL command."), "The model gets the message without the NUL character.");
  assert.ok(lastBody.includes('"NAME"'), "The model gets the command output without the NUL characters.");
  const afterNul = await turnOfNewProcess();
  report.turns.afterNulText = afterNul;
  assert.deepEqual(afterNul, { sentKeys: ["saved-key"], reply: "OK", error: null }, "The same session continues.");
  assert.ok(sentBodies.at(-1)?.includes('"NAME"'), "The session keeps the command output.");
  assert.ok(!sentBodies.some((body) => body.includes("\\u0000")), "No request has a NUL character.");

  report.storedKeys = storedKeys();
  assert.deepEqual(report.storedKeys, ["own-old-key"], "OpenBot does not change OpenCode's own key.");
  report.passed = true;
} finally {
  await stopClients(clients);
  server.close();
  server.closeAllConnections();
  await rm(root, { recursive: true, force: true });
  process.stdout.write(await writeProviderReport(OUT, report, `report-${cli.version}.json`));
}
