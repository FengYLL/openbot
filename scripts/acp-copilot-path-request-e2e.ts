import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AcpAgentClient } from "../src/backend/acp-client";
import { type AcpFlavor, COPILOT_ACP_FLAVOR, customAgentFlavor } from "../src/backend/acp-flavor";
import type { AgentClient } from "../src/backend/agent-client";
import { runCauseEffect } from "../src/backend/effect-boundary";
import type { ProcessConfinement } from "../src/backend/process-confinement";
import { type AppServerRequest, getRecord, getString } from "../src/backend/protocol";
import { installFakeAgent, readJsonl, runTurn, stopClients } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/acp-copilot-path-request-e2e");

interface Call {
  toolCallId: string;
  command: string;
  paths?: string;
  title?: string;
  withoutAllowAlways?: true;
}

interface Run {
  status: string | null;
  error: string | null;
  cards: { method: string; reason: string | null }[];
  outcomes: Record<string, string>;
}

interface Report {
  passed: boolean;
  copilot?: Run;
  customCopilot?: Run;
  otherCustomAgent?: Run;
  unconfined?: Run;
  confinedWithoutRoots?: Run;
  failure?: string;
}

const root = await realpath(await mkdtemp(join(tmpdir(), "openbot-acp-copilot-path-request-e2e-")));
const workspace = join(root, "workspace");
const extra = join(root, "extra");
const shared = join(root, "shared");
const outside = join(root, "outside");
const excluded = join(extra, "private");
const linkedExcluded = join(extra, "secrets");
const vault = join(extra, ".vault");
const dropbox = join(root, "dropbox");
const linkedExtra = join(root, "linked-extra");
const commaSibling = join(root, "extra, archive");
const commaExcluded = join(extra, "tax, private");
const twoCommaSibling = join(root, "extra, b, c");
const spacedCommaSibling = join(root, "extra,  b");
const report: Report = { passed: false };
const clients: AgentClient[] = [];

const OWN_FOLDER_CALLS: Call[] = [
  { toolCallId: "extra-folder", command: `cd ${extra} && grep -n hello notes.txt`, paths: `${extra}, notes.txt` },
  { toolCallId: "extra-subfolder", command: `grep -rn hello ${extra}/docs`, paths: `${extra}/docs` },
  { toolCallId: "shared-folder", command: `cat ${shared}/plan.md`, paths: `${shared}/plan.md` },
  { toolCallId: "workspace-relative", command: "cat docs/readme.md", paths: "docs/readme.md" },
  { toolCallId: "workspace-only-command", command: "ls" },
  {
    toolCallId: "new-file",
    command: `mkdir -p ${extra}/new && cat ${extra}/new/notes.txt`,
    paths: `${extra}/new/notes.txt`,
  },
  { toolCallId: "linked-extra-folder", command: `cat ${linkedExtra}/notes.txt`, paths: `${linkedExtra}/notes.txt` },
  { toolCallId: "linked-extra-real-path", command: `cat ${dropbox}/notes.txt`, paths: `${dropbox}/notes.txt` },
];

