import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sourceText } from "@openbot/i18n/source";
import type { AgentClient } from "../src/backend/agent-client";
import { resolvePiCli } from "../src/backend/cli";
import { runCauseEffect } from "../src/backend/effect-boundary";
import type { CustomProviderConfig } from "../src/backend/opencode-config";
import { getArray, getRecord, getString, isRecord } from "../src/backend/protocol";
import { requireProviderDriver } from "../src/backend/provider-drivers";
import { runTurn, startThread, stopClients } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/pi-custom-endpoint-output-floor");
const WINDOW = 20_000;
const MAX_OUTPUT = 15_000;
const SAFETY_TOKENS = 4_096;
const CHARS_PER_TOKEN = 3.5;
const ENDPOINT_MINIMUM = 16;
const LENGTH_STOP_BUDGET = 64;
const REPLY = "pong from the fake endpoint";
const RECOVERING_MODEL = "fake-recovers";
const STUCK_MODEL = "fake-stuck";

interface Sent {
  model: string | null;
  budget: number | null;
  summary: boolean;
  answer: "refused" | "length" | "summary" | "reply";
}

interface Case {
  calibrationBudget?: number;
  firstPadding?: number;
  secondPadding?: number;
  status?: string | null;
  error?: string | null;
  reply?: string;
}

interface Report {
  passed: boolean;
  piVersion?: string;
  requests: Sent[];
  recovers: Case;
  stuck: Case;
  error?: string;
}

const report: Report = { passed: false, requests: [], recovers: {}, stuck: {} };
const root = await mkdtemp(join(tmpdir(), "openbot-pi-output-floor-e2e-"));
const clients: AgentClient[] = [];

type Received = Pick<Sent, "model" | "budget" | "summary">;

async function received(request: IncomingMessage): Promise<Received> {
  const chunks: Buffer[] = [];
  for await (const part of request) chunks.push(Buffer.from(part));
  const text = Buffer.concat(chunks).toString("utf8");
  const value = text ? JSON.parse(text) : null;
  const raw = isRecord(value) ? (value.max_completion_tokens ?? value.max_tokens) : null;
  const summary = getArray(value, "messages").some((message) => {
    const content = isRecord(message) ? message.content : null;
    const part = typeof content === "string" ? content : JSON.stringify(content ?? "");
    return part.includes("conversation to summarize");
  });
  return { model: getString(value, "model"), budget: typeof raw === "number" ? raw : null, summary };
}

function chunk(model: string, content: string | null, finish: "stop" | "length"): string {
  const choice = content
    ? { index: 0, delta: { role: "assistant", content }, finish_reason: null }
    : { index: 0, delta: {}, finish_reason: finish };
  const value = { id: "chatcmpl-e2e", object: "chat.completion.chunk", created: 0, model, choices: [choice] };
  return `data: ${JSON.stringify(value)}\n\n`;
}

function stream(response: ServerResponse, model: string, text: string, finish: "stop" | "length"): void {
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  response.write(chunk(model, text, finish));
  response.write(chunk(model, null, finish));
  response.end("data: [DONE]\n\n");
}

function refuse(response: ServerResponse, budget: number): void {
  response.writeHead(400, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      error: {
        message: `Invalid 'max_output_tokens': integer below minimum value. Expected a value >= ${ENDPOINT_MINIMUM}, but got ${budget} instead.`,
        type: "invalid_request_error",
        param: "max_output_tokens",
        code: "integer_below_min_value",
      },
    }),
  );
}

const server = createServer((request: IncomingMessage, response: ServerResponse) => {
  void (async () => {
    const sent = await received(request);
    const { budget, summary } = sent;
    const model = sent.model ?? "";
    const record = (answer: Sent["answer"]) => report.requests.push({ ...sent, answer });
    if (budget !== null && budget < ENDPOINT_MINIMUM) {
      record("refused");
      refuse(response, budget);
      return;
    }
    if (summary && model === STUCK_MODEL) {
      record("length");
      stream(response, model, "An incomplete summary", "length");
      return;
    }
    if (summary) {
      record("summary");
      stream(response, model, "The user sent two long notes and asked for pong.", "stop");
      return;
    }
    if (budget !== null && budget <= LENGTH_STOP_BUDGET) {
      record("length");
      stream(response, model, "Partial", "length");
      return;
    }
    record("reply");
    stream(response, model, REPLY, "stop");
  })().catch((error: unknown) => {
    response.writeHead(500);
    response.end(String(error));
  });
});

function padding(tokens: number): string {
  return `Note: ${"lorem ipsum ".repeat(Math.max(0, Math.ceil((tokens * CHARS_PER_TOKEN) / 12)))}`;
}

function lastBudget(model: string): number | null {
  return report.requests.filter((sent) => sent.model === model && !sent.summary).at(-1)?.budget ?? null;
}

