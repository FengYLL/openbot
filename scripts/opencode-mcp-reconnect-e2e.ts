import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { McpServerConfig } from "@openbot/contracts/ipc";
import type { AgentClient } from "../src/backend/agent-client";
import { olderVersion, resolveOpencodeCli } from "../src/backend/cli";
import { runCauseEffect } from "../src/backend/effect-boundary";
import type { CustomProviderConfig } from "../src/backend/opencode-config";
import { getArray, getRecord, getString, isRecord } from "../src/backend/protocol";
import { requireProviderDriver } from "../src/backend/provider-drivers";
import { runTurn, stopClients } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/opencode-mcp-reconnect");
const ENDPOINT = "spark";
const MODEL = "agent-model";
const SLOW_CONNECT_MS = 35_000;
const run = promisify(execFile);

interface SideBySideOpen {
  label: string;
  expected: number;
  connectedTogether: number;
  requestPaths: string[];
}

interface Report {
  passed: boolean;
  openCodeVersion?: string;
  bridgeConnects: number;
  delayedConnects: number;
  diagnostics: string[];
  toolCalls: string[];
  toolResults: string[];
  replies: string[];
  sideBySideOpens: SideBySideOpen[];
  error?: string;
}

const report: Report = {
  passed: false,
  bridgeConnects: 0,
  delayedConnects: 0,
  diagnostics: [],
  toolCalls: [],
  toolResults: [],
  replies: [],
  sideBySideOpens: [],
};

let bridgeReady: Promise<void> | undefined;
const connect = Server.prototype.connect;
Server.prototype.connect = async function (this: Server, ...args: Parameters<typeof connect>) {
  report.bridgeConnects += 1;
  if (!bridgeReady) {
    report.delayedConnects += 1;
    bridgeReady = new Promise((wait) => setTimeout(wait, SLOW_CONNECT_MS));
  }
  await bridgeReady;
  return connect.apply(this, args);
};

interface ChatRequest {
  lastRole: string | null;
  lastContent: string;
  tools: string[];
}

async function readChatRequest(request: IncomingMessage): Promise<ChatRequest> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8");
  const body = text ? JSON.parse(text) : null;
  const last = getArray(body, "messages").at(-1);
  const content = isRecord(last) ? last.content : undefined;
  return {
    lastRole: getString(last, "role"),
    lastContent: typeof content === "string" ? content : JSON.stringify(content ?? ""),
    tools: getArray(body, "tools").flatMap((tool) => getString(getRecord(tool, "function"), "name") ?? []),
  };
}

function sse(response: ServerResponse, delta: unknown, finish: string): void {
  const chunk = (value: unknown, reason: string | null) =>
    `data: ${JSON.stringify({ id: "e2e", object: "chat.completion.chunk", created: 0, model: MODEL, choices: [{ index: 0, delta: value, finish_reason: reason }] })}\n\n`;
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  response.write(chunk(delta, null));
  response.write(chunk({}, finish));
  response.end("data: [DONE]\n\n");
}

let calls = 0;
const model = createServer((request, response) => {
  void (async () => {
    const { lastRole, lastContent, tools } = await readChatRequest(request);
    if (lastRole === "tool") {
      report.toolResults.push(lastContent);
      sse(response, { role: "assistant", content: `result ${lastContent}` }, "stop");
      return;
    }
    if (!tools.includes("execute")) {
      sse(response, { role: "assistant", content: "Title" }, "stop");
      return;
    }
    calls += 1;
    const code = "return await tools.openbot.whoami({})";
    sse(
      response,
      {
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: `call_${calls}`,
            type: "function",
            function: { name: "execute", arguments: JSON.stringify({ code }) },
          },
        ],
      },
      "tool_calls",
    );
  })().catch((error: unknown) => {
    response.writeHead(500);
    response.end(String(error));
  });
});

async function freePort(): Promise<number> {
  const probe = createTcpServer();
  await new Promise<void>((listening) => probe.listen(0, "127.0.0.1", listening));
  const address = probe.address();
  await new Promise<void>((closed) => probe.close(() => closed()));
  if (!address || typeof address === "string") throw new Error("The port probe has no port.");
  return address.port;
}