const CARD_CALLS: Call[] = [
  { toolCallId: "outside-folder", command: `cd ${outside} && cat notes.txt`, paths: `${outside}, notes.txt` },
  {
    toolCallId: "mixed-folders",
    command: `diff ${extra}/notes.txt ${outside}/notes.txt`,
    paths: `${extra}/notes.txt, ${outside}/notes.txt`,
  },
  { toolCallId: "excluded-folder", command: `cat ${excluded}/key.txt`, paths: `${excluded}/key.txt` },
  { toolCallId: "link-outside", command: `cat ${extra}/link/notes.txt`, paths: `${extra}/link/notes.txt` },
  {
    toolCallId: "link-outside-new-file",
    command: `mkdir -p ${extra}/link/new && cat ${extra}/link/new/notes.txt`,
    paths: `${extra}/link/new/notes.txt`,
  },
  {
    toolCallId: "relative-link-after-cd",
    command: `cd ${extra} && cat link/notes.txt`,
    paths: `${extra}, link/notes.txt`,
  },
  {
    toolCallId: "link-into-excluded",
    command: `cat ${extra}/vault-link/key.txt`,
    paths: `${extra}/vault-link/key.txt`,
  },
  { toolCallId: "real-path-of-linked-excluded", command: `cat ${vault}/key.txt`, paths: `${vault}/key.txt` },
  { toolCallId: "comma-sibling", command: `cat "${commaSibling}/notes.txt"`, paths: `${commaSibling}/notes.txt` },
  { toolCallId: "many-entries", command: `cat ${extra}/notes.txt`, paths: Array(40).fill(extra).join(", ") },
  {
    toolCallId: "two-comma-sibling",
    command: `cat "${twoCommaSibling}/notes.txt"`,
    paths: `${twoCommaSibling}/notes.txt`,
  },
  {
    toolCallId: "spaced-comma-sibling",
    command: `cat "${spacedCommaSibling}/notes.txt"`,
    paths: `${spacedCommaSibling}/notes.txt`,
  },
  { toolCallId: "comma-excluded", command: `cat "${commaExcluded}/key.txt"`, paths: `${commaExcluded}/key.txt` },
  {
    toolCallId: "chained-cd-link",
    command: `cd ${extra} && cd docs && cat link/notes.txt`,
    paths: `${extra}, docs, link/notes.txt`,
  },
  {
    toolCallId: "parent-step",
    command: `cd ${extra} && cat ../outside/notes.txt`,
    paths: `${extra}, ../outside/notes.txt`,
  },
  { toolCallId: "home-folder", command: "cat ~/notes.txt", paths: "~/notes.txt" },
  { toolCallId: "variable", command: "cat $HOME/notes.txt", paths: "$HOME/notes.txt" },
  { toolCallId: "empty-list", command: "cat", paths: "" },
  { toolCallId: "other-title", command: `cat ${extra}/notes.txt`, paths: `${extra}/notes.txt`, title: "Read file" },
  {
    toolCallId: "no-allow-always",
    command: `cat ${extra}/notes.txt`,
    paths: `${extra}/notes.txt`,
    withoutAllowAlways: true,
  },
];

const ALL_CALLS = [...OWN_FOLDER_CALLS, ...CARD_CALLS];
const CONFINEMENT: ProcessConfinement = {
  writableRoots: [workspace, shared, extra, linkedExtra],
  excludedFolders: [excluded, linkedExcluded, commaExcluded],
};

async function run(name: string, flavor: AcpFlavor, confinement: ProcessConfinement | null, confined = true) {
  const executable = join(root, name, "bin", "copilot");
  const log = join(root, name, "agent.jsonl");
  await installFakeAgent(executable, "copilot-path-permission", {
    FAKE_LOG: log,
    FAKE_TOOL_CALLS: JSON.stringify(ALL_CALLS),
  });
  const client = new AcpAgentClient({ executable, version: "1.0.129", source: "managed" }, 10_000, {
    provider: "copilot",
    flavor,
    argv: ["--acp"],
    env: {},
    signInMessage: "Sign in to the fake agent.",
    ...(confined ? { confine: (target) => target } : {}),
    ...(confinement ? { confinement } : {}),
  });
  clients.push(client);
  const cards: Run["cards"] = [];
  client.on("request", (request: AppServerRequest) => {
    cards.push({ method: request.method, reason: getString(request.params, "reason") ?? null });
    client.respond(request.id, { decision: "decline" });
  });
  client.start();
  const response = await runCauseEffect(client.request("thread/start", { cwd: workspace }, (value) => value));
  const threadId = getString(getRecord(response, "thread"), "id");
  assert.ok(threadId, "thread/start answers a thread id.");
  const turn = await runTurn(client, threadId, { timeoutMs: 20_000 });
  const outcomes = Object.fromEntries(
    (await readJsonl<{ event: string; text: string; kind: string; outcome: string }>(log))
      .filter((entry) => entry.event === "permission")
      .map((entry) => [`${entry.text}:${entry.kind}`, entry.outcome]),
  );
  return { status: turn.status, error: turn.error, cards, outcomes } satisfies Run;
}

