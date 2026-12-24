import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import type { AgentClient } from "../src/backend/agent-client";
import { resolveGrokCli } from "../src/backend/cli";
import { runCauseEffect } from "../src/backend/effect-boundary";
import type { AppServerRequest } from "../src/backend/protocol";
import { NO_PROVIDER_CREDENTIALS, requireProviderDriver } from "../src/backend/provider-drivers";
import { runTurn, startThread, stopClients } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/grok-auto-mode-e2e");
const MODEL = "fake";

interface ToolRun {
  session: "new" | "restored";
  decision: "accept" | "decline";
  asked: number;
  fileMade: boolean;
}

interface CaseReport {
  claudeDefaultMode: string;
  runs: ToolRun[];
  reviews: number;
}

interface ModelDelta {
  role?: "assistant";
  content?: string;
  tool_calls?: { index: number; id: string; type: "function"; function: { name: string; arguments: string } }[];
}

let reviews = 0;

function modelReply(body: string): ModelDelta {
  if (body.includes("shouldBlock")) {
    reviews += 1;
    return { content: JSON.stringify({ thinking: "", shouldBlock: true, reason: "The stand-in reviewer blocks." }) };
  }
  const request: { tools?: unknown[]; messages?: { role: string; content?: unknown }[] } = JSON.parse(body);
  const messages = request.messages ?? [];
  const file = [...JSON.stringify(messages).matchAll(/make the file ([\w-]+\.txt)/gu)].at(-1)?.[1];
  if (!request.tools?.length || !file || messages.at(-1)?.role === "tool") return { content: "done" };
  const command = `"${process.execPath}" -e "require('node:fs').writeFileSync('${file}', '')"`;
  const input = { command, description: "Make a file" };
  const call = { name: "run_terminal_command", arguments: JSON.stringify(input) };
  return { tool_calls: [{ index: 0, id: `call-${file}`, type: "function", function: call }] };
}

const server = createServer(async (request, response) => {
  const body = await text(request);
  if (request.method === "GET") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ data: [{ id: MODEL }] }));
    return;
  }
  const reply = modelReply(body);
  const chunk = (delta: ModelDelta, finish_reason: string | null) =>
    `data: ${JSON.stringify({
      id: "reply",
      object: "chat.completion.chunk",
      model: MODEL,
      choices: [{ index: 0, delta, finish_reason }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })}\n\n`;
  response.setHeader("content-type", "text/event-stream");
  response.end(
    `${chunk({ role: "assistant", ...reply }, null)}${chunk({}, reply.tool_calls ? "tool_calls" : "stop")}data: [DONE]\n\n`,
  );
});
await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
const address = server.address();
assert.ok(address && typeof address === "object");
const baseUrl = `http://127.0.0.1:${address.port}/v1`;

const saved = { ...process.env };
const roots: string[] = [];
const clients: AgentClient[] = [];
const cli = await runCauseEffect(resolveGrokCli({ bundledExecutable: process.env.GROK_CLI ?? null }));
const report: { passed: boolean; grokVersion: string; cases: CaseReport[]; error?: string } = {
  passed: false,
  grokVersion: cli.version,
  cases: [],
};

async function useTool(
  client: AgentClient,
  thread: string,
  workspace: string,
  session: ToolRun["session"],
  decision: ToolRun["decision"],
): Promise<ToolRun> {
  const file = `${session}-${decision}.txt`;
  let asked = 0;
  const onRequest = (request: AppServerRequest) => {
    asked += 1;
    client.respond(request.id, { decision });
  };
  client.on("request", onRequest);
  await runTurn(client, thread, { model: MODEL, text: `make the file ${file}`, timeoutMs: 30_000 });
  client.off("request", onRequest);
  return { session, decision, asked, fileMade: existsSync(join(workspace, file)) };
}

async function runCase(claudeDefaultMode: string): Promise<CaseReport> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "openbot-grok-auto-mode-e2e-")));
  roots.push(root);
  const grokHome = join(root, ".grok");
  const workspace = join(root, "workspace");
  await Promise.all([grokHome, workspace, join(root, ".claude")].map((folder) => mkdir(folder)));
  await writeFile(join(grokHome, "auth.json"), "{}");
  await writeFile(
    join(grokHome, "config.toml"),
    `[models]\ndefault = "${MODEL}"\n[model.${MODEL}]\nmodel = "${MODEL}"\nbase_url = "${baseUrl}"\napi_key = "none"\napi_backend = "chat_completions"\n`,
  );
  await writeFile(
    join(root, ".claude", "settings.json"),
    JSON.stringify({ permissions: { defaultMode: claudeDefaultMode } }),
  );
  process.env = { PATH: saved.PATH, HOME: root, GROK_HOME: grokHome };
  reviews = 0;
  const open = () => {
    const client = requireProviderDriver("grok").createClient(cli, 30_000, NO_PROVIDER_CREDENTIALS);
    clients.push(client);
    client.start();
    return client;
  };
  const both = async (client: AgentClient, thread: string, session: ToolRun["session"]) => [
    await useTool(client, thread, workspace, session, "accept"),
    await useTool(client, thread, workspace, session, "decline"),
  ];
  const first = open();
  const thread = await startThread(first, { cwd: workspace, model: MODEL });
  const runs = await both(first, thread, "new");
  await runCauseEffect(first.stop());
  const second = open();
  await runCauseEffect(
    second.request("thread/resume", { threadId: thread, cwd: workspace, model: MODEL }, (value) => value),
  );
  runs.push(...(await both(second, thread, "restored")));
  return { claudeDefaultMode, runs, reviews };
}

try {
  for (const mode of ["auto", "default"]) report.cases.push(await runCase(mode));
  for (const { claudeDefaultMode, runs, reviews: reviewed } of report.cases) {
    for (const { session, decision, asked, fileMade } of runs) {
      const label = `Claude ${claudeDefaultMode}, ${session} session, ${decision}`;
      assert.equal(asked, 1, `${label}: Grok asks OpenBot one time.`);
      assert.equal(fileMade, decision === "accept", `${label}: the answer of OpenBot decides.`);
    }
    assert.equal(reviewed, 0, `Claude ${claudeDefaultMode}: Grok's own reviewer does not run.`);
  }
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  throw error;
} finally {
  await stopClients(clients);
  process.env = saved;
  server.close();
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
process.exit(report.passed ? 0 : 1);
