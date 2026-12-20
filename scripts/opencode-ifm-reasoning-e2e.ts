import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { composedCustomModelId } from "@openbot/contracts/ipc";
import { type CustomProviderConfig, openCodeConfigEnv } from "../src/backend/opencode-config";
import { getArray, getString, isRecord } from "../src/backend/protocol";

const OUT = resolve(import.meta.dirname, "../.openbot-build/opencode-ifm-reasoning-e2e");
const binaryArgument = process.argv[2] ?? process.env.OPENBOT_OPENCODE_PATH;
if (!binaryArgument) throw new Error("Give the OpenCode binary as the first argument or in OPENBOT_OPENCODE_PATH.");
const binary: string = binaryArgument;

const ENDPOINT = "ifm-e2e";
const IFM_MODEL = "IFM/K2-Horizon-375B-A23B";
const IFM_THINKING_MODEL = "IFM/K2-Horizon-375B-A23B-thinking";
const STRICT_MODEL = "lab-model";
const THINKING = "Plan the echo.";
const REPLY = "e2e reply";
const IFM_REFUSAL = "Add a supported thinking field to each assistant message in the multi-turn conversation history";
const root = await mkdtemp(join(tmpdir(), "openbot-opencode-ifm-"));

interface CapturedRequest {
  readonly status: number;
  readonly model: string | null;
  readonly assistantReasoning: readonly (string | null)[];
  readonly toolResult: boolean;
}
const requests: CapturedRequest[] = [];

function sse(response: ServerResponse, model: string | null, choices: readonly unknown[]): void {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const choice of choices)
    response.write(
      `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model, choices: [choice] })}\n\n`,
    );
  response.end("data: [DONE]\n\n");
}

interface SentAssistant {
  readonly hasReasoningField: boolean;
  readonly reasoning: string | null;
}

function sentAssistants(messages: readonly unknown[]): SentAssistant[] {
  return messages.flatMap((message) =>
    getString(message, "role") === "assistant" && isRecord(message)
      ? [{ hasReasoningField: "reasoning_content" in message, reasoning: getString(message, "reasoning_content") }]
      : [],
  );
}

function refusal(model: string | null, assistants: readonly SentAssistant[]): string | null {
  if (model === STRICT_MODEL)
    return assistants.some((message) => message.hasReasoningField)
      ? "Extra inputs are not permitted: reasoning_content"
      : null;
  return assistants.some((message) => message.reasoning === null) ? IFM_REFUSAL : null;
}

function answer(response: ServerResponse, text: string): void {
  const body = text ? JSON.parse(text) : null;
  const messages = getArray(body, "messages");
  const model = getString(body, "model");
  const assistants = sentAssistants(messages);
  const toolResult = messages.some((message) => getString(message, "role") === "tool");
  const refused = refusal(model, assistants);
  requests.push({
    status: refused ? 400 : 200,
    model,
    assistantReasoning: assistants.map((message) => message.reasoning),
    toolResult,
  });
  if (refused) {
    response.writeHead(400, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: refused, type: "invalid_request_error" } }));
    return;
  }
  const thinking =
    model === IFM_THINKING_MODEL ? [{ index: 0, delta: { reasoning_content: THINKING }, finish_reason: null }] : [];
  if (!toolResult) {
    const call = {
      index: 0,
      id: `call${requests.length}`,
      type: "function",
      function: { name: "bash", arguments: JSON.stringify({ command: "echo e2e", description: "Print e2e" }) },
    };
    sse(response, model, [
      ...thinking,
      { index: 0, delta: { role: "assistant", tool_calls: [call] }, finish_reason: null },
      { index: 0, delta: {}, finish_reason: "tool_calls" },
    ]);
    return;
  }
  sse(response, model, [
    ...thinking,
    { index: 0, delta: { role: "assistant", content: REPLY }, finish_reason: null },
    { index: 0, delta: {}, finish_reason: "stop" },
  ]);
}

const server = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => answer(response, body));
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const address = server.address();
assert.ok(address && typeof address === "object", "the fake server has no port");
const local = `http://127.0.0.1:${address.port}/v1`;

function endpoint(baseUrl: string, models: readonly string[]): CustomProviderConfig {
  return {
    id: ENDPOINT,
    name: "IFM",
    baseUrl,
    apiKey: "ifm-test-key",
    headers: [],
    models: models.map((id) => ({ id, name: id })),
  };
}

function configFor(provider: CustomProviderConfig): { readonly models: unknown; readonly content: string } {
  const content = openCodeConfigEnv({}, () => [provider], "opencode-go-test-key").OPENCODE_CONFIG_CONTENT;
  assert.ok(content, "no OpenCode config layer");
  const config = JSON.parse(content);
  assert.equal(config.providers?.[ENDPOINT], undefined, "the endpoint got a native providers entry");
  const entry = config.provider?.[ENDPOINT];
  assert.ok(entry, `the layer has no ${ENDPOINT} entry`);
  entry.options.baseURL = local;
  return { models: entry.models, content: JSON.stringify(config) };
}

function interleavedFieldOf(models: unknown, model: string): string | null {
  assert.ok(isRecord(models), "the endpoint has no models");
  const entry = Object.values(models).find((value) => (getString(value, "id") ?? getString(value, "name")) === model);
  assert.ok(isRecord(entry), `the endpoint has no ${model} entry`);
  return getString(entry.interleaved, "field");
}

