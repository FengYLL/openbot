import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentEvent, AgentSummary } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { skillEditsApproval, skillEditsFileList } from "@openbot/team-client/skill-edits-approval";
import { Effect, Result } from "effect";
import { zipSync } from "fflate";
import { AttentionRegistry, type ToolApprovalDecision } from "../src/backend/agent/attention-registry";
import { runLocalSkillTool, type SkillEditsQuestion } from "../src/backend/agent/skill-tools";
import { CodexAppServerClient } from "../src/backend/app-server-client";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { CentralAuthManager } from "../src/main/central-auth-manager";
import { LocalSkillLibrary } from "../src/main/local-skill-library";
import { localSkillTools } from "../src/main/local-skill-tools";
import { createNewAgentSkillsStore } from "../src/main/new-agent-skills-store";
import { SkillMarketplaceService } from "../src/main/skill-marketplace-service";

const AGENT_ID = "agent-7072";
const REFUSED = sourceText("error.skill.replaceModified");

interface Context {
  workspace: string;
  library: LocalSkillLibrary;
  service: SkillMarketplaceService;
  tools: ReturnType<typeof localSkillTools>;
  skillId: string;
  slug: string;
  newAgentSkills: ReturnType<typeof createNewAgentSkillsStore>;
  addAgent: (id: string) => Promise<void>;
  agents: () => AgentSummary[];
}

function skillMarkdown(description: string, body: string): string {
  return `---\nname: Demo Skill\ndescription: ${description}\n---\n\n${body}\n`;
}

async function failure<A, E extends { cause: unknown }>(effect: Effect.Effect<A, E>): Promise<string | null> {
  const result = await Effect.runPromise(Effect.result(effect));
  if (Result.isSuccess(result)) return null;
  const cause = result.failure.cause;
  return cause instanceof Error ? cause.message : String(cause);
}

async function installedState(context: Context): Promise<string> {
  const [skill] = await Effect.runPromise(context.service.listInstalled(AGENT_ID));
  assert.ok(skill, "The agent has the skill.");
  return `${skill.state}@${skill.installedVersion}`;
}

async function writeCopies(context: Context, file: string, text: string): Promise<void> {
  for (const folder of [".agents/skills", ".claude/skills"])
    await writeFile(join(context.workspace, folder, context.slug, file), text);
}

async function reviseFrom(context: Context, expectedRevision: number, sourcePath: string): Promise<string | null> {
  return failure(context.tools.revise({ agentId: AGENT_ID, skillId: context.skillId, expectedRevision, sourcePath }));
}

const report: Array<{ name: string; passed: boolean; result?: Record<string, string | null>; error?: string }> = [];