async function fillUntilClamped(client: AgentClient, cwd: string, model: string, result: Case): Promise<string> {
  const thread = await startThread(client, { cwd, model: `floor-e2e/${model}` });
  const calibration = await runTurn(client, thread, { text: "Say pong.", timeoutMs: 60_000 });
  assert.equal(calibration.error, null, `The first turn on ${model} failed: ${calibration.error}`);
  const calibrationBudget = lastBudget(model);
  assert.ok(calibrationBudget !== null && calibrationBudget < MAX_OUTPUT, "Pi must fit the budget to the window.");
  result.calibrationBudget = calibrationBudget;
  const used = WINDOW - SAFETY_TOKENS - calibrationBudget;
  const firstPadding = 9_000;
  const secondPadding = WINDOW - 2_500 - firstPadding - used;
  result.firstPadding = firstPadding;
  result.secondPadding = secondPadding;
  assert.ok(secondPadding > 1_000, `The system prompt leaves too little room: ${used} tokens.`);
  const first = await runTurn(client, thread, { text: padding(firstPadding), timeoutMs: 60_000 });
  assert.equal(first.error, null, `The padding turn on ${model} failed: ${first.error}`);
  return thread;
}

try {
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The fake endpoint has no port.");

  const agentDirectory = join(root, "agent");
  await mkdir(agentDirectory, { recursive: true });
  await writeFile(
    join(agentDirectory, "settings.json"),
    `${JSON.stringify({ compaction: { enabled: true, reserveTokens: 1_000, keepRecentTokens: 500 } })}\n`,
  );
  await writeFile(join(agentDirectory, "auth.json"), "{}");
  process.env.PI_CODING_AGENT_DIR = agentDirectory;
  const workspace = join(root, "workspace");
  await mkdir(workspace, { recursive: true });

  const endpoint: CustomProviderConfig = {
    id: "floor-e2e",
    name: "Floor E2E",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    apiKey: null,
    headers: [],
    models: [
      { id: RECOVERING_MODEL, name: "Fake recovers", contextWindow: WINDOW, maxOutput: MAX_OUTPUT },
      { id: STUCK_MODEL, name: "Fake stuck", contextWindow: WINDOW, maxOutput: MAX_OUTPUT },
    ],
    harness: "pi",
  };

  const cli = await runCauseEffect(resolvePiCli({ bundledExecutable: process.env.PI_CLI }));
  report.piVersion = cli.version;
  const client = requireProviderDriver("pi").createClient(cli, 60_000, {
    apiKey: () => null,
    customProviders: () => [endpoint],
    mcpServers: () => [],
    providerStateDirectory: join(root, "state"),
  });
  clients.push(client);
  const errors: string[] = [];
  client.on("notification", (notification) => {
    const message = getString(getRecord(notification.params, "error"), "message");
    if (notification.method === "error" && message) errors.push(message);
  });
  client.start();

  const recovering = await fillUntilClamped(client, workspace, RECOVERING_MODEL, report.recovers);
  const recovered = await runTurn(client, recovering, {
    text: padding(report.recovers.secondPadding ?? 0),
    timeoutMs: 120_000,
  });
  Object.assign(report.recovers, { status: recovered.status, error: recovered.error, reply: recovered.reply });
  const recoveringRequests = report.requests.filter((sent) => sent.model === RECOVERING_MODEL);
  assert.ok(
    recoveringRequests.every((sent) => sent.answer !== "refused"),
    "The endpoint must never get an output budget below its minimum.",
  );
  assert.ok(
    recoveringRequests.some((sent) => sent.budget === ENDPOINT_MINIMUM && sent.answer === "length"),
    "A full context must send the endpoint minimum and get a length stop.",
  );
  assert.ok(
    recoveringRequests.some((sent) => sent.summary),
    "The length stop must start a compaction.",
  );
  assert.equal(recovered.error, null, `The full turn must continue after the compaction: ${recovered.error}`);
  assert.match(recovered.reply, new RegExp(REPLY, "u"), "The turn must end with the model's reply.");

  const stuck = await fillUntilClamped(client, workspace, STUCK_MODEL, report.stuck);
  const errorsBefore = errors.length;
  const failed = await runTurn(client, stuck, { text: padding(report.stuck.secondPadding ?? 0), timeoutMs: 120_000 });
  const shown = errors.slice(errorsBefore);
  Object.assign(report.stuck, { status: failed.status, error: shown.join("\n") || null, reply: failed.reply });
  assert.ok(
    report.requests.filter((sent) => sent.model === STUCK_MODEL).every((sent) => sent.answer !== "refused"),
    "The endpoint must never get an output budget below its minimum.",
  );
  assert.equal(failed.status, "failed", "A failed recovery must fail the turn.");
  assert.deepEqual(
    shown,
    [sourceText("error.provider.piContextRecoveryFailed")],
    "A failed recovery must show the chat-full text.",
  );
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await stopClients(clients);
  server.close();
  await rm(root, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.passed ? "passed" : "failed"}: ${join(OUT, "report.json")}\n`);
}