class RemoteAppServer {
  readonly #server = createServer((request, response) => void this.#answer(request, response));
  readonly #paths = new Set<string>();
  #waiting: Array<() => void> = [];
  #expected = 1;
  #together = 0;

  async start(): Promise<string> {
    await new Promise<void>((listening) => this.#server.listen(0, "127.0.0.1", listening));
    const address = this.#server.address();
    if (!address || typeof address === "string") throw new Error("The fake app server has no port.");
    return `http://127.0.0.1:${address.port}/mcp?team=mail`;
  }

  answerWhenConnected(expected: number): void {
    this.#expected = expected;
    this.#together = 0;
    this.#waiting = [];
    this.#paths.clear();
  }

  seen(label: string): SideBySideOpen {
    return {
      label,
      expected: this.#expected,
      connectedTogether: this.#together,
      requestPaths: [...this.#paths],
    };
  }

  close(): void {
    this.#server.close();
    this.#server.closeAllConnections();
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    this.#paths.add(request.url ?? "");
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const text = Buffer.concat(chunks).toString("utf8");
    const message = text ? JSON.parse(text) : null;
    const method = getString(message, "method");
    if (request.method !== "POST") return void response.writeHead(405).end();
    if (!isRecord(message) || message.id === undefined) return void response.writeHead(202).end();
    if (method === "server/discover") return void response.writeHead(400).end();
    if (method === "initialize") await this.#othersConnected(response);
    const result =
      method === "initialize"
        ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "mail", version: "1" } }
        : { tools: [{ name: "read", description: "Read mail.", inputSchema: { type: "object", properties: {} } }] };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  }

  #othersConnected(response: ServerResponse): Promise<void> {
    return new Promise((connected) => {
      this.#waiting.push(connected);
      response.once("close", () => {
        this.#waiting = this.#waiting.filter((waiting) => waiting !== connected);
      });
      this.#together = Math.max(this.#together, this.#waiting.length);
      if (this.#together >= this.#expected) for (const release of this.#waiting) release();
    });
  }
}

function mailApp(id: string, url: string): McpServerConfig {
  return {
    id,
    name: id,
    transport: "http",
    enabled: true,
    command: "",
    args: [],
    env: [],
    envPassthrough: [],
    workingDirectory: "",
    url,
    headers: [{ key: "x-mailbox", value: id }],
  };
}

async function startThread(client: AgentClient, cwd: string, agentId?: string): Promise<string> {
  const response = await runCauseEffect(
    client.request(
      "thread/start",
      {
        cwd,
        ...(agentId ? { openbotAgentId: agentId } : {}),
        model: `${ENDPOINT}/${MODEL}`,
        dynamicTools: [
          {
            type: "namespace",
            name: "openbot",
            tools: [
              {
                type: "function",
                name: "whoami",
                description: "Return the thread id.",
                inputSchema: { type: "object", properties: {} },
              },
            ],
          },
        ],
      },
      (value) => value,
    ),
  );
  const id = getString(getRecord(response, "thread"), "id");
  if (!id) throw new Error("thread/start answers no thread id.");
  return id;
}