async function scenario(name: string, run: (context: Context) => Promise<Record<string, string | null>>) {
  const root = await mkdtemp(join(tmpdir(), "openbot-skill-7072-"));
  try {
    const workspace = join(root, "workspace");
    await mkdir(join(workspace, "source"), { recursive: true });
    const agent: AgentSummary = {
      id: AGENT_ID,
      name: "Skill Agent",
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
    const list = [agent];
    const agents = () => list;
    const addAgent = async (id: string) => {
      const workspacePath = join(root, id);
      await mkdir(workspacePath);
      list.push({ ...agent, id, workspacePath });
    };
    const newAgentSkills = createNewAgentSkillsStore(join(root, "new-agent-skills.json"));
    const library = new LocalSkillLibrary(join(root, "library"), agents);
    const auth = new CentralAuthManager({
      apiUrl: "https://example.invalid",
      storagePath: join(root, "auth.json"),
      canPersist: () => false,
      encrypt: (value) => Buffer.from(value),
      decrypt: (value) => value.toString("utf8"),
    });
    const service = new SkillMarketplaceService(
      auth,
      agents,
      () => Effect.void,
      library,
      undefined,
      undefined,
      undefined,
      undefined,
      newAgentSkills,
    );
    const tools = localSkillTools(service);
    await writeFile(join(workspace, "source/SKILL.md"), skillMarkdown("First.", "Revision 1."));
    const created = await Effect.runPromise(tools.create({ agentId: AGENT_ID, sourcePath: "source" }));
    const result = await run({
      workspace,
      library,
      service,
      tools,
      skillId: created.id,
      slug: created.slug,
      newAgentSkills,
      addAgent,
      agents,
    });
    report.push({ name, passed: true, result });
  } catch (error) {
    report.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

await scenario("A Finder file in an installed copy is not a local change", async (context) => {
  await writeFile(join(context.workspace, ".agents/skills", context.slug, ".DS_Store"), "finder");
  const before = await installedState(context);
  assert.equal(before, "installed@1");
  await writeFile(join(context.workspace, "source/SKILL.md"), skillMarkdown("First.", "Revision 2."));
  const revise = await reviseFrom(context, 1, "source");
  assert.equal(revise, null);
  const after = await installedState(context);
  assert.equal(after, "installed@2");
  return { before, revise, after };
});

await scenario("New agents get the newest revision of the chosen skills only", async (context) => {
  const { service, skillId } = context;
  const installed = async (agentId: string) =>
    (await Effect.runPromise(service.listInstalled(agentId)))
      .map((skill) => `${skill.name}@${skill.installedVersion}`)
      .join();
  const addNewAgent = async (id: string) => {
    await context.addAgent(id);
    await Effect.runPromise(service.installForNewAgent(id));
    return installed(id);
  };
  const before = await addNewAgent("agent-before");
  assert.equal(before, "");
  await Effect.runPromise(service.setNewAgentSkill({ skillId: "skill-offline", enabled: true }));
  await Effect.runPromise(service.setNewAgentSkill({ skillId, enabled: true }));
  await writeFile(join(context.workspace, "source/SKILL.md"), skillMarkdown("First.", "Revision 2."));
  await Effect.runPromise(context.library.revise(AGENT_ID, skillId, 1, "source"));
  const on = await addNewAgent("agent-on");
  assert.equal(on, "Demo Skill@2", "A skill that cannot be read does not stop the others.");
  assert.equal(await installed("agent-before"), "", "An agent that was there before does not change.");

  await context.addAgent("agent-pinned");
  await Effect.runPromise(service.installLocal({ agentId: "agent-pinned", skillId, revision: 1 }));
  await Effect.runPromise(service.installForNewAgent("agent-pinned"));
  const pinned = await installed("agent-pinned");
  assert.equal(pinned, "Demo Skill@1", "A skill that the agent came with keeps its revision.");

  await Effect.runPromise(service.setNewAgentSkill({ skillId, enabled: false }));
  const off = await addNewAgent("agent-off");
  assert.equal(off, "");
  assert.equal(await installed("agent-on"), "Demo Skill@2", "Off removes the skill from no agent.");

  await Effect.runPromise(service.setNewAgentSkill({ skillId, enabled: true }));
  await writeFile(
    join(context.workspace, "source/SKILL.md"),
    skillMarkdown("Second.", "Revision 1.").replace("Demo Skill", "Edited Skill"),
  );
  const second = await Effect.runPromise(context.tools.create({ agentId: AGENT_ID, sourcePath: "source" }));
  await Effect.runPromise(service.setNewAgentSkill({ skillId: second.id, enabled: true }));
  const damaged = join(context.workspace, ".agents/skills", second.slug);
  await rm(damaged, { recursive: true });
  await symlink(context.workspace, damaged);
  const partial = await failure(service.deleteLibrarySkills([skillId, second.id]));
  assert.ok(partial, "The second skill cannot be deleted.");
  assert.deepEqual(
    context.newAgentSkills.get().skillIds,
    ["skill-offline", second.id],
    "A deleted skill leaves the choice, also when a later delete fails.",
  );
  return { before, on, pinned, off };
});

await scenario("A stalled account service does not hold up a new agent", async (context) => {
  await context.addAgent("agent-stalled");
  const detail = { ...(await Effect.runPromise(context.library.get(context.skillId))), id: "skill-catalog" };
  const bundle = await Effect.runPromise(context.library.bundle(context.skillId, 1));
  await Effect.runPromise(context.newAgentSkills.set({ skillIds: [detail.id] }));
  const service = new SkillMarketplaceService(
    {
      requestAuthorized: (_path, init, decode) =>
        init?.method === "POST" ? Effect.never : Effect.sync(() => decode(detail)),
      downloadAuthorized: () => Effect.succeed(bundle),
      resolveApiUrl: (value) => value,
    },
    context.agents,
    () => Effect.void,
    context.library,
    undefined,
    undefined,
    undefined,
    undefined,
    context.newAgentSkills,
  );
  const started = Date.now();
  await Effect.runPromise(service.installForNewAgent("agent-stalled"));
  const seconds = Math.round((Date.now() - started) / 1000);
  assert.ok(seconds < 12, `The new agent waited ${seconds} seconds.`);
  const workspace = context.agents().find((agent) => agent.id === "agent-stalled")?.workspacePath ?? "";
  const lock = await readFile(join(workspace, ".openbot/skills-lock.json"), "utf8");
  assert.ok(lock.includes(detail.id), "The skill is installed.");
  return { waited: "under 12 seconds" };
});

await scenario("A late install does not bring back the folder of a deleted agent", async (context) => {
  await context.addAgent("agent-deleted");
  const list = context.agents();
  const index = list.findIndex((agent) => agent.id === "agent-deleted");
  const workspace = list[index]?.workspacePath ?? "";
  const detail = { ...(await Effect.runPromise(context.library.get(context.skillId))), id: "skill-catalog" };
  const bundle = await Effect.runPromise(context.library.bundle(context.skillId, 1));
  await Effect.runPromise(context.newAgentSkills.set({ skillIds: [detail.id] }));
  const service = new SkillMarketplaceService(
    {
      requestAuthorized: (_path, _init, decode) => Effect.sync(() => decode(detail)),
      downloadAuthorized: () =>
        Effect.promise(async () => {
          list.splice(index, 1);
          await rm(workspace, { recursive: true });
          return bundle;
        }),
      resolveApiUrl: (value) => value,
    },
    context.agents,
    () => Effect.void,
    context.library,
    undefined,
    undefined,
    undefined,
    undefined,
    context.newAgentSkills,
  );
  await Effect.runPromise(service.installForNewAgent("agent-deleted"));
  assert.equal(existsSync(workspace), false, "The folder stays deleted.");
  return { folder: "deleted" };
});

await scenario("B A save from the installed copy that quotes the frontmatter installs", async (context) => {
  await writeCopies(context, "SKILL.md", skillMarkdown("Use when: the user asks.", "Revision 1."));
  const revise = await reviseFrom(context, 1, `.agents/skills/${context.slug}`);
  assert.equal(revise, null);
  const after = await installedState(context);
  assert.equal(after, "installed@2");
  return { revise, after };
});

await scenario("C A copy with a newer saved revision than the lock installs", async (context) => {
  await mkdir(join(context.workspace, "other"), { recursive: true });
  await writeFile(join(context.workspace, "other/SKILL.md"), skillMarkdown("First.", "Revision 2."));
  await Effect.runPromise(context.library.revise(AGENT_ID, context.skillId, 1, "other"));
  await writeCopies(context, "SKILL.md", skillMarkdown("First.", "Revision 2."));
  const before = await installedState(context);
  assert.equal(before, "modified@1");
  await writeFile(join(context.workspace, "source/SKILL.md"), skillMarkdown("First.", "Revision 3."));
  const revise = await reviseFrom(context, 2, "source");
  assert.equal(revise, null);
  const after = await installedState(context);
  assert.equal(after, "installed@3");
  return { before, revise, after };
});

await scenario("D An edit that no revision has still refuses, and the user's replace installs", async (context) => {
  await writeCopies(context, "SKILL.md", skillMarkdown("First.", "An edit that is not saved."));
  await writeFile(join(context.workspace, "source/SKILL.md"), skillMarkdown("First.", "Revision 2."));
  const revise = await reviseFrom(context, 1, "source");
  assert.ok(revise?.includes(REFUSED), "The edit stops the install.");
  const retry = await failure(context.tools.install({ agentId: AGENT_ID, skillId: context.skillId, revision: 2 }));
  assert.equal(retry, REFUSED);
  const replace = await failure(
    context.service.install({ agentId: AGENT_ID, skillId: context.skillId, replaceModified: true }),
  );
  assert.equal(replace, null);
  const after = await installedState(context);
  assert.equal(after, "installed@2");
  return { revise, retry, replace, after };
});

await scenario("E A folder that a save leaves out still refuses", async (context) => {
  const folder = join(context.workspace, ".agents/skills", context.slug, "node_modules");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "tool.js"), "export {};\n");
  await writeFile(join(context.workspace, "source/SKILL.md"), skillMarkdown("First.", "Revision 2."));
  const revise = await reviseFrom(context, 1, "source");
  assert.ok(revise?.includes(REFUSED), "The extra folder stops the install.");
  return { revise };
});

await scenario("F A quoted frontmatter with another unsaved edit still refuses", async (context) => {
  await writeCopies(context, "SKILL.md", skillMarkdown("Use when: the user asks.", "An edit that is not saved."));
  await writeFile(join(context.workspace, "source/SKILL.md"), skillMarkdown("Use when: the user asks.", "Revision 1."));
  const revise = await reviseFrom(context, 1, "source");
  assert.ok(revise?.includes(REFUSED), "The edit stops the install.");
  return { revise };
});

await scenario("G Copies at the new revision and at another saved revision install", async (context) => {
  await mkdir(join(context.workspace, "other"), { recursive: true });
  await writeFile(join(context.workspace, "other/SKILL.md"), skillMarkdown("First.", "Revision 2."));
  await Effect.runPromise(context.library.revise(AGENT_ID, context.skillId, 1, "other"));
  const skillFile = (folder: string) => join(context.workspace, folder, context.slug, "SKILL.md");
  await writeFile(skillFile(".claude/skills"), skillMarkdown("First.", "Revision 2."));
  await writeFile(skillFile(".agents/skills"), skillMarkdown("First.", "Revision 3."));
  await writeFile(join(context.workspace, "source/SKILL.md"), skillMarkdown("First.", "Revision 3."));
  const revise = await reviseFrom(context, 2, "source");
  assert.equal(revise, null);
  const after = await installedState(context);
  assert.equal(after, "installed@3");
  return { revise, after };
});

async function writePythonCaches(directory: string, bytecode: string): Promise<void> {
  await mkdir(join(directory, "__pycache__"), { recursive: true });
  await writeFile(join(directory, "__pycache__/helper.cpython-312.pyc"), bytecode);
  await mkdir(join(directory, ".pytest_cache/v/cache"), { recursive: true });
  await writeFile(join(directory, ".pytest_cache/v/cache/lastfailed"), "{}\n");
}

await scenario("H Python cache folders are not a local change, and a save leaves them out", async (context) => {
  for (const folder of [".agents/skills", ".claude/skills"])
    await writePythonCaches(join(context.workspace, folder, context.slug), "bytecode");
  const before = await installedState(context);
  assert.equal(before, "installed@1");
  await writePythonCaches(join(context.workspace, "source"), "bytecode");
  await writeFile(join(context.workspace, "source/SKILL.md"), skillMarkdown("First.", "Revision 2."));
  const revise = await reviseFrom(context, 1, "source");
  assert.equal(revise, null);
  const after = await installedState(context);
  assert.equal(after, "installed@2");
  const files = (await Effect.runPromise(context.library.get(context.skillId))).files.join(",");
  assert.equal(files, "SKILL.md");
  return { before, revise, after, files };
});

await scenario("I Python cache files that an older save kept do not block the next revision", async (context) => {
  const encoder = new TextEncoder();
  const older = zipSync({
    "SKILL.md": encoder.encode(skillMarkdown("First.", "Revision 2.")),
    "__pycache__/helper.cpython-312.pyc": encoder.encode("bytecode"),
  });
  await Effect.runPromise(context.library.reviseFromBundle(context.skillId, 1, older));
  const install = await failure(context.tools.install({ agentId: AGENT_ID, skillId: context.skillId, revision: 2 }));
  assert.equal(install, null);
  await writeCopies(context, "__pycache__/helper.cpython-312.pyc", "bytecode that Python wrote again");
  const before = await installedState(context);
  assert.equal(before, "installed@2");
  await writeFile(join(context.workspace, "source/SKILL.md"), skillMarkdown("First.", "Revision 3."));
  const revise = await reviseFrom(context, 2, "source");
  assert.equal(revise, null);
  const after = await installedState(context);
  assert.equal(after, "installed@3");
  return { install, before, revise, after };
});

await scenario("J An edit next to Python cache folders still refuses", async (context) => {
  for (const folder of [".agents/skills", ".claude/skills"])
    await writePythonCaches(join(context.workspace, folder, context.slug), "bytecode");
  await writeCopies(context, "notes.md", "An edit that is not saved.\n");
  await writeFile(join(context.workspace, "source/SKILL.md"), skillMarkdown("First.", "Revision 2."));
  const revise = await reviseFrom(context, 1, "source");
  assert.ok(revise?.includes(REFUSED), "The edit stops the install.");
  return { revise };
});

await scenario("K An empty runtime folder in an installed copy is not a local change", async (context) => {
  for (const folder of [".agents/skills", ".claude/skills"])
    await mkdir(join(context.workspace, folder, context.slug, ".claude/.cc-writes"), { recursive: true });
  const before = await installedState(context);
  assert.equal(before, "installed@1");
  await writeFile(join(context.workspace, "source/SKILL.md"), skillMarkdown("First.", "Revision 2."));
  const revise = await reviseFrom(context, 1, "source");
  assert.equal(revise, null);
  const after = await installedState(context);
  assert.equal(after, "installed@2");
  return { before, revise, after };
});

await scenario("L A file inside a runtime folder still refuses", async (context) => {
  const folder = join(context.workspace, ".agents/skills", context.slug, ".claude/.cc-writes");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "notes.md"), "An edit that is not saved.\n");
  const before = await installedState(context);
  assert.equal(before, "modified@1");
  await writeFile(join(context.workspace, "source/SKILL.md"), skillMarkdown("First.", "Revision 2."));
  const revise = await reviseFrom(context, 1, "source");
  assert.ok(revise?.includes(REFUSED), "The file stops the install.");
  return { before, revise };
});

