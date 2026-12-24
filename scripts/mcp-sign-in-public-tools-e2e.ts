import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import type { McpServerConfig } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { McpOAuth, type McpOAuthRecord } from "../src/backend/mcp-oauth-provider";
import { testMcpServer } from "../src/backend/mcp-probe";

const out = resolve(import.meta.dirname, "../.openbot-build/mcp-sign-in-public-tools-e2e");
const ACCESS_TOKEN = "e2e-access-token";
const CLIENT_ID = "e2e-client";

interface FakeServer {
  url: string;
  toolLists: boolean[];
  tokenRequests: number;
  close: () => Promise<void>;
}

interface Case {
  name: string;
  result: { toolCount: number; error: string | null };
  pagesOpened: number;
  toolLists: boolean[];
  tokenRequests: number;
  signedIn: boolean;
  failures: string[];
}

const report: { passed: boolean; cases: Case[]; failures: string[] } = { passed: false, cases: [], failures: [] };

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function rpcMessage(value: unknown): { id?: number | string; method: string } {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value), "the request is a JSON object");
  const id = "id" in value ? value.id : undefined;
  const method = "method" in value ? value.method : undefined;
  assert.ok(typeof method === "string", "the request has a method");
  assert.ok(id === undefined || typeof id === "number" || typeof id === "string", "the request id is valid");
  return id === undefined ? { method } : { id, method };
}

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

type Metadata = "published" | "absent" | "refused" | "unreadable" | "busy" | "unanswered";

type Redirect = "same-address-with-cookie" | "same-address" | "other-address-with-cookie";

const resourcePath = "/.well-known/oauth-protected-resource";

function serveResource(
  metadata: Metadata,
  path: string,
  base: string,
  request: IncomingMessage,
  response: ServerResponse,
): void {
  switch (metadata) {
    case "refused":
      json(response, 403, { error: "forbidden" });
      return;
    case "busy":
      json(response, 429, { error: "too many requests" });
      return;
    case "unanswered":
      if (path === resourcePath) {
        request.socket.destroy();
        return;
      }
      break;
    case "unreadable":
      if (path === `${resourcePath}/mcp`) {
        json(response, 500, { error: "server error" });
        return;
      }
      break;
    case "published":
      if (path === `${resourcePath}/mcp`) {
        const resource = new URL("/mcp", base);
        json(response, 200, {
          authorization_servers: [new URL("/", resource).href],
          resource: resource.href,
        });
        return;
      }
      break;
    case "absent":
      break;
  }
  json(response, 404, { error: "not found" });
}

const COOKIE = "browser-check=e2e-cookie-value";

function redirect(kind: Redirect, base: string, response: ServerResponse): void {
  response.writeHead(307, {
    location: kind === "other-address-with-cookie" ? `${base}/elsewhere` : `${base}/mcp`,
    ...(kind === "same-address" ? {} : { "set-cookie": `${COOKIE}; Path=/` }),
  });
  response.end();
}

