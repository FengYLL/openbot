import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { GITHUB_CONNECTOR_MCP_SERVER_ID, type McpServerConfig } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect } from "effect";
import { z } from "zod";
import { McpGateway } from "../src/backend/agent/mcp-gateway";
import {
  handleMcpServerTool,
  marketplaceAppStatus,
  mcpServersFromGateway,
  searchSignIns,
} from "../src/backend/agent/mcp-tools";
import { isMcpSignInDiagnostic } from "../src/backend/agent/provider-diagnostics";
import { runCauseEffect } from "../src/backend/effect-boundary";
import {
  McpOAuth,
  type McpOAuthRecord,
  type McpOAuthStorage,
  mcpOAuthRecordSchema,
} from "../src/backend/mcp-oauth-provider";
import { testMcpServer } from "../src/backend/mcp-probe";
import { McpServerStore } from "../src/backend/mcp-server-store";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { NO_PROVIDER_CREDENTIALS } from "../src/backend/provider-drivers";
import { McpOAuthStore } from "../src/main/mcp-oauth-store";

const out = resolve(import.meta.dirname, "../.openbot-build/mcp-sign-in-client-metadata-document-e2e");
const CLIENT_METADATA_URL = "https://openbot.run/oauth/mcp-client.json";
const REDIRECT_URL = "http://127.0.0.1:28417/mcp-auth";
const OTHER_REDIRECT_URL = "http://127.0.0.1:28418/mcp-auth";
const ACCESS_TOKEN = "e2e-access-token";
const ACCEPTED_GRANT = "e2e-grant";
const REFUSED_GRANT = "e2e-refused-grant";
const REGISTERED_CLIENT = "e2e-registered-client";

const rpcRequest = z.object({ id: z.union([z.number(), z.string()]).optional(), method: z.string() });

interface FakeServer {
  url: string;
  pageClientIds: (string | null)[];
  pageRedirectUris: (string | null)[];
  tokenClientIds: (string | null)[];
  tokenRequestsWithSecret: boolean[];
  registrations: number;
  toolLists: number;
  offersSignIn: boolean;
  offline: boolean;
  refusal: 401 | 403 | null;
  unsignedRequests: number;
  close: () => Promise<void>;
}

interface Case {
  name: string;
  attempts: { toolCount: number; error: string | null }[];
  pageClientIds: (string | null)[];
  tokenClientIds: (string | null)[];
  tokenRequestsWithSecret: boolean[];
  registrations: number;
  toolLists: number;
  storedClient: { clientId: string; redirectUris: string[] } | null;
  signedIn: boolean;
  afterRestart: { toolCount: number; error: string | null } | null;
  failures: string[];
}

interface TestConnectionCase {
  name: string;
  tests: { place: "here" | "host"; error: string | null }[];
  signInError: string | null;
  agentTest: { status: unknown; error: unknown; lastSignInError: unknown; toolCount: unknown; signInCards: number };
  search: { statuses: unknown[]; signInCards: number };
  appStatus: unknown;
  pagesOpened: number;
  registrations: number;
  failures: string[];
}

const report: {
  passed: boolean;
  cases: (Case | HostMetadataCase | PortChangeCase | TestConnectionCase | UnsignedCase | UnusableAnswerCase)[];
  failures: string[];
} = {
  passed: false,
  cases: [],
  failures: [],
};

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function json(response: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(value));
}

type Refusal = false | "access" | "redirect" | "refresh-grant";