async function replaceWithOwnCopy(context: Context, text: string): Promise<string> {
  await Effect.runPromise(context.service.uninstall({ agentId: AGENT_ID, skillId: context.skillId }));
  const ownFile = join(context.workspace, ".claude/skills", context.slug, "SKILL.md");
  await mkdir(dirname(ownFile), { recursive: true });
  await writeFile(ownFile, text);
  return ownFile;
}

await scenario("M An own copy with the same files as the skill installs over it", async (context) => {
  const installedText = await readFile(join(context.workspace, ".claude/skills", context.slug, "SKILL.md"), "utf8");
  await replaceWithOwnCopy(context, installedText);
  const install = await failure(
    context.service.install({ agentId: AGENT_ID, skillId: context.skillId, replaceModified: false }),
  );
  assert.equal(install, null);
  const after = await installedState(context);
  assert.equal(after, "installed@1");
  return { install, after };
});

await scenario("N An own skill with the same name and other files stays and names the skill", async (context) => {
  const ownText = skillMarkdown("First.", "The agent's own skill.");
  const ownFile = await replaceWithOwnCopy(context, ownText);
  const install = await failure(
    context.service.install({ agentId: AGENT_ID, skillId: context.skillId, replaceModified: false }),
  );
  assert.equal(install, sourceText("error.skill.ownSkillExists", { slug: context.slug }));
  const kept = await readFile(ownFile, "utf8");
  assert.equal(kept, ownText);
  return { install, kept: kept === ownText ? "unchanged" : "changed" };
});

