import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentSummary, InstalledSkill } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { CentralAuthManager } from "../src/main/central-auth-manager";
import { LocalSkillLibrary } from "../src/main/local-skill-library";
import { localSkillTools } from "../src/main/local-skill-tools";
import { SkillMarketplaceService } from "../src/main/skill-marketplace-service";

const OUT = resolve(import.meta.dirname, "../.openbot-build/skill-picker-home-repair-e2e");
const CHILD_FLAG = "OPENBOT_SKILL_PICKER_HOME_CHILD";
const AGENT_ID = "agent-34559";

interface PickerView {
  state: string;
  pickable: string[];
  hiddenAgentCopy: boolean;
}

interface Report {
  passed: boolean;
  checks: Record<string, PickerView | string>;
  error?: string;
}

const pickable = (skill: InstalledSkill) =>
  skill.state !== "needs-repair" && skill.enabled !== false && skill.problem === undefined;

async function runInPrivateHome(): Promise<never> {
  const home = await realpath(await mkdtemp(join(tmpdir(), "openbot-picker-home-")));
  try {
    const child = spawnSync(process.execPath, [import.meta.filename], {
      env: { ...process.env, HOME: home, USERPROFILE: home, [CHILD_FLAG]: "1" },
      stdio: "inherit",
    });
    process.exit(child.status ?? 1);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

if (process.env[CHILD_FLAG] !== "1") await runInPrivateHome();

const report: Report = { passed: false, checks: {} };
const root = await mkdtemp(join(tmpdir(), "openbot-picker-34559-"));
try {
  assert.equal(homedir(), process.env.HOME, "The check runs with a private home folder.");
  const workspace = join(root, "workspace");
  await mkdir(join(workspace, "source"), { recursive: true });
  const agent: AgentSummary = {
    id: AGENT_ID,
    name: "Picker Agent",
    title: "",
    description: "",
    notifications: false,
    provider: "codex",
    model: "gpt-5",
    reasoningEffort: "medium",
    threadId: null,
    workspacePath: workspace,
    preview: "",
    updatedAt: null,
    avatarSeed: AGENT_ID,
    avatarHue: null,
    avatarUrl: null,
  };
  const agents = () => [agent];
  const library = new LocalSkillLibrary(join(root, "library"), agents);
  const auth = new CentralAuthManager({
    apiUrl: "https://example.invalid",
    storagePath: join(root, "auth.json"),
    canPersist: () => false,
    encrypt: (value) => Buffer.from(value),
    decrypt: (value) => value.toString("utf8"),
  });
  const service = new SkillMarketplaceService(auth, agents, () => Effect.void, library);
  const tools = localSkillTools(service);
  await writeFile(
    join(workspace, "source", "SKILL.md"),
    "---\nname: Picker Skill\ndescription: The agent copy.\n---\n\nSay agent.\n",
  );
  const created = await Effect.runPromise(tools.create({ agentId: AGENT_ID, sourcePath: "source" }));
  const homeId = `home:${created.slug}`;
  const homeCopy = join(homedir(), ".agents", "skills", created.slug);
  await mkdir(homeCopy, { recursive: true });
  await writeFile(
    join(homeCopy, "SKILL.md"),
    `---\nname: ${created.slug}\ndescription: The home copy.\n---\n\nSay home.\n`,
  );

  const view = async (problems: boolean): Promise<PickerView> => {
    const [agentCopy] = (await Effect.runPromise(service.listInstalled(AGENT_ID))).filter(
      (skill) => skill.skillId === created.id,
    );
    assert.ok(agentCopy, "The agent has its copy of the skill.");
    const listed = await Effect.runPromise(service.listInstalledForChatTags(AGENT_ID, { problems }));
    const sameName = listed.filter((skill) => skill.slug === created.slug);
    return {
      state: `${agentCopy.state}${agentCopy.enabled === false ? ":disabled" : ""}`,
      pickable: sameName.filter(pickable).map((skill) => skill.skillId),
      hiddenAgentCopy: sameName.some((skill) => skill.skillId === created.id && !pickable(skill)),
    };
  };
  const both = async (name: string): Promise<PickerView> => {
    const older = await view(false);
    const current = await view(true);
    assert.deepEqual(current, older, `${name}: clients with and without skill problems see the same list.`);
    report.checks[name] = current;
    return current;
  };

  const healthy = await both("healthy agent copy");
  assert.equal(healthy.state, "installed");
  assert.deepEqual(healthy.pickable, [created.id], "A healthy agent copy wins over the home copy.");

  const agentsCopy = join(workspace, ".agents", "skills", created.slug);
  const claudeCopy = join(workspace, ".claude", "skills", created.slug);
  await rm(claudeCopy, { recursive: true, force: true });
  const damaged = await both("agent copy needs repair");
  assert.equal(damaged.state, "needs-repair");
  assert.deepEqual(damaged.pickable, [homeId], "The home copy can be picked while the agent copy needs repair.");

  await cp(agentsCopy, claudeCopy, { recursive: true });
  const repaired = await both("agent copy repaired");
  assert.equal(repaired.state, "installed");
  assert.deepEqual(repaired.pickable, [created.id], "After the repair, the agent copy wins again.");

  await writeFile(join(agentsCopy, "notes.txt"), "A local change.\n");
  const modified = await both("agent copy modified");
  assert.equal(modified.state, "modified");
  assert.deepEqual(modified.pickable, [created.id], "A modified agent copy still wins over the home copy.");
  await rm(join(agentsCopy, "notes.txt"));

  await Effect.runPromise(service.setEnabled({ agentId: AGENT_ID, skillId: created.id, enabled: false }));
  const disabled = await both("agent copy disabled");
  assert.equal(disabled.state, "installed:disabled");
  assert.deepEqual(disabled.pickable, [homeId], "A disabled agent copy leaves the home copy, as before.");

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  await rm(root, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exit(report.passed ? 0 : 1);