async function fakeServer(
  registration: boolean,
  refused: Refusal = false,
  document = true,
  publicTools = false,
  signInServer: { issuer: string; hostMetadata: unknown; hostStatus: number } | null = null,
): Promise<FakeServer> {
  const state: Omit<FakeServer, "url" | "close"> = {
    pageClientIds: [],
    pageRedirectUris: [],
    tokenClientIds: [],
    tokenRequestsWithSecret: [],
    registrations: 0,
    toolLists: 0,
    offersSignIn: true,
    offline: false,
    refusal: publicTools ? null : 401,
    unsignedRequests: 0,
  };
  let base = "";
  const server: Server = createServer((request, response) => {
    void (async () => {
      const path = new URL(request.url ?? "/", base).pathname;
      if (state.offline) return json(response, 503, { error: "unavailable" });
      if (!state.offersSignIn && path !== "/mcp") return json(response, 404, { error: "not found" });
      if (request.method === "GET" && path === "/.well-known/oauth-protected-resource/mcp")
        return json(response, 200, { resource: `${base}/mcp`, authorization_servers: [signInServer?.issuer ?? base] });
      if (signInServer && path !== "/mcp")
        return path === "/.well-known/oauth-authorization-server"
          ? json(response, signInServer.hostStatus, signInServer.hostMetadata)
          : json(response, 404, { error: "not found" });
      if (request.method === "GET" && path === "/.well-known/oauth-authorization-server")
        return json(response, 200, {
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          ...(registration ? { registration_endpoint: `${base}/register` } : {}),
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          grant_types_supported:
            refused === "refresh-grant" ? ["authorization_code"] : ["authorization_code", "refresh_token"],
          token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
          client_id_metadata_document_supported: document,
        });
      if (request.method === "POST" && path === "/register") {
        state.registrations++;
        if (refused === "redirect")
          return json(response, 400, {
            error: "invalid_redirect_uri",
            error_description: "Redirect URI is not an allowed MCP client",
          });
        if (refused === "access")
          return json(response, 403, {
            error: "access_denied",
            error_description: "Dynamic client registration is disabled",
          });
        const asked = z
          .object({ redirect_uris: z.array(z.string()), grant_types: z.array(z.string()).optional() })
          .parse(JSON.parse(await body(request)));
        if (refused === "refresh-grant" && asked.grant_types?.join() !== "authorization_code")
          return json(response, 400, { error: "invalid_client_metadata" });
        return json(response, 201, {
          client_id: REGISTERED_CLIENT,
          token_endpoint_auth_method: "none",
          redirect_uris: asked.redirect_uris,
        });
      }
      if (request.method === "POST" && path === "/token") {
        const form = new URLSearchParams(await body(request));
        state.tokenClientIds.push(form.get("client_id"));
        state.tokenRequestsWithSecret.push(request.headers.authorization !== undefined || form.has("client_secret"));
        if (form.get("code") !== ACCEPTED_GRANT) return json(response, 400, { error: "invalid_grant" });
        return json(response, 200, {
          access_token: ACCESS_TOKEN,
          ...(refused === "refresh-grant" ? {} : { refresh_token: "e2e-refresh-token" }),
          token_type: "Bearer",
          expires_in: 3600,
        });
      }
      if (path !== "/mcp") return json(response, 404, { error: "not found" });
      const signed = request.headers.authorization === `Bearer ${ACCESS_TOKEN}`;
      if (!signed) state.unsignedRequests++;
      if (state.refusal !== null && !signed)
        return json(
          response,
          state.refusal,
          { error: "unauthorized" },
          state.offersSignIn
            ? { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }
            : {},
        );
      const message = rpcRequest.parse(JSON.parse(await body(request)));
      if (message.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      if (message.method === "initialize")
        return json(response, 200, {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "client-metadata-document", version: "1" },
          },
        });
      if (message.method === "tools/list") {
        state.toolLists++;
        return json(response, 200, {
          jsonrpc: "2.0",
          id: message.id,
          result: { tools: [{ name: "text_to_speech", description: "speak", inputSchema: { type: "object" } }] },
        });
      }
      return json(response, 200, { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "unknown" } });
    })().catch((error: unknown) => {
      response.writeHead(500).end(String(error));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object", "the server listens on a TCP port");
  base = `http://127.0.0.1:${address.port}`;
  return Object.assign(state, {
    url: `${base}/mcp`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  });
}

function httpConfig(url: string): McpServerConfig {
  return {
    id: "client-metadata-document",
    name: "client_metadata_document",
    transport: "http",
    enabled: true,
    command: "",
    args: [],
    env: [],
    envPassthrough: [],
    workingDirectory: "",
    url,
    headers: [],
  };
}

function mapStorage(records: Map<string, McpOAuthRecord>): McpOAuthStorage {
  return {
    read: (resource) => records.get(resource) ?? null,
    write: (resource, record) =>
      Effect.sync(() => void records.set(resource, mcpOAuthRecordSchema.parse(JSON.parse(JSON.stringify(record))))),
    clear: (resource) => Effect.sync(() => void records.delete(resource)),
  };
}

function oauthOn(
  records: Map<string, McpOAuthRecord> | McpOAuthStorage,
  server: FakeServer,
  redirectUrl = REDIRECT_URL,
  grant = () => ACCEPTED_GRANT,
): McpOAuth {
  const oauth: McpOAuth = new McpOAuth({
    storage: records instanceof Map ? mapStorage(records) : records,
    openExternal: async (page) => {
      const url = new URL(page);
      server.pageClientIds.push(url.searchParams.get("client_id"));
      server.pageRedirectUris.push(url.searchParams.get("redirect_uri"));
      const state = url.searchParams.get("state");
      assert.ok(state, "the page has a state");
      setTimeout(() => oauth.receiveAuthorizationCode(state, grant()), 50);
    },
    redirectUrl,
    signInTimeoutMs: 10_000,
  });
  return oauth;
}

function probe(
  oauth: McpOAuth,
  url: string,
  headers: McpServerConfig["headers"] = [],
): Promise<{ toolCount: number; error: string | null }> {
  const authority = {
    accessToken: (resource: string) => oauth.accessToken(resource),
    signIn: (resource: string) => oauth.signIn(resource),
  };
  return runCauseEffect(testMcpServer({ ...httpConfig(url), headers }, 10_000, undefined, authority, "here"));
}

async function runCase(
  name: string,
  registration: boolean,
  refused: Refusal = false,
  document = true,
  storedDocument = false,
): Promise<Case> {
  const server = await fakeServer(registration, refused, document);
  const records = new Map<string, McpOAuthRecord>();
  const issuer = new URL(server.url).origin;
  if (storedDocument)
    records.set(server.url, {
      client: {
        client_id: CLIENT_METADATA_URL,
        redirect_uris: [REDIRECT_URL],
        token_endpoint_auth_method: "none",
        issuer,
      },
      discovery: { authorizationServerUrl: issuer },
    });
  const oauth = oauthOn(records, server);
  let restarted: McpOAuth | null = null;
  try {
    const first = await probe(oauth, server.url);
    await runCauseEffect(oauth.close());
    restarted = oauthOn(records, server);
    const afterRestart = await probe(restarted, server.url);
    const client = records.get(server.url)?.client;
    return {
      name,
      attempts: [first],
      pageClientIds: [...server.pageClientIds],
      tokenClientIds: [...server.tokenClientIds],
      tokenRequestsWithSecret: [...server.tokenRequestsWithSecret],
      registrations: server.registrations,
      toolLists: server.toolLists,
      storedClient: client ? { clientId: client.client_id, redirectUris: client.redirect_uris } : null,
      signedIn: restarted.signedIn(server.url),
      afterRestart,
      failures: [],
    };
  } finally {
    if (restarted) await runCauseEffect(restarted.close());
    await server.close();
  }
}

interface PortChangeCase {
  name: string;
  attempts: { toolCount: number; error: string | null }[];
  pageClientIds: (string | null)[];
  pageRedirectUris: (string | null)[];
  registrations: number;
  storedRedirectUris: string[] | null;
  failures: string[];
}

async function runPortChange(): Promise<PortChangeCase> {
  const server = await fakeServer(false);
  const records = new Map<string, McpOAuthRecord>();
  const first = oauthOn(records, server);
  let second: McpOAuth | null = null;
  try {
    const attempts = [await probe(first, server.url)];
    await runCauseEffect(first.signOut(server.url));
    await runCauseEffect(first.close());
    second = oauthOn(records, server, OTHER_REDIRECT_URL);
    attempts.push(await probe(second, server.url));
    return {
      name: "client-metadata-document-port-change",
      attempts,
      pageClientIds: [...server.pageClientIds],
      pageRedirectUris: [...server.pageRedirectUris],
      registrations: server.registrations,
      storedRedirectUris: records.get(server.url)?.client?.redirect_uris ?? null,
      failures: [],
    };
  } finally {
    if (second) await runCauseEffect(second.close());
    await server.close();
  }
}

interface TestConnectionSetup {
  publicTools?: boolean;
  failedSignIn?: boolean;
  signedInBeforeFailureClears?: boolean;
  noSignInAndOfflineOnce?: boolean;
  key?: string;
  inAgentTask?: boolean;
}

async function runTestConnection(
  name: string,
  registration: boolean,
  signInApp: boolean,
  setup: TestConnectionSetup = {},
): Promise<TestConnectionCase> {
  const server = await fakeServer(registration, false, false, setup.publicTools);
  let grant = setup.failedSignIn ? REFUSED_GRANT : ACCEPTED_GRANT;
  const oauth = oauthOn(new Map<string, McpOAuthRecord>(), server, REDIRECT_URL, () => grant);
  const root = await mkdtemp(join(tmpdir(), "openbot-mcp-sign-in-app-test-"));
  const database = new OpenBotDatabase(root);
  let gateway: McpGateway | null = null;
  try {
    await runCauseEffect(database.initialize());
    const store = new McpServerStore(database);
    let config = store.save({ ...httpConfig(server.url), id: "" });
    if (signInApp)
      await runCauseEffect(oauth.saveSignInApp(server.url, { clientId: "e2e-app", clientSecret: null, scope: "" }));
    gateway = new McpGateway({
      servers: store,
      credentials: { ...NO_PROVIDER_CREDENTIALS, mcpOAuth: oauth },
      computerUseMcpServer: () => null,
      logger: createOpenBotLogger("agent-service", () => undefined),
      hooks: { emitError: () => undefined, refreshAllAgentRuntimes: () => Effect.void },
    });
    server.offersSignIn = !setup.noSignInAndOfflineOnce;
    server.offline = setup.noSignInAndOfflineOnce === true;
    const signInError = setup.failedSignIn ? (await runCauseEffect(gateway.signIn({ config }))).error : null;
    server.offline = false;
    if (setup.signedInBeforeFailureClears) {
      grant = ACCEPTED_GRANT;
      assert.equal((await probe(oauth, server.url)).error, null);
      assert.ok(oauth.signedIn(server.url), "the second sign-in saved a token");
    }
    if (setup.key)
      config = store.save({ ...config, headers: [{ key: "Authorization", value: `Bearer ${setup.key}` }] });
    const tests: TestConnectionCase["tests"] = [];
    for (const place of ["here", "host"] as const) {
      const result = await runCauseEffect(gateway.test({ config }, { signInPlace: place }));
      tests.push({ place, error: result.error });
    }
    const tools = mcpServersFromGateway(gateway);
    const agentCards: string[] = [];
    const response = await runCauseEffect(
      handleMcpServerTool(tools, {
        tool: "test_mcp_server",
        agentId: "agent-a",
        threadId: "chat-a",
        arguments: { name: config.name },
        approve: () => Effect.succeed(true),
        keysFromPerson: () => Effect.succeed(true),
        requestSignIn: (row) => Effect.sync(() => void agentCards.push(row.id)),
        inAgentTask: setup.inAgentTask ?? false,
        added: () => Effect.void,
        removed: () => Effect.void,
      }),
    );
    const text = response.contentItems[0]?.type === "inputText" ? response.contentItems[0].text : "{}";
    const agentResult = z
      .object({
        status: z.unknown(),
        error: z.unknown().optional(),
        lastSignInError: z.unknown().optional(),
        toolCount: z.unknown().optional(),
      })
      .parse(JSON.parse(text));
    const searchCards: string[] = [];
    const found = await runCauseEffect(
      searchSignIns(tools, [config], {
        requestSignIn: (row) => Effect.sync(() => void searchCards.push(row.id)),
        inAgentTask: false,
      }),
    );
    const app = await runCauseEffect(
      marketplaceAppStatus(
        tools,
        { config, setupSteps: [] },
        { agentId: "agent-a", threadId: "chat-a" },
        () => Effect.void,
      ),
    );
    const appText = app.contentItems[0]?.type === "inputText" ? app.contentItems[0].text : "{}";
    return {
      name,
      tests,
      signInError,
      agentTest: {
        status: agentResult.status,
        error: agentResult.error,
        lastSignInError: agentResult.lastSignInError,
        toolCount: agentResult.toolCount,
        signInCards: agentCards.length,
      },
      search: { statuses: found.map((entry) => entry.status), signInCards: searchCards.length },
      appStatus: z.object({ status: z.unknown() }).parse(JSON.parse(appText)).status,
      pagesOpened: server.pageClientIds.length,
      registrations: server.registrations,
      failures: [],
    };
  } finally {
    if (gateway) await runCauseEffect(gateway.close());
    await runCauseEffect(oauth.close());
    database.close();
    await rm(root, { recursive: true, force: true });
    await server.close();
  }
}

interface HostMetadataCase {
  name: string;
  offer: string;
  attempt: { toolCount: number; error: string | null };
  pages: string[];
  issuerRequests: string[];
  otherRequests: string[];
  renewed: boolean | null;
  failures: string[];
}

interface RecordingServer {
  origin: string;
  requests: string[];
  revoked: Promise<void>;
  close: () => Promise<void>;
}

const RENEWED_TOKEN = "e2e-renewed-token";
const ISSUER_PATHS = { page: "/oauth/authorize", token: "/api/token", revoke: "/api/revoke" };

async function recordingServer(registers: boolean): Promise<RecordingServer> {
  const requests: string[] = [];
  const revoked = Promise.withResolvers<void>();
  const server = createServer((request, response) => {
    void (async () => {
      const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      const text = await body(request);
      const isToken = path === ISSUER_PATHS.token || path === "/token";
      if (request.method !== "POST") return json(response, 404, { error: "not found" });
      if (path === "/register") {
        requests.push("register");
        if (!registers) return json(response, 404, { error: "not found" });
        const asked = z.object({ redirect_uris: z.array(z.string()) }).parse(JSON.parse(text));
        return json(response, 201, {
          client_id: REGISTERED_CLIENT,
          token_endpoint_auth_method: "none",
          redirect_uris: asked.redirect_uris,
        });
      }
      const form = new URLSearchParams(text);
      requests.push(
        [path, form.get("grant_type") ?? form.get("token_type_hint"), form.get("client_secret")]
          .filter((part) => part !== null)
          .join(" "),
      );
      if (path === ISSUER_PATHS.revoke) {
        json(response, 200, {});
        if (form.get("token_type_hint") === "access_token") revoked.resolve();
        return;
      }
      if (!isToken) return json(response, 404, { error: "not found" });
      return json(response, 200, {
        access_token: form.get("grant_type") === "refresh_token" ? RENEWED_TOKEN : ACCESS_TOKEN,
        refresh_token: "e2e-refresh-token",
        token_type: "Bearer",
        expires_in: 3600,
      });
    })().catch((error: unknown) => {
      response.writeHead(500).end(String(error));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object", "the server listens on a TCP port");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    requests,
    revoked: revoked.promise,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

interface HostMetadataChange {
  issuer?: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  revocation_endpoint?: string;
  registration_endpoint?: string;
}

interface HostMetadataSetup {
  signInApp?: boolean;
  registers?: boolean;
  hostStatus?: number;
  metadata?: (issuer: string, other: string) => HostMetadataChange;
}

async function runHostMetadata(name: string, setup: HostMetadataSetup): Promise<HostMetadataCase> {
  const issuer = await recordingServer(setup.registers ?? false);
  const other = await recordingServer(false);
  const server = await fakeServer(false, false, false, false, {
    issuer: issuer.origin,
    hostStatus: setup.hostStatus ?? 200,
    hostMetadata: {
      issuer: issuer.origin,
      authorization_endpoint: `${issuer.origin}${ISSUER_PATHS.page}`,
      token_endpoint: `${issuer.origin}${ISSUER_PATHS.token}`,
      revocation_endpoint: `${issuer.origin}${ISSUER_PATHS.revoke}`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["client_secret_post"],
      code_challenge_methods_supported: ["S256"],
      ...setup.metadata?.(issuer.origin, other.origin),
    },
  });
  const records = new Map<string, McpOAuthRecord>();
  const pages: string[] = [];
  const oauth: McpOAuth = new McpOAuth({
    storage: mapStorage(records),
    openExternal: async (page) => {
      const url = new URL(page);
      pages.push(`${url.origin === issuer.origin ? "issuer" : url.origin}${url.pathname}`);
      const state = url.searchParams.get("state");
      assert.ok(state, "the page has a state");
      setTimeout(() => {
        if (setup.signInApp && url.pathname !== ISSUER_PATHS.page) oauth.cancelSignIn(server.url);
        else oauth.receiveAuthorizationCode(state, ACCEPTED_GRANT);
      }, 50);
    },
    redirectUrl: REDIRECT_URL,
    signInTimeoutMs: 10_000,
  });
  try {
    if (setup.signInApp)
      await runCauseEffect(
        oauth.saveSignInApp(server.url, { clientId: "e2e-app", clientSecret: "e2e-app-secret", scope: "" }),
      );
    const offer = await runCauseEffect(oauth.signInOffer(server.url));
    const attempt = await probe(oauth, server.url);
    let renewed: boolean | null = null;
    if (attempt.error === null) {
      renewed = (await runCauseEffect(oauth.refreshAccessToken(server.url, ACCESS_TOKEN))) === RENEWED_TOKEN;
      await runCauseEffect(oauth.signOut(server.url));
      if (setup.signInApp) await Promise.race([issuer.revoked, other.revoked]);
    }
    await runCauseEffect(oauth.close());
    return {
      name,
      offer,
      attempt,
      pages,
      issuerRequests: [...issuer.requests],
      otherRequests: [...other.requests],
      renewed,
      failures: [],
    };
  } finally {
    await runCauseEffect(oauth.close());
    await server.close();
    await issuer.close();
    await other.close();
  }
}

async function checkHostMetadata(): Promise<HostMetadataCase[]> {
  const appNeeded = await runHostMetadata("host-metadata-no-sign-in-app", {});
  check(
    appNeeded,
    appNeeded.attempt.error === sourceText("error.backend.mcpSignInAppNeeded"),
    `the sign-in said: ${appNeeded.attempt.error}`,
  );
  check(appNeeded, appNeeded.offer === "refused", `the offer was ${appNeeded.offer}`);
  check(appNeeded, appNeeded.issuerRequests.length === 0, `the issuer got ${appNeeded.issuerRequests.join()}`);

  const app = await runHostMetadata("host-metadata-saved-sign-in-app", { signInApp: true });
  check(app, app.attempt.error === null && app.attempt.toolCount === 1, `the sign-in said: ${app.attempt.error}`);
  check(app, app.pages.join() === `issuer${ISSUER_PATHS.page}`, `the pages were ${app.pages.join()}`);
  const expected = [
    `${ISSUER_PATHS.token} authorization_code e2e-app-secret`,
    `${ISSUER_PATHS.token} refresh_token e2e-app-secret`,
    `${ISSUER_PATHS.revoke} refresh_token e2e-app-secret`,
    `${ISSUER_PATHS.revoke} access_token e2e-app-secret`,
  ];
  check(app, app.issuerRequests.join() === expected.join(), `the issuer got ${app.issuerRequests.join()}`);
  check(app, app.renewed === true, "the token was not renewed");

  const ignored: HostMetadataCase[] = [];
  for (const [name, metadata] of [
    ["host-metadata-other-issuer", (_issuer: string, other: string) => ({ issuer: other })],
    [
      "host-metadata-other-token-address",
      (_issuer: string, other: string) => ({ token_endpoint: `${other}${ISSUER_PATHS.token}` }),
    ],
    [
      "host-metadata-other-sign-in-page",
      (_issuer: string, other: string) => ({ authorization_endpoint: `${other}${ISSUER_PATHS.page}` }),
    ],
    [
      "host-metadata-other-revocation-address",
      (_issuer: string, other: string) => ({ revocation_endpoint: `${other}${ISSUER_PATHS.revoke}` }),
    ],
    [
      "host-metadata-other-registration-address",
      (_issuer: string, other: string) => ({ registration_endpoint: `${other}/register` }),
    ],
  ] as const) {
    const entry = await runHostMetadata(name, { signInApp: true, metadata });
    check(entry, entry.pages.join() === "issuer/authorize", `the pages were ${entry.pages.join()}`);
    check(entry, entry.otherRequests.length === 0, `another server got ${entry.otherRequests.join()}`);
    ignored.push(entry);
  }

  const registered: HostMetadataCase[] = [];
  for (const [name, hostStatus] of [
    ["host-metadata-missing-default-registration", 404],
    ["host-metadata-unavailable-default-registration", 503],
  ] as const) {
    const entry = await runHostMetadata(name, { registers: true, hostStatus });
    check(entry, entry.attempt.error === null, `the sign-in said: ${entry.attempt.error}`);
    check(entry, entry.issuerRequests[0] === "register", `the issuer first got ${entry.issuerRequests[0]}`);
    check(entry, entry.pages.join() === "issuer/authorize", `the pages were ${entry.pages.join()}`);
    check(entry, entry.renewed === true, "the token was not renewed");
    registered.push(entry);
  }
  return [appNeeded, app, ...ignored, ...registered];
}

interface UnusableAnswerCase {
  name: string;
  error: string | null;
  pagesOpened: number;
  requests: string[];
  failures: string[];
}

async function runUnusableAnswer(
  name: string,
  initialize: { status: number; answer: unknown },
  expected: string,
  headers: McpServerConfig["headers"] = [],
): Promise<UnusableAnswerCase> {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "/";
    requests.push(`${request.method} ${path}`);
    if (path === "/.well-known/oauth-authorization-server")
      return json(response, 200, {
        authorization_endpoint: "/auth/authorize",
        token_endpoint: "/auth/token",
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        client_id_metadata_document_supported: true,
      });
    if (path === "/mcp" && request.method === "POST") return json(response, initialize.status, initialize.answer);
    return json(response, 404, { message: "No URL available" });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object", "the server listens on a TCP port");
  let pagesOpened = 0;
  const oauth = new McpOAuth({
    storage: mapStorage(new Map()),
    openExternal: async () => void pagesOpened++,
    redirectUrl: REDIRECT_URL,
    signInTimeoutMs: 2_000,
  });
  try {
    const { error } = await probe(oauth, `http://127.0.0.1:${address.port}/mcp`, headers);
    const entry: UnusableAnswerCase = { name, error, pagesOpened, requests, failures: [] };
    check(entry, error === expected, `the sign-in said: ${error}`);
    check(entry, pagesOpened === 0, `the sign-in opened ${pagesOpened} pages`);
    return entry;
  } finally {
    await runCauseEffect(oauth.close());
    await new Promise<void>((done) => server.close(() => done()));
  }
}

async function checkUnusableAnswers(): Promise<UnusableAnswerCase[]> {
  const unauthorized = { status: 401, answer: { error: "unauthorized" } };
  return [
    await runUnusableAnswer(
      "metadata-no-issuer-relative-addresses",
      unauthorized,
      sourceText("error.backend.mcpSignInMetadataInvalid"),
    ),
    await runUnusableAnswer(
      "metadata-no-issuer-refused-key",
      unauthorized,
      sourceText("error.backend.mcpServerKeyNotAccepted"),
      [{ key: "Authorization", value: "Bearer e2e-refused-key" }],
    ),
    await runUnusableAnswer(
      "initialize-unreadable",
      { status: 200, answer: { jsonrpc: "2.0", id: 0, result: { unexpected: true } } },
      sourceText("error.backend.mcpServerIncompatible"),
    ),
  ];
}

function checkTestConnection(entry: TestConnectionCase, expected: { here: string; host: string; status: string }) {
  const [here, host] = entry.tests;
  check(entry, here?.error === expected.here, `Test connection said: ${here?.error}`);
  check(entry, host?.error === expected.host, `Test connection on the host said: ${host?.error}`);
  check(entry, entry.agentTest.status === expected.status, `test_mcp_server said ${entry.agentTest.status}`);
  check(entry, entry.search.statuses.join() === expected.status, `the tool search said ${entry.search.statuses}`);
  const cards = expected.status === "needs_sign_in" ? 1 : 0;
  check(entry, entry.agentTest.signInCards === cards, `test_mcp_server posted ${entry.agentTest.signInCards} cards`);
  check(entry, entry.search.signInCards === cards, `the tool search posted ${entry.search.signInCards} cards`);
  check(entry, entry.pagesOpened === 0, "a test opened a sign-in page");
  check(entry, entry.registrations === 0, `a test registered ${entry.registrations} times`);
}

function check(entry: { failures: string[] }, condition: boolean, text: string): void {
  if (!condition) entry.failures.push(text);
}

interface UnsignedCase {
  name: string;
  steps: { step: string; unsignedRequests: number; direct: boolean }[];
  failures: string[];
}

const PLAIN_CIPHER = {
  encrypt: (value: string) => Buffer.from(value, "utf8"),
  decrypt: (value: Buffer) => value.toString("utf8"),
};

const rpcReply = z.object({
  result: z.unknown().optional(),
  error: z.object({ message: z.string() }).optional(),
});

async function runUnsigned(): Promise<UnsignedCase> {
  const entry: UnsignedCase = { name: "agents-wait-for-the-sign-in", steps: [], failures: [] };
  const server = await fakeServer(false);
  const root = await mkdtemp(join(tmpdir(), "openbot-mcp-unsigned-"));
  const database = new OpenBotDatabase(root);
  const notices: string[] = [];
  let notice = Promise.withResolvers<void>();
  const open = async (store: McpServerStore) => {
    const storage = new McpOAuthStore(join(root, "mcp-oauth.json"), PLAIN_CIPHER);
    assert.equal(await runCauseEffect(storage.load()), null);
    const oauth = oauthOn(storage, server);
    const gateway = new McpGateway({
      servers: store,
      credentials: { ...NO_PROVIDER_CREDENTIALS, mcpOAuth: oauth },
      computerUseMcpServer: () => null,
      logger: createOpenBotLogger("agent-service", () => undefined),
      hooks: {
        emitError: (_code, error) => {
          notices.push(String(error));
          notice.resolve();
        },
        refreshAllAgentRuntimes: () => Effect.void,
      },
    });
    const close = async () => {
      await runCauseEffect(gateway.close());
      await runCauseEffect(oauth.close());
    };
    return { gateway, oauth, close };
  };
  let host: Awaited<ReturnType<typeof open>> | null = null;
  try {
    await runCauseEffect(database.initialize());
    const store = new McpServerStore(database);
    const saved = () => {
      const row = store.list()[0];
      assert.ok(row, "the server is saved");
      return row;
    };
    host = await open(store);
    const agentConnects = async (gateway: McpGateway, step: string) => {
      const before = server.unsignedRequests;
      const endpoint = await runCauseEffect(gateway.endpoint(saved(), "agent-a"));
      assert.ok("url" in endpoint, "the agent gets an address");
      const response = await fetch(endpoint.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(endpoint.authorization ? { authorization: `Bearer ${endpoint.authorization}` } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agent", version: "1" } },
        }),
      });
      const text = await response.text();
      const reply = response.ok ? rpcReply.parse(JSON.parse(text)) : null;
      const direct = endpoint.url === server.url;
      entry.steps.push({ step, unsignedRequests: server.unsignedRequests - before, direct });
      return { direct, sent: server.unsignedRequests - before, status: response.status, reply };
    };
    const testConnection = (gateway: McpGateway) =>
      runCauseEffect(gateway.test({ config: saved() }, { storedCredentials: true, signInPlace: "here" }));
    const waits = async (gateway: McpGateway, step: string) => {
      const agent = await agentConnects(gateway, step);
      check(entry, !agent.direct && agent.sent === 0, `${step}: the server got ${agent.sent} unsigned requests`);
      const message = agent.reply?.error?.message ?? "";
      check(entry, message === sourceText("error.backend.mcpSignInRequired"), `${step}: the agent read "${message}"`);
      check(entry, isMcpSignInDiagnostic(`could not start: ${message}`), `${step}: the refusal is not a sign-in`);
      check(entry, gateway.awaitsSignIn(saved()), `${step}: the server does not wait for a sign-in`);
      check(entry, gateway.proxiedServerIds([saved()]).length === 0, `${step}: open chats would start again`);
    };
    const connects = async (gateway: McpGateway, step: string) => {
      const agent = await agentConnects(gateway, step);
      check(entry, agent.direct, `${step}: the agent did not get the address of the server`);
    };

    server.refusal = 403;
    await runCauseEffect(host.gateway.inspect({ ...httpConfig(server.url), id: "" }));
    store.save({ ...httpConfig(server.url), id: "" });
    await testConnection(host.gateway);
    await connects(host.gateway, "after a 403");

    notice = Promise.withResolvers<void>();
    host.gateway.reportSignInFailure("opencode", saved().name, "sign-in notice");
    await notice.promise;
    notices.length = 0;
    check(entry, !host.gateway.awaitsSignIn(saved()), "a 403 made the agents wait");
    server.refusal = 401;
    notice = Promise.withResolvers<void>();
    const start = server.unsignedRequests;
    const first = await agentConnects(host.gateway, "first chat");
    check(entry, first.direct && first.status === 401, "the first chat did not reach the server");
    host.gateway.reportSignInFailure("pi", saved().name, "sign-in notice");
    await notice.promise;
    const learned = server.unsignedRequests - start;
    check(entry, learned === 2, `the server got ${learned} unsigned requests before OpenBot learned to wait`);
    await waits(host.gateway, "second chat");

    const before = server.unsignedRequests;
    notice = Promise.withResolvers<void>();
    host.gateway.reportSignInFailure("codex", saved().name, "sign-in notice");
    await notice.promise;
    const search = await runCauseEffect(host.gateway.inspect(saved()));
    const connector = { ...saved(), id: GITHUB_CONNECTOR_MCP_SERVER_ID };
    check(entry, !host.gateway.awaitsSignIn(connector), "the GitHub connector at the same address waits for a sign-in");
    const call = await runCauseEffect(host.gateway.callTool(saved(), "text_to_speech", {}, "agent-a", "chat-a"));
    check(
      entry,
      "error" in call && call.error === sourceText("error.backend.mcpSignInRequired"),
      "a tool call did not ask for the sign-in",
    );
    check(entry, search.needs === "sign_in", `the tool search said ${search.needs}`);
    check(entry, notices.join() === "sign-in notice,sign-in notice", `the notices are ${notices.join()}`);
    check(entry, server.unsignedRequests === before, "a notice, a tool search or a tool call sent an unsigned request");

    await host.close();
    host = await open(store);
    await waits(host.gateway, "after a restart");

    const cookie = [{ key: "Cookie", value: "session=e2e" }];
    await runCauseEffect(host.gateway.save({ config: { ...saved(), headers: cookie } }));
    await connects(host.gateway, "after a header change");
    await runCauseEffect(host.gateway.save({ config: { ...saved(), headers: [] } }));
    const refused = await testConnection(host.gateway);
    check(entry, refused.error === sourceText("error.backend.mcpSignInRequired"), `the test said ${refused.error}`);
    await waits(host.gateway, "after a refused test");

    server.refusal = null;
    const open401 = await testConnection(host.gateway);
    check(entry, open401.error === null && open401.toolCount === 1, `the test of an open server said ${open401.error}`);
    await connects(host.gateway, "after the server stops asking");

    server.refusal = 401;
    await testConnection(host.gateway);
    await waits(host.gateway, "before the sign-in");
    notice = Promise.withResolvers<void>();
    host.gateway.reportSignInFailure("pi", saved().name, "sign-in notice");
    await notice.promise;
    const signedIn = await runCauseEffect(host.gateway.signIn({ config: saved() }));
    check(entry, signedIn.error === null && signedIn.toolCount === 1, `the sign-in said ${signedIn.error}`);
    const agent = await agentConnects(host.gateway, "after the sign-in");
    check(entry, !agent.direct && agent.sent === 0, "the agent sent an unsigned request after the sign-in");
    check(entry, agent.reply?.result !== undefined, "the agent did not reach the server after the sign-in");
    check(entry, host.gateway.proxiedServerIds([saved()]).length === 1, "open chats would not get the tools");
    notice = Promise.withResolvers<void>();
    host.gateway.reportSignInFailure("pi", saved().name, "sign-in notice");
    await notice.promise;

    await runCauseEffect(host.gateway.signOut({ mcpServerId: saved().id }));
    const signedOut = server.unsignedRequests;
    const silent = await agentConnects(host.gateway, "after the sign-out, with no report from the provider");
    check(entry, silent.direct, "the first chat after the sign-out did not reach the server");
    const deadline = Date.now() + 5_000;
    while (!host.gateway.awaitsSignIn(saved()) && Date.now() < deadline) await setImmediate();
    await waits(host.gateway, "second chat after the sign-out");
    const afterSignOut = server.unsignedRequests - signedOut;
    check(entry, afterSignOut <= 2, `the server got ${afterSignOut} unsigned requests after the sign-out`);

    await runCauseEffect(host.gateway.remove({ mcpServerId: saved().id }));
    store.save({ ...httpConfig(server.url), id: "" });
    server.offersSignIn = false;
    for (const [step, expected] of [
      ["first chat with a server that wants a key", [2, 3]],
      ["second chat with a server that wants a key", [1]],
    ] satisfies [string, number[]][]) {
      const start = server.unsignedRequests;
      const agent = await agentConnects(host.gateway, step);
      check(entry, agent.direct, `${step}: the agent did not get the address of the server`);
      if (expected.length > 1) {
        notice = Promise.withResolvers<void>();
        host.gateway.reportSignInFailure("pi", saved().name, "sign-in notice");
        await notice.promise;
        host.gateway.recordFailedStart(saved());
      }
      const sent = server.unsignedRequests - start;
      check(entry, expected.includes(sent), `${step}: the server got ${sent} unsigned requests`);
    }
    server.offersSignIn = true;

    const { oauth } = host;
    const attempt = oauth.signIn(server.url);
    await runCauseEffect(oauth.recordSignInAsked(server.url, true));
    check(entry, !oauth.asksForSignIn(server.url), "a check wrote the record while a sign-in ran");
    attempt?.abandon();

    const lan = { ...saved(), url: "http://192.0.2.1:8123/api/mcp" };
    const endpoint = await runCauseEffect(host.gateway.endpoint(lan, "agent-a"));
    check(entry, "url" in endpoint && endpoint.url === lan.url, "an http address of the network is not direct");
    return entry;
  } finally {
    if (host) await host.close();
    database.close();
    await rm(root, { recursive: true, force: true });
    await server.close();
  }
}

async function main(): Promise<void> {
  await mkdir(out, { recursive: true });
  try {
    const document = await runCase("client-metadata-document", false);
    check(document, document.attempts[0]?.error === null, `the sign-in failed: ${document.attempts[0]?.error}`);
    check(document, document.attempts[0]?.toolCount === 1, "the tools were not listed after the sign-in");
    check(document, document.registrations === 0, `the sign-in registered ${document.registrations} times`);
    check(
      document,
      document.pageClientIds.join() === CLIENT_METADATA_URL,
      `the pages named ${document.pageClientIds.join()}`,
    );
    check(
      document,
      document.tokenClientIds.join() === CLIENT_METADATA_URL,
      `the token requests named ${document.tokenClientIds.join()}`,
    );
    check(document, document.tokenRequestsWithSecret.join() === "false", "a token request carried a client secret");
    check(
      document,
      document.storedClient?.clientId === CLIENT_METADATA_URL &&
        document.storedClient.redirectUris.join() === REDIRECT_URL,
      `the stored client is ${JSON.stringify(document.storedClient)}`,
    );
    check(document, document.afterRestart?.error === null, `after a restart: ${document.afterRestart?.error}`);
    check(document, document.afterRestart?.toolCount === 1, "after a restart the tools were not listed");
    check(document, document.pageClientIds.length === 1, "a restart opened the sign-in page again");
    check(document, document.signedIn, "no token is stored after the sign-in");
    report.cases.push(document);

    report.cases.push(await runUnsigned());

    report.cases.push(...(await checkHostMetadata()));

    report.cases.push(...(await checkUnusableAnswers()));

    const port = await runPortChange();
    for (const [index, attempt] of port.attempts.entries())
      check(port, attempt.error === null, `attempt ${index + 1} failed: ${attempt.error}`);
    check(
      port,
      port.pageClientIds.join() === `${CLIENT_METADATA_URL},${CLIENT_METADATA_URL}`,
      `the pages named ${port.pageClientIds.join()}`,
    );
    check(
      port,
      port.pageRedirectUris.join() === `${REDIRECT_URL},${OTHER_REDIRECT_URL}`,
      `the pages sent ${port.pageRedirectUris.join()}`,
    );
    check(port, port.registrations === 0, `the sign-ins registered ${port.registrations} times`);
    check(
      port,
      port.storedRedirectUris?.join() === OTHER_REDIRECT_URL,
      `the stored client names ${port.storedRedirectUris?.join()}`,
    );
    report.cases.push(port);

    const both = await runCase("registration-preferred", true);
    check(both, both.attempts[0]?.error === null, `the sign-in failed: ${both.attempts[0]?.error}`);
    check(both, both.registrations === 1, `the sign-in registered ${both.registrations} times`);
    check(both, both.pageClientIds.join() === REGISTERED_CLIENT, `the pages named ${both.pageClientIds.join()}`);
    check(both, both.afterRestart?.error === null, `after a restart: ${both.afterRestart?.error}`);
    check(both, both.signedIn, "no token is stored after the sign-in");
    report.cases.push(both);

    const grant = await runCase("refresh-grant-refused", true, "refresh-grant");
    check(grant, grant.attempts[0]?.error === null, `the sign-in failed: ${grant.attempts[0]?.error}`);
    check(grant, grant.attempts[0]?.toolCount === 1, "the tools were not listed after the sign-in");
    check(grant, grant.registrations === 2, `the sign-in registered ${grant.registrations} times`);
    check(grant, grant.pageClientIds.join() === REGISTERED_CLIENT, `the pages named ${grant.pageClientIds.join()}`);
    check(
      grant,
      grant.tokenClientIds.join() === REGISTERED_CLIENT,
      `the token requests named ${grant.tokenClientIds.join()}`,
    );
    check(grant, grant.afterRestart?.error === null, `after a restart: ${grant.afterRestart?.error}`);
    check(grant, grant.signedIn, "no token is stored after the sign-in");
    report.cases.push(grant);

    const refused = await runCase("registration-refused", true, "access");
    check(refused, refused.attempts[0]?.error === null, `the sign-in failed: ${refused.attempts[0]?.error}`);
    check(refused, refused.attempts[0]?.toolCount === 1, "the tools were not listed after the sign-in");
    check(refused, refused.registrations === 2, `the sign-in registered ${refused.registrations} times`);
    check(
      refused,
      refused.pageClientIds.join() === CLIENT_METADATA_URL,
      `the pages named ${refused.pageClientIds.join()}`,
    );
    check(
      refused,
      refused.tokenClientIds.join() === CLIENT_METADATA_URL,
      `the token requests named ${refused.tokenClientIds.join()}`,
    );
    check(refused, refused.tokenRequestsWithSecret.join() === "false", "a token request carried a client secret");
    check(
      refused,
      refused.storedClient?.clientId === CLIENT_METADATA_URL &&
        refused.storedClient.redirectUris.join() === REDIRECT_URL,
      `the stored client is ${JSON.stringify(refused.storedClient)}`,
    );
    check(refused, refused.afterRestart?.error === null, `after a restart: ${refused.afterRestart?.error}`);
    check(refused, refused.pageClientIds.length === 1, "a restart opened the sign-in page again");
    check(refused, refused.signedIn, "no token is stored after the sign-in");
    report.cases.push(refused);

    const noDocument = await runCase("registration-refused-no-document", true, "access", false);
    check(
      noDocument,
      noDocument.attempts[0]?.error?.startsWith("The sign-in server does not accept OpenBot as an app yet.") ?? false,
      `the sign-in said: ${noDocument.attempts[0]?.error}`,
    );
    check(noDocument, noDocument.pageClientIds.length === 0, `the pages named ${noDocument.pageClientIds.join()}`);
    check(
      noDocument,
      noDocument.storedClient === null,
      `the stored client is ${JSON.stringify(noDocument.storedClient)}`,
    );
    check(noDocument, !noDocument.signedIn, "a token is stored after a refused registration");
    report.cases.push(noDocument);

    for (const document of [true, false]) {
      const redirect = await runCase(
        document ? "redirect-refused" : "redirect-refused-no-document",
        true,
        "redirect",
        document,
      );
      check(
        redirect,
        redirect.attempts[0]?.error?.startsWith("The sign-in server does not accept OpenBot as an app yet.") ?? false,
        `the sign-in said: ${redirect.attempts[0]?.error}`,
      );
      check(redirect, redirect.pageClientIds.length === 0, `the pages named ${redirect.pageClientIds.join()}`);
      check(redirect, redirect.storedClient === null, `the stored client is ${JSON.stringify(redirect.storedClient)}`);
      check(redirect, !redirect.signedIn, "a token is stored after a refused registration");
      report.cases.push(redirect);
    }

    const stored = await runCase("redirect-refused-stored-document", true, "redirect", true, true);
    check(
      stored,
      stored.attempts[0]?.error?.startsWith("The sign-in server does not accept OpenBot as an app yet.") ?? false,
      `the sign-in said: ${stored.attempts[0]?.error}`,
    );
    check(stored, stored.pageClientIds.length === 0, `the pages named ${stored.pageClientIds.join()}`);
    check(stored, stored.registrations > 0, "the sign-in did not register again");
    check(stored, !stored.signedIn, "a token is stored after a refused registration");
    report.cases.push(stored);

    const noRegistration = await runCase("no-registration-no-document", false, false, false);
    check(
      noRegistration,
      noRegistration.attempts[0]?.error === sourceText("error.backend.mcpSignInAppNeeded"),
      `the sign-in said: ${noRegistration.attempts[0]?.error}`,
    );
    check(
      noRegistration,
      noRegistration.registrations === 0,
      `the sign-in registered ${noRegistration.registrations} times`,
    );
    check(noRegistration, !noRegistration.signedIn, "a token is stored with no client");
    report.cases.push(noRegistration);

    const appNeeded = await runTestConnection("test-connection-no-registration", false, false);
    checkTestConnection(appNeeded, {
      here: sourceText("error.backend.mcpSignInAppNeeded"),
      host: sourceText("error.backend.mcpSignInAppNeeded"),
      status: "error",
    });
    check(
      appNeeded,
      appNeeded.agentTest.error === sourceText("error.backend.mcpSignInAppNeeded"),
      `test_mcp_server gave the error ${String(appNeeded.agentTest.error)}`,
    );
    report.cases.push(appNeeded);

    for (const [name, registration, signInApp] of [
      ["test-connection-registration", true, false],
      ["test-connection-saved-sign-in-app", false, true],
    ] as const) {
      const signIn = await runTestConnection(name, registration, signInApp);
      checkTestConnection(signIn, {
        here: sourceText("error.backend.mcpSignInRequired"),
        host: sourceText("error.backend.mcpSignInOnHost"),
        status: "needs_sign_in",
      });
      report.cases.push(signIn);
    }

    const publicApp = await runTestConnection("test-connection-public-tools-saved-sign-in-app", false, true, {
      publicTools: true,
    });
    checkTestConnection(publicApp, {
      here: sourceText("error.backend.mcpSignInRequired"),
      host: sourceText("error.backend.mcpSignInOnHost"),
      status: "needs_sign_in",
    });
    check(
      publicApp,
      publicApp.agentTest.toolCount === 1,
      `test_mcp_server listed ${publicApp.agentTest.toolCount} tools`,
    );
    report.cases.push(publicApp);

    const failed = await runTestConnection("test-connection-public-tools-failed-sign-in", true, false, {
      publicTools: true,
      failedSignIn: true,
    });
    check(failed, failed.signInError !== null, "the sign-in with a refused grant did not fail");
    check(failed, failed.agentTest.status === "needs_sign_in", `test_mcp_server said ${failed.agentTest.status}`);
    check(
      failed,
      typeof failed.agentTest.lastSignInError === "string",
      `test_mcp_server gave the last sign-in error ${String(failed.agentTest.lastSignInError)}`,
    );
    check(failed, failed.agentTest.toolCount === 1, `test_mcp_server listed ${failed.agentTest.toolCount} tools`);
    check(failed, failed.agentTest.signInCards === 1, `test_mcp_server posted ${failed.agentTest.signInCards} cards`);
    check(failed, failed.search.statuses.join() === "needs_sign_in", `the tool search said ${failed.search.statuses}`);
    check(failed, failed.search.signInCards === 1, `the tool search posted ${failed.search.signInCards} cards`);
    check(failed, failed.appStatus === "needs_sign_in", `the Marketplace app status said ${failed.appStatus}`);
    report.cases.push(failed);

    const failedInTask = await runTestConnection("test-connection-public-tools-failed-sign-in-in-task", true, false, {
      publicTools: true,
      failedSignIn: true,
      inAgentTask: true,
    });
    check(
      failedInTask,
      failedInTask.agentTest.status === "ask_requester",
      `test_mcp_server said ${failedInTask.agentTest.status}`,
    );
    check(
      failedInTask,
      failedInTask.agentTest.signInCards === 1,
      `test_mcp_server posted ${failedInTask.agentTest.signInCards} cards`,
    );
    report.cases.push(failedInTask);

    for (const [name, registration, setup] of [
      ["test-connection-public-tools-signed-in-after-failed-sign-in", true, { signedInBeforeFailureClears: true }],
      ["test-connection-public-tools-key-after-failed-sign-in", true, { key: ACCESS_TOKEN }],
      ["test-connection-public-tools-registration-refused", false, {}],
      ["test-connection-public-tools-no-oauth-offline-once", true, { noSignInAndOfflineOnce: true }],
    ] as const) {
      const working = await runTestConnection(name, registration, false, {
        publicTools: true,
        failedSignIn: true,
        ...setup,
      });
      check(working, working.signInError !== null, "the first sign-in did not fail");
      check(working, working.agentTest.status === "ready", `test_mcp_server said ${working.agentTest.status}`);
      check(
        working,
        working.agentTest.signInCards === 0,
        `test_mcp_server posted ${working.agentTest.signInCards} cards`,
      );
      check(working, working.search.statuses.length === 0, `the tool search said ${working.search.statuses}`);
      check(working, working.appStatus === "ready", `the Marketplace app status said ${working.appStatus}`);
      report.cases.push(working);
    }

    const fresh = await runTestConnection("test-connection-public-tools-no-sign-in", true, false, {
      publicTools: true,
    });
    check(fresh, fresh.agentTest.status === "ready", `test_mcp_server said ${fresh.agentTest.status}`);
    check(fresh, fresh.agentTest.lastSignInError === undefined, "test_mcp_server gave a last sign-in error");
    check(fresh, fresh.agentTest.signInCards === 1, `test_mcp_server posted ${fresh.agentTest.signInCards} cards`);
    check(fresh, fresh.search.statuses.length === 0, `the tool search said ${fresh.search.statuses}`);
    check(fresh, fresh.appStatus === "ready", `the Marketplace app status said ${fresh.appStatus}`);
    report.cases.push(fresh);
  } catch (error) {
    report.failures.push(error instanceof Error ? error.message : String(error));
  }
  report.passed = report.failures.length === 0 && report.cases.every((entry) => entry.failures.length === 0);
  await writeFile(resolve(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
}

await main();