async function editAndSaveRevision2(context: Context): Promise<void> {
  await writeCopies(context, "SKILL.md", skillMarkdown("First.", "An edit that is not saved."));
  await writeFile(join(context.workspace, ".agents/skills", context.slug, "notes.md"), "My notes.\n");
  await writeFile(join(context.workspace, "source/SKILL.md"), skillMarkdown("First.", "Revision 2."));
  assert.ok((await reviseFrom(context, 1, "source"))?.includes(REFUSED), "The edit stops the install.");
}

async function callTool(
  context: Context,
  tool: "install_local_skill" | "uninstall_skill",
  answer: ((question: SkillEditsQuestion) => Promise<ToolApprovalDecision>) | null,
) {
  const questions: SkillEditsQuestion[] = [];
  const error = await failure(
    runLocalSkillTool(
      context.tools,
      AGENT_ID,
      tool,
      { skillId: context.skillId, ...(tool === "install_local_skill" ? { revision: 2 } : {}) },
      () => AGENT_ID,
      undefined,
      answer
        ? (question) => {
            questions.push(question);
            return Effect.promise(() => answer(question));
          }
        : undefined,
    ),
  );
  return { questions, error };
}

const editedText = (context: Context) =>
  readFile(join(context.workspace, ".agents/skills", context.slug, "SKILL.md"), "utf8");