async function runOpenCode(
  content: string,
  home: string,
  args: readonly string[],
): Promise<{ readonly code: number | null; readonly stderr: string }> {
  mkdirSync(home, { recursive: true });
  const child = spawn(binary, args, {
    cwd: home,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".local/share"),
      XDG_CACHE_HOME: join(home, ".cache"),
      XDG_STATE_HOME: join(home, ".local/state"),
      OPENCODE_CONFIG_CONTENT: content,
      OPENCODE_DISABLE_AUTOUPDATE: "1",
    },
    stdio: ["ignore", "ignore", "pipe"],
    timeout: 180_000,
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const code = await new Promise<number | null>((done) => child.on("close", done));
  return { code, stderr: stderr.slice(-2000) };
}

interface CaseReport {
  readonly name: string;
  readonly interleaved: string | null;
  readonly turns: readonly { readonly exitCode: number | null; readonly requests: readonly CapturedRequest[] }[];
}
const cases: CaseReport[] = [];
const report: { binary: string; cases: CaseReport[]; result?: "pass" | "fail"; error?: string } = {
  binary,
  cases,
};

async function twoTurns(name: string, content: string, interleaved: string | null, model: string): Promise<CaseReport> {
  const home = join(root, name);
  const turns: { exitCode: number | null; requests: CapturedRequest[] }[] = [];
  for (const continued of [false, true]) {
    const before = requests.length;
    const run = await runOpenCode(content, home, [
      "run",
      "--standalone",
      "--auto",
      ...(continued ? ["--continue"] : []),
      "--model",
      composedCustomModelId(ENDPOINT, model),
      "Run echo e2e.",
    ]);
    turns.push({ exitCode: run.code, requests: requests.slice(before) });
    if (run.code !== 0) break;
  }
  const result = { name, interleaved, turns };
  cases.push(result);
  return result;
}

function assertAnswered(result: CaseReport, expectedReasoning: string | null): void {
  assert.equal(result.turns.length, 2, `${result.name}: the second turn did not run`);
  for (const [index, turn] of result.turns.entries()) {
    assert.equal(turn.exitCode, 0, `${result.name}: turn ${index + 1} failed`);
    assert.ok(
      turn.requests.some((request) => request.toolResult),
      `${result.name}: turn ${index + 1} did not continue after its tool call`,
    );
    for (const request of turn.requests) {
      assert.equal(request.status, 200, `${result.name}: turn ${index + 1} was refused`);
      for (const reasoning of request.assistantReasoning)
        if (expectedReasoning === null) assert.equal(reasoning, null, `${result.name}: sent reasoning_content`);
        else assert.ok(reasoning === "" || reasoning === expectedReasoning, `${result.name}: replayed ${reasoning}`);
    }
  }
  const lastTurn = result.turns.at(-1);
  assert.ok(
    lastTurn?.requests.some((request) => request.assistantReasoning.length >= 2),
    `${result.name}: the second turn sent no earlier assistant messages`,
  );
}

try {
  const hosted = configFor(endpoint("https://api.ifm.ai/v1", [IFM_MODEL, IFM_THINKING_MODEL]));
  const hostedEntry = interleavedFieldOf(hosted.models, IFM_MODEL);
  assert.equal(hostedEntry, "reasoning_content", "hosted: interleaved");
  assertAnswered(await twoTurns("hosted-no-thinking", hosted.content, hostedEntry, IFM_MODEL), "");
  const hostedThinking = await twoTurns(
    "hosted-thinking",
    hosted.content,
    interleavedFieldOf(hosted.models, IFM_THINKING_MODEL),
    IFM_THINKING_MODEL,
  );
  assertAnswered(hostedThinking, THINKING);
  assert.ok(
    hostedThinking.turns.some((turn) => turn.requests.some((request) => request.assistantReasoning.includes(THINKING))),
    "hosted-thinking: the thinking text was not replayed",
  );

  const selfHosted = configFor(endpoint("http://gpu.lan:8000/v1", [IFM_MODEL, STRICT_MODEL]));
  const selfHostedEntry = interleavedFieldOf(selfHosted.models, IFM_MODEL);
  assert.equal(selfHostedEntry, "reasoning_content", "self-hosted: interleaved");
  assertAnswered(await twoTurns("self-hosted", selfHosted.content, selfHostedEntry, IFM_MODEL), "");

  const strictEntry = interleavedFieldOf(selfHosted.models, STRICT_MODEL);
  assert.equal(strictEntry, null, "strict: interleaved");
  assertAnswered(await twoTurns("strict-other-model", selfHosted.content, strictEntry, STRICT_MODEL), null);

  const unfixedContent = JSON.stringify(
    JSON.parse(hosted.content, (key, value) => (key === "interleaved" ? undefined : value)),
  );
  const unfixed = await twoTurns("hosted-without-interleaved", unfixedContent, null, IFM_MODEL);
  assert.ok(
    unfixed.turns.some((turn) => turn.requests.some((request) => request.status === 400)),
    "hosted-without-interleaved: the strict server did not refuse the missing field",
  );
  report.result = "pass";
} catch (error) {
  report.result = "fail";
  report.error = error instanceof Error ? error.message : String(error);
  throw error;
} finally {
  server.close();
  await rm(root, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
}
process.stdout.write(`PASS opencode-ifm-reasoning-e2e: ${join(OUT, "report.json")}\n`);
