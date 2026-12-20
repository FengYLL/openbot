import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { McpServerConfig } from "@openbot/contracts/ipc";
import type { AgentClient } from "../src/backend/agent-client";
import type { AgentCliInfo } from "../src/backend/cli";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { NO_PROVIDER_CREDENTIALS, requireProviderDriver } from "../src/backend/provider-drivers";
import { installFakeAgent, readJsonl, runTurn, startThread, stopClients } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/cursor-session-mcp-e2e");
const MODEL = "gpt-5.6-sol[context=272k,reasoning=medium,fast=false]";
const SETTLE_MS = 15_000;

interface HelperStart {
  method: string;
  sessionId: string;
  server: string;
  pid: number;
  agentPid: number;
}

interface Step {
  name: string;
  started: HelperStart[];
  liveHelpers: number[];
}

interface Report {
  passed: boolean;
  steps: Step[];
}

const helper: McpServerConfig = {
  id: "helper",
  name: "helper",
  transport: "stdio",
  enabled: true,
  command: "/bin/sh",
  args: ["-c", "exec sleep 600"],
  env: [],
  envPassthrough: [],
  workingDirectory: "",
  url: "",
  headers: [],
};

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return !/^\d+ \(.*\) Z /u.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return true;
  }
}

const root = await mkdtemp(join(tmpdir(), "openbot-cursor-session-mcp-e2e-"));
const report: Report = { passed: false, steps: [] };
const clients: AgentClient[] = [];
const log = join(root, "helpers.jsonl");
const liveHelpers = async () => (await readJsonl<HelperStart>(log)).map((start) => start.pid).filter(running);

async function settle(condition: (live: number[]) => boolean): Promise<number[]> {
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    const live = await liveHelpers();
    if (condition(live) || Date.now() > deadline) return live;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
}

try {
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const executable = join(root, "cursor", "cursor-agent");
  await installFakeAgent(executable, "cursor-session-mcp", { FAKE_LOG: log });
  const cli: AgentCliInfo = { executable, version: "2026.12.15-99da7c2", source: "managed" };
  const client = requireProviderDriver("cursor").createClient(cli, 10_000, {
    ...NO_PROVIDER_CREDENTIALS,
    mcpServers: () => [helper],
  });
  clients.push(client);
  client.start();

  let seen = 0;
  const step = async (name: string, action: () => Promise<void>, expectLive: (started: HelperStart[]) => number[]) => {
    await action();
    const all = await readJsonl<HelperStart>(log);
    const started = all.slice(seen);
    seen = all.length;
    const expected = expectLive(all).toSorted();
    const live = (await settle((current) => current.toSorted().join() === expected.join())).toSorted();
    report.steps.push({ name, started, liveHelpers: live });
    assert.deepEqual(live, expected, `${name}: only the helpers of open sessions run.`);
    return started;
  };
  const turn = async (thread: string) => {
    const result = await runTurn(client, thread, { model: MODEL, text: "ping" });
    assert.equal(result.error, null, "The turn succeeds.");
    assert.equal(result.reply, "OK", "The turn answers.");
  };
  const helpersOf = (all: HelperStart[], sessionId: string) =>
    all
      .filter((start) => start.sessionId === sessionId)
      .slice(-1)
      .map((start) => start.pid);

  for (const run of [1, 2, 3]) {
    const started = await step(
      `routine run ${run} opens a session, answers and closes`,
      async () => {
        const thread = await startThread(client, { cwd: workspace, model: MODEL });
        await turn(thread);
        assert.ok(client.releaseThread, "The Cursor client can release a thread.");
        await runCauseEffect(client.releaseThread(thread));
      },
      () => [],
    );
    assert.equal(started.length, 1, "The session starts one helper.");
  }

  let first = "";
  let second = "";
  await step(
    "chat 1 answers",
    async () => {
      first = await startThread(client, { cwd: workspace, model: MODEL });
      await turn(first);
    },
    (all) => helpersOf(all, first),
  );
  await step(
    "chat 2 answers while chat 1 is idle",
    async () => {
      second = await startThread(client, { cwd: workspace, model: MODEL });
      await turn(second);
    },
    (all) => helpersOf(all, second),
  );
  const reloaded = await step(
    "chat 1 answers again",
    () => turn(first),
    (all) => helpersOf(all, first),
  );
  assert.deepEqual(
    reloaded.map((start) => start.method),
    ["session/load"],
    "Chat 1 loads its session again in a new process.",
  );

  report.passed = true;
} finally {
  await stopClients(clients);
  for (const pid of await liveHelpers()) process.kill(pid, "SIGKILL");
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