await scenario("O The owner's yes on the card replaces the edited skill", async (context) => {
  await editAndSaveRevision2(context);
  const { questions, error } = await callTool(context, "install_local_skill", async () => "accept");
  assert.equal(error, null);
  assert.equal(questions.length, 1);
  assert.deepEqual(questions[0]?.files, ["SKILL.md", "notes.md"]);
  assert.equal(questions[0]?.replaceWith, 2);
  const after = await installedState(context);
  assert.equal(after, "installed@2");
  const again = await callTool(context, "install_local_skill", async () => "decline");
  assert.equal(again.questions.length, 0, "A clean copy needs no card.");
  assert.equal(again.error, null);
  return { after };
});

for (const decision of ["decline", "cancel"] as const)
  await scenario(`P The answer ${decision} keeps the edits`, async (context) => {
    await editAndSaveRevision2(context);
    const install = await callTool(context, "install_local_skill", async () => decision);
    assert.equal(install.questions.length, 1);
    assert.ok(install.error);
    const uninstall = await callTool(context, "uninstall_skill", async () => decision);
    assert.equal(uninstall.questions[0]?.replaceWith, null);
    assert.ok(uninstall.error);
    assert.ok((await editedText(context)).includes("An edit that is not saved."));
    const after = await installedState(context);
    assert.equal(after, "modified@1");
    return { install: install.error, uninstall: uninstall.error, after };
  });