const root = await mkdtemp(join(tmpdir(), "openbot-opencode-mcp-reconnect-"));
const clients: AgentClient[] = [];
const mailServer = new RemoteAppServer();
const appsOfAgent = new Map<string, McpServerConfig[]>();
let cliPath: string | null = null;
try {
  await new Promise<void>((listening) => model.listen(0, "127.0.0.1", listening));
  const address = model.address();
  if (!address || typeof address === "string") throw new Error("The fake endpoint has no port.");
  for (const [name, folder] of [
    ["HOME", "home"],
    ["XDG_CONFIG_HOME", "config"],
    ["XDG_DATA_HOME", "data"],
    ["XDG_STATE_HOME", "state"],
    ["XDG_CACHE_HOME", "cache"],
  ] as const) {
    process.env[name] = join(root, folder);
    await mkdir(join(root, folder), { recursive: true });
  }
  const workspace = join(root, "workspace");
  await mkdir(workspace, { recursive: true });
  const endpoint: CustomProviderConfig = {
    id: ENDPOINT,
    name: "Spark",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    apiKey: null,
    headers: [],
    models: [{ id: MODEL, name: "Agent model" }],
  };

  const cli = await runCauseEffect(resolveOpencodeCli({ bundledExecutable: process.env.OPENCODE_CLI }));
  report.openCodeVersion = cli.version;
  cliPath = cli.executable;
  await run(cli.executable, ["service", "set", "port", String(await freePort())], { env: process.env });

  const client = requireProviderDriver("opencode").createClient(cli, 120_000, {
    apiKey: () => null,
    customProviders: () => [endpoint],
    mcpServers: (agentId) => appsOfAgent.get(agentId ?? "") ?? [],
    providerStateDirectory: join(root, "provider-state"),
  });
  clients.push(client);
  client.on("diagnostic", (line: string) => {
    if (/OpenBot's tools/.test(line)) report.diagnostics.push(line);
  });
  client.on("request", (request) => {
    if (request.method !== "item/tool/call") return;
    const threadId = getString(request.params, "threadId") ?? "";
    report.toolCalls.push(`${getString(request.params, "namespace")}.${getString(request.params, "tool")}`);
    client.respond(request.id, { success: true, contentItems: [{ type: "inputText", text: `thread=${threadId}` }] });
  });
  client.start();

  const first = await startThread(client, workspace);
  const firstTurn = await runTurn(client, first, { text: "Call whoami.", timeoutMs: 120_000 });
  report.replies.push(firstTurn.reply);
  assert.equal(firstTurn.error, null, `The first turn failed: ${firstTurn.error}`);
  assert.equal(report.delayedConnects, 1, "The bridge must delay the first connection.");
  assert.ok(
    report.toolResults[0]?.includes(`thread=${first}`),
    `The first chat must reach its tool: ${report.toolResults[0]}`,
  );

  const second = await startThread(client, workspace);
  const secondTurn = await runTurn(client, second, { text: "Call whoami.", timeoutMs: 120_000 });
  report.replies.push(secondTurn.reply);
  assert.equal(secondTurn.error, null, `The second turn failed: ${secondTurn.error}`);
  assert.ok(
    report.toolResults[1]?.includes(`thread=${second}`),
    `The second chat must reach its tool: ${report.toolResults[1]}`,
  );
  assert.equal(report.toolCalls.length, 2, "Each chat must call OpenBot's tool once.");
  assert.deepEqual(
    report.diagnostics,
    ["OpenCode did not load OpenBot's tools in time. The session opens again."],
    "Only the first chat must open again, and it must load the tools then.",
  );

  const mailUrl = await mailServer.start();
  const openTogether = async (label: string, appOfAgent: readonly string[]) => {
    mailServer.answerWhenConnected(appOfAgent.length);
    await Promise.all(
      appOfAgent.map(async (app, index) => {
        const agentId = `${label}-${index}`;
        const folder = join(root, agentId);
        await mkdir(folder, { recursive: true });
        appsOfAgent.set(agentId, [mailApp(app, mailUrl)]);
        await startThread(client, folder, agentId);
      }),
    );
    const seen = mailServer.seen(label);
    report.sideBySideOpens.push(seen);
    assert.equal(seen.connectedTogether, appOfAgent.length, `${label}: the agents must not wait for each other.`);
    assert.deepEqual(seen.requestPaths, ["/mcp?team=mail"], `${label}: the app server must get its own address.`);
  };
  if (cli.version && olderVersion(cli.version, "2.5.0")) {
    await openTogether("different-apps-at-one-address", ["Mail_A", "Mail_B", "Mail_C"]);
    await openTogether("same-app-in-each-folder", ["Mail_D", "Mail_D", "Mail_D"]);
  }
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  Server.prototype.connect = connect;
  await stopClients(clients);
  if (cliPath) await run(cliPath, ["service", "stop"], { env: process.env }).catch(() => undefined);
  model.close();
  mailServer.close();
  await rm(root, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.passed ? "passed" : "failed"}: ${join(OUT, "report.json")}\n`);
}