async function fakeServer(metadata: Metadata, redirects?: Redirect): Promise<FakeServer> {
  const state: Omit<FakeServer, "url" | "close"> = { toolLists: [], tokenRequests: 0 };
  let base = "";
  const server: Server = createServer((request, response) => {
    void (async () => {
      const path = new URL(request.url ?? "/", base).pathname;
      if (request.method === "GET" && path.startsWith(resourcePath))
        return serveResource(metadata, path, base, request, response);
      if (request.method === "GET" && path === "/.well-known/oauth-authorization-server" && metadata === "published")
        return json(response, 200, {
          issuer: `${base}/`,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          grant_types_supported: ["authorization_code", "refresh_token"],
        });
      if (request.method === "POST" && path === "/token") {
        state.tokenRequests += 1;
        const form = new URLSearchParams(await body(request));
        if (form.get("code") !== "e2e-grant") return json(response, 400, { error: "invalid_grant" });
        return json(response, 200, { access_token: ACCESS_TOKEN, token_type: "Bearer", expires_in: 3600 });
      }
      if (path !== "/mcp") return json(response, 404, { error: "not found" });
      if (redirects) return redirect(redirects, base, response);
      if (request.method !== "POST") {
        response.writeHead(405).end();
        return;
      }
      const message = rpcMessage(JSON.parse(await body(request)));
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
            serverInfo: { name: "public-tools", version: "1" },
          },
        });
      if (message.method === "tools/list") {
        state.toolLists.push(request.headers.authorization === `Bearer ${ACCESS_TOKEN}`);
        const tool = (name: string) => ({ name, description: name, inputSchema: { type: "object", properties: {} } });
        return json(response, 200, {
          jsonrpc: "2.0",
          id: message.id,
          result: { tools: [tool("list_spaces"), tool("read_messages"), tool("send_message"), tool("search")] },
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
  return {
    url: `${base}/mcp`,
    get toolLists() {
      return state.toolLists;
    },
    get tokenRequests() {
      return state.tokenRequests;
    },
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

function httpConfig(url: string): McpServerConfig {
  return {
    id: "public-tools",
    name: "public_tools",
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

async function runCase(
  name: string,
  metadata: Metadata,
  action: "sign-in" | "test" = "sign-in",
  redirects?: Redirect,
): Promise<Case> {
  const signIn = action === "sign-in";
  const server = await fakeServer(metadata, redirects);
  const records = new Map<string, McpOAuthRecord>();
  records.set(server.url, { app: { clientId: CLIENT_ID, clientSecret: "e2e-secret" } });
  let pagesOpened = 0;
  const oauth: McpOAuth = new McpOAuth({
    storage: {
      read: (resource) => records.get(resource) ?? null,
      write: (resource, record) => Effect.sync(() => void records.set(resource, record)),
      clear: (resource) => Effect.sync(() => void records.delete(resource)),
    },
    openExternal: async (page) => {
      pagesOpened += 1;
      const url = new URL(page);
      assert.equal(url.origin + url.pathname, server.url.replace("/mcp", "/authorize"));
      assert.equal(url.searchParams.get("client_id"), CLIENT_ID);
      const state = url.searchParams.get("state");
      assert.ok(state, "the page has a state");
      setTimeout(() => oauth.receiveAuthorizationCode(state, "e2e-grant"), 50);
    },
    redirectUrl: "http://127.0.0.1:28417/mcp-auth",
    signInTimeoutMs: 10_000,
  });
  const failures: string[] = [];
  try {
    const authority = {
      accessToken: (url: string) => oauth.accessToken(url),
      signIn: signIn ? (url: string) => oauth.signIn(url) : () => null,
    };
    const result = await runCauseEffect(
      testMcpServer(httpConfig(server.url), 10_000, undefined, authority, signIn ? "here" : null),
    );
    return {
      name,
      result,
      pagesOpened,
      toolLists: [...server.toolLists],
      tokenRequests: server.tokenRequests,
      signedIn: oauth.signedIn(server.url),
      failures,
    };
  } finally {
    await runCauseEffect(oauth.close());
    await server.close();
  }
}

function check(entry: Case, condition: boolean, text: string): void {
  if (!condition) entry.failures.push(text);
}

const metadataReadError =
  "OpenBot could not read the sign-in information of this server. Check the server address and try again.";

async function checkDiscovery(): Promise<void> {
  const scenarios = [
    ["absent", "sign-in-no-oauth-metadata", null, 4],
    ["refused", "sign-in-metadata-refused", null, 4],
    ["unreadable", "sign-in-metadata-unreadable", metadataReadError, 0],
    ["busy", "sign-in-metadata-busy", metadataReadError, 0],
    ["unanswered", "sign-in-metadata-unanswered", metadataReadError, 0],
  ] as const;
  for (const [mode, name, expectedError, expectedCount] of scenarios) {
    const entry = await runCase(name, mode);
    const { error, toolCount } = entry.result;
    check(entry, error === expectedError, `${mode} metadata returned an unexpected error: ${error}`);
    check(
      entry,
      toolCount === expectedCount,
      `${mode} metadata returned ${toolCount} tools, expected ${expectedCount}`,
    );
    check(entry, entry.pagesOpened === 0, `${mode} metadata opened a sign-in page`);
    check(entry, entry.tokenRequests === 0, `${mode} metadata caused a token request`);
    check(entry, !entry.signedIn, `${mode} metadata left a saved sign-in`);
    report.cases.push(entry);
  }
}

async function checkRedirects(): Promise<void> {
  const cookieCheck = sourceText("error.backend.mcpServerCookieCheck");
  const scenarios = [
    ["same-address-with-cookie", cookieCheck],
    ["same-address", "The server answered 307."],
    ["other-address-with-cookie", sourceText("error.backend.mcpServerHttpUrl", { status: 404 })],
  ] as const;
  for (const [redirects, expectedError] of scenarios) {
    const entry = await runCase(`test-redirect-${redirects}`, "absent", "test", redirects);
    const { error, toolCount } = entry.result;
    check(entry, error === expectedError, `the redirect returned an unexpected error: ${error}`);
    check(entry, toolCount === 0, `the redirect returned ${toolCount} tools`);
    report.cases.push(entry);
  }
}

async function main(): Promise<void> {
  await mkdir(out, { recursive: true });
  try {
    const signIn = await runCase("sign-in-public-tools", "published");
    check(signIn, signIn.result.error === null, `the sign-in failed: ${signIn.result.error}`);
    check(signIn, signIn.result.toolCount === 4, "the sign-in did not count 4 tools");
    check(signIn, signIn.pagesOpened === 1, "the sign-in did not open one authorization page");
    check(signIn, signIn.tokenRequests === 1, "the grant was not traded for a token");
    check(signIn, signIn.signedIn, "the token was not stored");
    check(signIn, signIn.toolLists.join() === "false,true", "the second connection did not send the token");
    report.cases.push(signIn);

    await checkDiscovery();
    await checkRedirects();

    const test = await runCase("test-public-tools", "published", "test");
    check(test, test.result.error === null, `the test failed: ${test.result.error}`);
    check(test, test.pagesOpened === 0, "a test opened a page");
    check(test, !test.signedIn, "a test stored a token");
    report.cases.push(test);
  } catch (error) {
    report.failures.push(error instanceof Error ? error.message : String(error));
  }
  report.passed = report.failures.length === 0 && report.cases.every((entry) => entry.failures.length === 0);
  await writeFile(resolve(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
}

await main();