await scenario("Q An edit made while the card is open is not lost", async (context) => {
  await editAndSaveRevision2(context);
  const { error } = await callTool(context, "install_local_skill", async () => {
    await writeCopies(context, "SKILL.md", skillMarkdown("First.", "A second edit, after the card opened."));
    return "accept";
  });
  assert.ok(error?.includes("changed while the card was open"));
  assert.ok((await editedText(context)).includes("A second edit, after the card opened."));
  return { error };
});

await scenario("R Without a person's request there is no card and the edits stay", async (context) => {
  await editAndSaveRevision2(context);
  const install = await callTool(context, "install_local_skill", null);
  const uninstall = await callTool(context, "uninstall_skill", null);
  assert.ok(install.error?.includes("only the owner can discard them"));
  assert.ok(uninstall.error?.includes("only the owner can discard them"));
  const after = await installedState(context);
  assert.equal(after, "modified@1");
  return { install: install.error, after };
});

await scenario("S The owner's yes on the card removes the edited skill", async (context) => {
  await writeCopies(context, "SKILL.md", skillMarkdown("First.", "An edit that is not saved."));
  const { questions, error } = await callTool(context, "uninstall_skill", async () => "accept");
  assert.equal(error, null);
  assert.deepEqual(questions[0]?.files, ["SKILL.md"]);
  assert.equal((await Effect.runPromise(context.service.listInstalled(AGENT_ID))).length, 0);
  return { error };
});

await scenario("T A copy that is a saved revision is not in the list of edits", async (context) => {
  await editAndSaveRevision2(context);
  await writeFile(
    join(context.workspace, ".claude/skills", context.slug, "SKILL.md"),
    skillMarkdown("First.", "Revision 2."),
  );
  await writeFile(
    join(context.workspace, ".agents/skills", context.slug, "SKILL.md"),
    skillMarkdown("First.", "Revision 1."),
  );
  const { questions } = await callTool(context, "install_local_skill", async () => "decline");
  assert.deepEqual(questions[0]?.files, ["notes.md"]);
  return { files: questions[0]?.files.join(",") ?? null };
});

await scenario("U Clients read the skill, version and files from the card text", async () => {
  const card = (reason: string) =>
    skillEditsApproval({ kind: "permissions", command: null, permissions: null, reason });
  const files = ["SKILL.md", "a.md", "b.md", "c.md", "d.md"];
  const replace = sourceText("status.agent.skillReplaceEdits", {
    skill: "Weekly report (Nova)",
    version: 4,
    files: skillEditsFileList(files),
  });
  assert.deepEqual(card(replace), {
    skill: "Weekly report (Nova)",
    files: ["SKILL.md", "a.md", "b.md (+2)"],
    replaceWith: "4",
  });
  const remove = sourceText("status.agent.skillRemoveEdits", { skill: "Weekly report", files: "SKILL.md" });
  assert.deepEqual(card(remove), { skill: "Weekly report", files: ["SKILL.md"], replaceWith: null });
  assert.equal(card(sourceText("status.agent.commitCoAuthorOff")), null);
  return { replace, remove };
});