function assertConfinedRun(result: Run, label: string) {
  assert.equal(result.status, "completed", `${label}: the turn completes.`);
  for (const call of OWN_FOLDER_CALLS) {
    if (call.paths !== undefined)
      assert.equal(
        result.outcomes[`${call.toolCallId}:read`],
        "allow_once",
        `${label}: ${call.toolCallId} reads in an agent folder without a card, once.`,
      );
    assert.equal(
      result.outcomes[`${call.toolCallId}:execute`],
      "allow_once",
      `${label}: ${call.toolCallId} runs its command in the sandbox without a card.`,
    );
  }
  for (const call of CARD_CALLS) {
    assert.equal(
      result.outcomes[`${call.toolCallId}:read`],
      "reject_once",
      `${label}: ${call.toolCallId} keeps its card, and the declined card is sent.`,
    );
    assert.equal(
      result.outcomes[`${call.toolCallId}:execute`],
      "allow_once",
      `${label}: ${call.toolCallId} still runs its command in the sandbox without a card.`,
    );
  }
  assert.deepEqual(
    result.cards.map((card) => card.method),
    CARD_CALLS.map(() => "item/permissions/requestApproval"),
    `${label}: only the path requests outside the agent folders, or that cannot be read, show a card.`,
  );
}

try {
  await mkdir(OUT, { recursive: true });
  for (const folder of [
    join(workspace, "docs"),
    join(extra, "docs"),
    shared,
    outside,
    excluded,
    vault,
    dropbox,
    commaSibling,
    commaExcluded,
    twoCommaSibling,
    spacedCommaSibling,
  ])
    await mkdir(folder, { recursive: true });
  await writeFile(join(workspace, "docs", "readme.md"), "hello\n");
  await writeFile(join(extra, "notes.txt"), "hello\n");
  await writeFile(join(shared, "plan.md"), "hello\n");
  await writeFile(join(outside, "notes.txt"), "hello\n");
  await writeFile(join(excluded, "key.txt"), "secret\n");
  await writeFile(join(vault, "key.txt"), "secret\n");
  await writeFile(join(dropbox, "notes.txt"), "hello\n");
  await symlink(outside, join(extra, "link"));
  await symlink(excluded, join(extra, "vault-link"));
  await symlink(vault, linkedExcluded);
  await symlink(dropbox, linkedExtra);
  await symlink(outside, join(extra, "docs", "link"));
  await writeFile(join(commaSibling, "notes.txt"), "hello\n");
  await writeFile(join(twoCommaSibling, "notes.txt"), "hello\n");
  await writeFile(join(spacedCommaSibling, "notes.txt"), "hello\n");
  await writeFile(join(commaExcluded, "key.txt"), "secret\n");

  report.copilot = await run("copilot", COPILOT_ACP_FLAVOR, CONFINEMENT);
  assertConfinedRun(report.copilot, "Copilot");

  report.customCopilot = await run("custom-copilot", customAgentFlavor("copilot"), CONFINEMENT);
  assertConfinedRun(report.customCopilot, "Copilot as a custom agent");

  report.otherCustomAgent = await run("other-custom-agent", customAgentFlavor("other-agent"), CONFINEMENT);
  assert.equal(report.otherCustomAgent.status, "completed", "The turn of another custom agent completes.");
  assert.equal(
    report.otherCustomAgent.cards.length,
    ALL_CALLS.filter((call) => call.paths !== undefined).length,
    "Another custom agent keeps a card for each path request, also in its own folders.",
  );

  report.unconfined = await run("unconfined", COPILOT_ACP_FLAVOR, null, false);
  assert.equal(report.unconfined.status, "completed", "The Full access turn completes.");
  assert.equal(
    report.unconfined.cards.length,
    ALL_CALLS.filter((call) => call.paths !== undefined).length + ALL_CALLS.length,
    "Without Workspace only, each path request and each command keeps its card.",
  );

  report.confinedWithoutRoots = await run("confined-without-roots", COPILOT_ACP_FLAVOR, null);
  assert.equal(report.confinedWithoutRoots.status, "completed", "The confined turn without roots completes.");
  assert.equal(
    report.confinedWithoutRoots.cards.length,
    ALL_CALLS.filter((call) => call.paths !== undefined).length,
    "A confined client that does not know its roots keeps a card for each path request.",
  );

  report.passed = true;
} catch (error) {
  report.failure = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  await stopClients(clients);
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify({ passed: report.passed, failure: report.failure ?? null }, null, 2)}\n`);
}