const THREAD_ID = "thread-7072";

async function waitForCard(shown: () => boolean): Promise<"card"> {
  while (!shown()) await new Promise((next) => setImmediate(next));
  return "card";
}

function ownerCards(context: Context) {
  const cards: AgentEvent[] = [];
  const registry = new AttentionRegistry({
    conversation: {
      agentForThread: () => AGENT_ID,
      publicThreadId: (_agentId, threadId) => threadId,
      ensureSnapshot: () => ({
        agentId: AGENT_ID,
        threadId: THREAD_ID,
        activeTurnId: "turn",
        revision: 0,
        messages: [],
      }),
      emitConversation: () => {},
    },
    browser: {
      listTabs: () => [],
      toolCanUseTab: () => false,
      beginTakeover: () => Effect.succeed(false),
      endTakeover: () => {},
    },
    hostedSites: { prepareApproval: () => Effect.succeed(null), resolveApproval: () => Effect.void },
    routines: { markNeedsAttention: () => {}, markRunningForTurn: () => {}, runsTurn: () => false },
    emit: (event) => cards.push(event),
    emitError: () => {},
    emitRuntimeSnapshot: () => {},
  });
  const client = new CodexAppServerClient("/nonexistent/codex");
  const args = { skillId: context.skillId, revision: 2 };
  const call = (requestId: string, answerBeforeMs: number) =>
    failure(
      runLocalSkillTool(
        context.tools,
        AGENT_ID,
        "install_local_skill",
        args,
        () => AGENT_ID,
        undefined,
        ({ files, fingerprint }) =>
          registry.awaitToolApproval(
            client,
            {
              id: requestId,
              method: "item/tool/call",
              params: {
                threadId: THREAD_ID,
                turnId: "turn",
                callId: requestId,
                namespace: "openbot",
                tool: "install_local_skill",
                arguments: args,
              },
              answerBeforeMs,
            },
            {
              requestId,
              agentId: AGENT_ID,
              threadId: THREAD_ID,
              turnId: "turn",
              kind: "permissions",
              command: null,
              cwd: null,
              reason: files.join(", "),
              grantRoot: null,
              permissions: null,
            },
            { ownerOnly: true, callAgain: true, subject: fingerprint },
          ),
      ),
    );
  const shown = () => cards.flatMap((event) => (event.type === "approval" ? [event.approval.requestId] : []));
  const answer = (requestId: string, decision: "accept" | "decline") =>
    runCauseEffect(registry.respondToApproval({ requestId, decision }));
  return { registry, call, shown, answer };
}

await scenario("V A later edit needs a new card when the first call ended before the answer", async (context) => {
  await editAndSaveRevision2(context);
  const { registry, call, shown, answer } = ownerCards(context);
  await call("first", 1);
  assert.ok(registry.takeOwnerCardHandOver("first"), "The card outlives the first call.");
  await writeCopies(context, "SKILL.md", skillMarkdown("First.", "A later edit that the owner did not see."));
  await answer("first", "accept");
  const second = call("second", 60_000);
  const settled = await Promise.race([second.then(() => "ended"), waitForCard(() => shown().includes("second"))]);
  assert.equal(settled, "card", "The old answer does not cover the later edit.");
  await answer("second", "decline");
  assert.ok((await second)?.includes("Keep my edits"));
  assert.ok((await editedText(context)).includes("A later edit that the owner did not see."));
  return { cards: shown().join(",") };
});

await scenario("W The same edits use the answer that came after the first call ended", async (context) => {
  await editAndSaveRevision2(context);
  const { call, shown, answer } = ownerCards(context);
  await call("first", 1);
  await answer("first", "accept");
  const error = await call("second", 60_000);
  assert.equal(error, null);
  assert.deepEqual(shown(), ["first"]);
  const after = await installedState(context);
  assert.equal(after, "installed@2");
  return { after };
});

await mkdir(".openbot-build", { recursive: true });
await writeFile(".openbot-build/skill-install-local-changes-e2e.json", `${JSON.stringify(report, null, 2)}\n`);
if (report.some((entry) => !entry.passed)) process.exitCode = 1;
