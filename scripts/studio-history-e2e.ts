import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { link, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { STUDIO_VERSIONS_PAGE, type StudioHistoryInput } from "@openbot/contracts/game-studio";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { type AgentSummary, DEFAULT_AGENT_DEFAULTS, OPENBOT_COMMIT_TRAILER } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Fiber } from "effect";
import { developerInstructionParts } from "../src/backend/agent/developer-instructions";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { OPENBOT_TOOL_DEFINITIONS } from "../src/backend/openbot-tools";
import { StorageUsageScanner } from "../src/backend/storage-usage";
import { GameEngine } from "../src/main/game-engine";
import { gameEngineTarget } from "../src/main/game-engine-files";
import { GAME_STUDIO_PROMPT } from "../src/renderer/src/features/game-studio/game-studio-prompt";

const out = resolve(import.meta.dirname, "../.openbot-build/studio-history-e2e");
await mkdir(out, { recursive: true });
const root = await mkdtemp(join(out, "run-"));
const data = join(root, "profile");
const home = join(root, "home");
const disk = join(root, "disk");
await mkdir(disk);
await symlink(disk, data);
await mkdir(home);
const checks: string[] = [];
let commitCoAuthor = true;
const database = new OpenBotDatabase(data);
const createStore = () => new AgentStore(data, home, database, () => ({ ...DEFAULT_AGENT_DEFAULTS, commitCoAuthor }));
let store = createStore();
const create = (description: string) =>
  runCauseEffect(store.createAgent({ name: "Test", description, avatarSeed: "game", avatarHue: null }));
const history = (agent: AgentSummary) => join(data, "app-studio-history", `${agent.id}.git`);
const git = (agent: AgentSummary, ...args: string[]) =>
  execFileSync("git", ["--git-dir", history(agent), ...args], { encoding: "utf8" }).trim();
const interruptRestore = async (agent: AgentSummary, target: string, parent: string) => {
  const restored = git(
    agent,
    ...["-c", "user.name=Studio", "-c", "user.email=studio@localhost", "commit-tree"],
    ...[git(agent, "rev-parse", `${target}^{tree}`), "-p", parent, "-m", "Interrupted restore"],
  );
  await writeFile(join(history(agent), "pending-restore"), [parent, restored].join("\n"));
};
const count = (agent: AgentSummary) => Number(git(agent, "rev-list", "--count", "HEAD"));
const files = (agent: AgentSummary) => git(agent, "ls-tree", "-r", "--name-only", "HEAD").split("\n");
const save = (agent: AgentSummary, when: "before" | "after" = "after") =>
  Effect.runPromise(store.studioHistory.save(agent.id, when));
const versions = (
  agent: AgentSummary,
  input:
    | Omit<Extract<StudioHistoryInput, { kind: "list" }>, "agentId">
    | Omit<Extract<StudioHistoryInput, { kind: "preview" }>, "agentId">
    | Omit<Extract<StudioHistoryInput, { kind: "restore" }>, "agentId">,
  access = { canRestore: true, busy: false },
) =>
  Effect.runPromise(
    store.studioHistory.history({ ...input, agentId: agent.id }, { ...access, busy: () => access.busy }),
  );
const list = async (agent: AgentSummary) => {
  const result = await versions(agent, { kind: "list" });
  assert.equal(result.kind, "versions");
  return result.items;
};
const previous = (agent: AgentSummary, input: unknown = {}) =>
  Effect.runPromise(store.studioHistory.previousFile(agent.id, "test-turn", input));
async function reference(agent: AgentSummary, input?: unknown) {
  const result = await previous(agent, input);
  assert.equal(result.success, true);
  const item = result.contentItems[0];
  assert.ok(item);
  const { temporaryCopy } = JSON.parse(item.text);
  assert.match(temporaryCopy, /^\.studio-reference-[a-f0-9-]+\.[a-z]+$/u);
  return join(agent.workspacePath, temporaryCopy);
}
async function put(agent: AgentSummary, path: string, value: string | Buffer) {
  const full = join(agent.workspacePath, path);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, value);
}

try {
  await runCauseEffect(store.initialize());
  const web = await create(GAME_STUDIO_PROMPT);
  const secondGame = await create(GAME_STUDIO_PROMPT);
  const legacy = await create("You are Game Studio. Help a beginner make one small, playable game.");
  const ordinary = await create("Help with work.");
  assert.ok(OPENBOT_TOOL_DEFINITIONS.some((tool) => tool.name === "previous_game_file"));
  for (const agent of [web, secondGame, legacy, ordinary]) {
    assert.ok(agent.description.length <= INPUT_LIMITS.agentDescription);
    for (const agentContextInTurns of [true, false]) {
      const parts = developerInstructionParts(
        agent,
        store.sharedRoot,
        [],
        store.automationRoot,
        store.agentDefaults(),
        {
          agentContextInTurns,
        },
      );
      const prompt = agentContextInTurns ? parts.agentContext.join("\n") : parts.instructions;
      assert.equal(prompt.includes("never written code"), agent !== ordinary);
      assert.equal(prompt.includes("Files from the person"), agent !== ordinary);
      assert.equal(prompt.includes("one short question"), agent !== ordinary);
      assert.equal(prompt.includes("Leave Git"), agent !== ordinary);
      assert.equal(prompt.includes("openbot.playtest_game"), agent !== ordinary);
      assert.equal(prompt.includes("openbot.previous_game_file"), agent !== ordinary);
      assert.equal(parts.instructions.includes("Attach files you created"), agent === ordinary);
      assert.equal(prompt.includes(OPENBOT_COMMIT_TRAILER), agent === ordinary);
    }
  }
  await put(ordinary, "index.html", "An unrelated page");
  await save(ordinary);
  assert.equal(existsSync(history(ordinary)), false);
  await save(web, "before");
  await save(web);
  assert.equal(existsSync(history(web)), false);
  checks.push("Studio instructions for new and existing games, normal chat unchanged, empty project skipped");

  await put(web, "index.html", "<button>Jump</button>");
  await put(web, "art/star.png", Buffer.from([0, 4, 240, 1]));
  await put(web, "art/.gitignore", "skip.png\n");
  await put(web, ".gitignore", "local/\nnotes.json\n");
  for (const name of [
    "art/skip.png",
    "local/hero.js",
    "notes.json",
    "AGENTS.md",
    ".env",
    ".env.local",
    "credentials.json",
    "Config/DefaultCrypto.ini",
    "google-services.json",
    "apiKey.json",
    "config/api-key.json",
    "downloads/other.png",
    ".agents/skills/test/data.json",
    "node_modules/dist.js",
    "dist/index.html",
    "blocked/personal.png",
  ])
    await put(web, name, "Must stay out of the saved game");
  await runCauseEffect(store.updateAgent({ agentId: web.id, excludedFolders: [join(web.workspacePath, "blocked")] }));
  const outside = join(root, "outside.json");
  await writeFile(outside, "Outside");
  await link(outside, join(web.workspacePath, "linked.json"));
  if (process.platform !== "win32") {
    await symlink(outside, join(web.workspacePath, "alias.json"));
    await symlink(root, join(web.workspacePath, "loop"));
  }
  const path = process.env.PATH;
  try {
    process.env.PATH = "";
    await save(web);
  } finally {
    process.env.PATH = path;
  }
  assert.equal(existsSync(join(web.workspacePath, ".git")), false);
  assert.equal(count(web), 1);
  assert.deepEqual(files(web), ["art/star.png", "index.html"]);
  assert.ok(git(web, "log", "-1", "--format=%B").endsWith(OPENBOT_COMMIT_TRAILER));
  assert.equal(git(web, "remote"), "");
  await put(web, "dist/index.html", "A new build");
  await save(web);
  assert.equal(count(web), 1);
  checks.push(
    "Offline save without Git on PATH, no nested repository, ignored and linked files skipped, no duplicates",
  );

  commitCoAuthor = false;
  await rm(join(web.workspacePath, "art/star.png"));
  await put(web, "index.html", "<button>Fly</button>");
  await Promise.all([save(web), save(web), save(web, "before")]);
  assert.equal(count(web), 2);
  assert.deepEqual(files(web), ["index.html"]);
  assert.equal(git(web, "show", "HEAD:index.html"), "<button>Fly</button>");
  assert.equal(git(web, "show", "HEAD~1:index.html"), "<button>Jump</button>");
  assert.equal(git(web, "log", "-1", "--format=%B").includes(OPENBOT_COMMIT_TRAILER), false);
  checks.push("Ordered saves, recoverable earlier files, edits and removals, author preference");

  const copy = await reference(web);
  const oldArt = await reference(web, { file: "art/star.png" });
  assert.equal(await readFile(copy, "utf8"), "<button>Jump</button>");
  assert.deepEqual(await readFile(oldArt), Buffer.from([0, 4, 240, 1]));
  assert.equal(await readFile(join(web.workspacePath, "index.html"), "utf8"), "<button>Fly</button>");
  await save(web);
  assert.equal(count(web), 2);
  assert.equal((await previous(ordinary)).success, false);
  for (const args of [
    { file: "../outside.json" },
    { file: ".git/config" },
    { file: "index.html", agentId: legacy.id },
    { file: "/etc/passwd" },
    { versionsBack: 10 },
    { versionsBack: -1 },
    { versionsBack: 1.5 },
  ])
    assert.equal((await previous(web, args)).success, false);
  await put(web, "art/.gitignore", "*.png");
  assert.equal((await previous(web, { file: "art/star.png" })).success, false);
  await Effect.runPromise(store.studioHistory.finishTurn(ordinary.id, "test-turn"));
  assert.equal(existsSync(copy), true);
  const oldCopy = `.studio-reference-${randomUUID()}.html`;
  const ownFile = ".studio-reference-notes.html";
  for (const name of [oldCopy, ownFile]) await put(web, name, "Left by a stopped app");
  await save(web);
  assert.equal(existsSync(join(web.workspacePath, oldCopy)), true);
  await save(web, "before");
  assert.equal(existsSync(join(web.workspacePath, oldCopy)), false);
  assert.equal(existsSync(join(web.workspacePath, ownFile)), true);
  assert.equal(existsSync(copy), true);
  assert.equal(existsSync(oldArt), true);
  await rm(join(web.workspacePath, ownFile));
  checks.push("The next request removes a copy that a stopped app left. Copies in use and other files stay.");
  await Effect.runPromise(store.studioHistory.finishTurn(web.id, "test-turn"));
  assert.equal(existsSync(copy), false);
  assert.equal(existsSync(oldArt), false);
  const reading = Effect.runFork(store.studioHistory.previousFile(web.id, "cancel", {}));
  await Effect.runPromise(Fiber.interrupt(reading));
  await Effect.runPromise(store.studioHistory.finishTurn(web.id, "cancel"));
  assert.equal(
    (await readdir(web.workspacePath)).some((name) => name.startsWith(".studio-reference-")),
    false,
  );
  checks.push(
    "Earlier code and art available on request, no overwrite, project access and current ignore rules enforced, copies removed",
  );

  if (process.platform !== "win32") {
    const linked = await create(GAME_STUDIO_PROMPT);
    await rename(linked.workspacePath, `${linked.workspacePath}.original`);
    await symlink(web.workspacePath, linked.workspacePath);
    await save(linked, "before");
    await save(linked);
    assert.equal(existsSync(history(linked)), false);
    await rm(linked.workspacePath);
    await rename(`${linked.workspacePath}.original`, linked.workspacePath);
    checks.push("A project cannot save files from a linked workspace.");
  }

  await put(legacy, "index.html", "Old game");
  execFileSync("git", ["init", "--quiet", "-b", "mine", legacy.workspacePath]);
  execFileSync("git", ["-C", legacy.workspacePath, "add", "index.html"]);
  const index = join(legacy.workspacePath, ".git", "index");
  const staged = await readFile(index);
  await save(legacy, "before");
  await put(legacy, "index.html", "New game");
  await save(legacy);
  assert.deepEqual(await readFile(index), staged);
  assert.equal(await readFile(join(legacy.workspacePath, ".git/HEAD"), "utf8"), "ref: refs/heads/mine\n");
  assert.equal(git(legacy, "show", "HEAD~1:index.html"), "Old game");
  assert.equal(git(legacy, "show", "HEAD:index.html"), "New game");
  checks.push("Existing game saved before first edit, existing Git branch and staged changes preserved");

  const gameFiles = ["art/fox.png", "index.html", "levels/one.json", "levels/two.json"];
  for (const name of [...gameFiles, "dist/index.html", "node_modules/engine.js"])
    await put(secondGame, name, "Game data");
  await save(secondGame);
  assert.deepEqual(files(secondGame), gameFiles);
  store = createStore();
  await runCauseEffect(store.initialize());
  await save(secondGame, "before");
  assert.equal(count(secondGame), 1);
  await put(secondGame, "levels/one.json", "Second version");
  await save(secondGame);
  assert.equal(count(secondGame), 2);
  const level = await reference(secondGame, { file: "levels/one.json" });
  assert.equal(await readFile(level, "utf8"), "Game data");
  await Effect.runPromise(store.studioHistory.finishTurn(secondGame.id, "test-turn"));
  assert.equal(existsSync(level), false);
  await runCauseEffect(
    store.updateAgent({ agentId: secondGame.id, excludedFolders: [join(secondGame.workspacePath, "art")] }),
  );
  assert.equal((await previous(secondGame, { file: "art/fox.png" })).success, false);
  assert.equal(git(web, "show", "HEAD:index.html"), "<button>Fly</button>");
  checks.push("Separate games keep separate levels and art, build output excluded, history continues after reload");

  const directory = history(web);
  const held = `${directory}.held`;
  await rename(directory, held);
  await writeFile(directory, "Do not overwrite");
  await put(web, "index.html", "<button>Swim</button>");
  await save(web);
  assert.equal(await readFile(directory, "utf8"), "Do not overwrite");
  assert.equal(await readFile(join(web.workspacePath, "index.html"), "utf8"), "<button>Swim</button>");
  await rm(directory);
  await rename(held, directory);
  await save(web, "before");
  assert.equal(git(web, "show", "HEAD:index.html"), "<button>Swim</button>");
  assert.equal(count(web), 3);
  for (const agent of [web, legacy, secondGame]) assert.equal(git(agent, "fsck", "--strict"), "");
  checks.push("Failed save leaves the game and repository intact, recovery on next request, Git integrity verified");

  const before = git(legacy, "rev-parse", "HEAD");
  await rm(join(history(legacy), "HEAD"));
  await save(legacy);
  assert.equal(git(legacy, "rev-parse", "HEAD"), before);
  checks.push("Interrupted repository setup recovers without rewriting the existing branch.");
  for (let i = 0; i < 128; i++) await put(legacy, `levels/room-${i}.json`, JSON.stringify({ room: i }));
  const objects = join(history(legacy), "objects");
  const objectCount = () => readdirSync(objects, { recursive: true }).length;
  const objectsBefore = objectCount();
  let ended = false;
  const running = Effect.runFork(store.studioHistory.save(legacy.id, "after"));
  void Effect.runPromise(Fiber.await(running)).then(() => {
    ended = true;
  });
  while (objectCount() === objectsBefore) {
    if (ended) throw new Error("No intermediate write detected.");
    await setImmediate();
  }
  await Effect.runPromise(Fiber.interrupt(running));
  assert.equal(git(legacy, "rev-parse", "HEAD"), before);
  await save(legacy);
  assert.equal(count(legacy), 3);
  assert.equal(git(legacy, "show", "HEAD:levels/room-127.json"), '{"room":127}');
  const leftovers = (await readdir(history(legacy), { recursive: true })).filter((name) => name.endsWith(".tmp"));
  assert.deepEqual(leftovers, []);
  assert.equal(git(legacy, "fsck", "--strict", "--no-dangling"), "");
  checks.push("Interrupted worker preserves the prior version. Retry produces a complete Git tree.");

  const project = await create(GAME_STUDIO_PROMPT);
  assert.deepEqual(await list(project), []);
  assert.equal((await versions(ordinary, { kind: "list" })).kind, "unavailable");
  await put(project, "index.html", "<button>Run</button>");
  await put(project, "art/star.png", Buffer.from([1, 0, 131]));
  await put(project, "AGENTS.md", "Keep these instructions");
  await put(project, ".env", "Private settings");
  assert.equal((await list(project)).length, 1);
  await put(project, "index.html", "<button>Dance</button>");
  await rm(join(project.workspacePath, "art/star.png"));
  await put(project, "levels/lake.json", "Lake");
  const playNames = ["secret_door.gd", "levels/password_gate.tscn", "art/secret key.webp"];
  const privateNames = ["secrets.json", "api_key.gd", "credentials.tres"];
  for (const name of [...playNames, ...privateNames]) await put(project, name, "Game");
  await Effect.runPromise(store.studioHistory.save(project.id, "after", "request-2"));
  const saved = files(project);
  for (const name of playNames)
    assert.ok(
      saved.some((file) => file.includes(name)),
      name,
    );
  for (const name of privateNames) assert.ok(!saved.some((file) => file.includes(name)), name);
  checks.push("Game files such as secret_door.gd are saved. Files with keys and passwords are not.");
  const [newGame, oldGame] = await list(project);
  assert.ok(newGame && oldGame);
  assert.equal(newGame.messageId, "request-2");
  assert.equal(newGame.number, 2);
  assert.equal(oldGame.number, 1);
  assert.ok(oldGame.savedAt > 0);
  assert.deepEqual(await versions(project, { kind: "preview", version: oldGame.id }), {
    kind: "web",
    html: "<button>Run</button>",
  });
  assert.equal((await versions(legacy, { kind: "preview", version: oldGame.id })).kind, "unavailable");
  assert.equal((await versions(project, { kind: "list", before: git(legacy, "rev-parse", "HEAD") })).kind, "changed");
  const restore = { kind: "restore", version: oldGame.id, current: newGame.id } as const;
  const readOnly = { canRestore: false, busy: false };
  const permission = await versions(project, { kind: "list" }, readOnly);
  assert.ok(permission.kind === "versions" && !permission.canRestore);
  assert.equal((await versions(project, restore, readOnly)).kind, "unavailable");
  assert.equal((await versions(project, restore, { canRestore: true, busy: true })).kind, "busy");
  assert.equal(
    (await versions(project, { ...restore, version: git(legacy, "rev-parse", "HEAD") })).kind,
    "unavailable",
  );
  assert.equal((await versions(project, { ...restore, current: "0".repeat(40) })).kind, "changed");
  assert.equal(await readFile(join(project.workspacePath, "index.html"), "utf8"), "<button>Dance</button>");
  checks.push(
    "Current and older games, request labels, private preview, project access, busy and stale restore guards",
  );

  const restored = await versions(project, restore);
  assert.equal(restored.kind, "restored");
  assert.equal(restored.previous, newGame.id);
  assert.equal(await readFile(join(project.workspacePath, "index.html"), "utf8"), "<button>Run</button>");
  assert.deepEqual(await readFile(join(project.workspacePath, "art/star.png")), Buffer.from([1, 0, 131]));
  assert.equal(existsSync(join(project.workspacePath, "levels/lake.json")), false);
  assert.equal(await readFile(join(project.workspacePath, "AGENTS.md"), "utf8"), "Keep these instructions");
  assert.equal(await readFile(join(project.workspacePath, ".env"), "utf8"), "Private settings");
  assert.equal((await list(project))[0]?.restoredFrom, 1);
  const undo = await versions(project, { kind: "restore", version: restored.previous, current: restored.version });
  assert.equal(undo.kind, "restored");
  assert.equal(git(project, "rev-parse", "HEAD"), undo.version);
  assert.equal(await readFile(join(project.workspacePath, "levels/lake.json"), "utf8"), "Lake");
  assert.equal(existsSync(join(project.workspacePath, "art/star.png")), false);
  assert.equal((await list(project))[0]?.restoredFrom, 2);
  assert.equal(count(project), 4);
  checks.push("A linked data folder keeps saves and restores working.");
  checks.push("Restore and Undo create new versions, recreate old art, remove newer files and keep private files");

  await put(project, "index.html", "A change from someone else");
  assert.equal((await versions(project, { ...restore, current: undo.version })).kind, "changed");
  assert.equal(git(project, "show", "HEAD:index.html"), "A change from someone else");
  const latest = git(project, "rev-parse", "HEAD");
  await put(project, "art/.gitignore", "*.png");
  assert.equal((await versions(project, { ...restore, current: latest })).kind, "unavailable");
  assert.equal(git(project, "rev-parse", "HEAD"), latest);
  await rm(join(project.workspacePath, "art/.gitignore"));
  if (process.platform !== "win32") {
    await symlink(outside, join(project.workspacePath, "art/star.png"));
    assert.equal((await versions(project, { ...restore, current: latest })).kind, "unavailable");
    assert.equal(await readFile(outside, "utf8"), "Outside");
    await rm(join(project.workspacePath, "art/star.png"));
  }
  assert.equal(await readFile(join(project.workspacePath, "index.html"), "utf8"), "A change from someone else");
  checks.push("Other changes are saved first. Later exclusions and links prevent an unsafe restore.");

  await interruptRestore(project, oldGame.id, latest);
  await put(project, "index.html", "<button>Run</button>");
  await rm(join(project.workspacePath, "levels/lake.json"));
  store = createStore();
  await runCauseEffect(store.initialize());
  assert.equal((await list(project))[0]?.id, latest);
  assert.equal(await readFile(join(project.workspacePath, "index.html"), "utf8"), "A change from someone else");
  assert.equal(await readFile(join(project.workspacePath, "levels/lake.json"), "utf8"), "Lake");
  assert.equal(existsSync(join(history(project), "pending-restore")), false);
  assert.equal(git(project, "fsck", "--strict", "--no-dangling"), "");
  checks.push("After an interrupted restore, a new host restores all earlier files and keeps the original version");

  const outsideEdit = await create(GAME_STUDIO_PROMPT);
  await put(outsideEdit, "index.html", "Morning");
  await save(outsideEdit);
  await put(outsideEdit, "index.html", "Midday");
  await save(outsideEdit, "before");
  await put(outsideEdit, "index.html", "Evening");
  await Effect.runPromise(store.studioHistory.save(outsideEdit.id, "after", "evening"));
  await save(outsideEdit, "before");
  assert.equal(count(outsideEdit), 3);
  assert.equal(git(outsideEdit, "show", "HEAD~1:index.html"), "Midday");
  const [evening, midday] = await list(outsideEdit);
  assert.ok(evening && midday);
  assert.equal(evening.messageId, "evening");
  assert.equal(midday.messageId, undefined);
  const external = await versions(outsideEdit, { kind: "restore", version: midday.id, current: evening.id });
  assert.equal(external.kind, "restored");
  assert.equal(await readFile(join(outsideEdit.workspacePath, "index.html"), "utf8"), "Midday");
  checks.push("A change saved outside App Studio between requests has its own version and can be restored.");

  const longGame = await create(GAME_STUDIO_PROMPT);
  for (let n = 1; n <= STUDIO_VERSIONS_PAGE + 1; n++) {
    await put(longGame, "index.html", `Stage ${n}`);
    await save(longGame);
  }
  const firstPage = await versions(longGame, { kind: "list" });
  assert.ok(firstPage.kind === "versions" && firstPage.older);
  assert.equal(firstPage.items.length, STUDIO_VERSIONS_PAGE);
  const last = firstPage.items.at(-1);
  assert.equal(last?.number, 2);
  assert.ok(last);
  const secondPage = await versions(longGame, { kind: "list", before: last.id });
  assert.ok(secondPage.kind === "versions" && !secondPage.older);
  assert.equal(secondPage.items.length, 1);
  const oldest = secondPage.items[0];
  assert.ok(oldest && oldest.number === 1);
  assert.deepEqual(await versions(longGame, { kind: "preview", version: oldest.id }), { kind: "web", html: "Stage 1" });
  checks.push("The next page has the oldest game, with no gaps or duplicate versions.");
  await rm(join(longGame.workspacePath, "index.html"));
  const [empty] = await list(longGame);
  assert.ok(empty && empty.number === STUDIO_VERSIONS_PAGE + 2);
  assert.equal((await versions(longGame, { kind: "preview", version: empty.id })).kind, "empty");
  const recovered = await versions(longGame, { kind: "restore", version: oldest.id, current: empty.id });
  assert.equal(recovered.kind, "restored");
  assert.equal(await readFile(join(longGame.workspacePath, "index.html"), "utf8"), "Stage 1");
  assert.equal((await list(longGame))[0]?.restoredFrom, 1);
  checks.push("An editor can recover an older version after the last game file is removed.");

  await runCauseEffect(store.updateAgent({ agentId: secondGame.id, excludedFolders: [] }));
  const [newer, first] = await list(secondGame);
  assert.ok(newer && first);
  const earlier = await versions(secondGame, { kind: "restore", version: first.id, current: newer.id });
  assert.equal(earlier.kind, "restored");
  assert.equal(await readFile(join(secondGame.workspacePath, "levels/one.json"), "utf8"), "Game data");
  const undone = await versions(secondGame, {
    kind: "restore",
    version: earlier.previous,
    current: earlier.version,
  });
  assert.equal(undone.kind, "restored");
  assert.equal(await readFile(join(secondGame.workspacePath, "levels/one.json"), "utf8"), "Second version");
  checks.push("Restore and Undo bring back all the files of a game, not only its page");

  const renamed = await create(GAME_STUDIO_PROMPT);
  await put(renamed, "index.html", "<p>One</p>");
  await put(renamed, "art/Hero.png", Buffer.from([1, 2, 3]));
  await save(renamed);
  const art = join(renamed.workspacePath, "art");
  await rename(join(art, "Hero.png"), join(art, "hero.png"));
  await save(renamed);
  const [lower, upper] = await list(renamed);
  assert.ok(lower && upper);
  const cased = await versions(renamed, { kind: "restore", version: upper.id, current: lower.id });
  assert.equal(cased.kind, "restored");
  assert.deepEqual(await readdir(art), ["Hero.png"]);
  const uncased = await versions(renamed, { kind: "restore", version: cased.previous, current: cased.version });
  assert.equal(uncased.kind, "restored");
  assert.deepEqual(await readdir(art), ["hero.png"]);
  assert.deepEqual(await readFile(join(art, "hero.png")), Buffer.from([1, 2, 3]));
  checks.push("Restore works when only the capital letters of a file name changed");

  if (existsSync(disk.toUpperCase())) {
    const moved = await create(GAME_STUDIO_PROMPT);
    await put(moved, "index.html", "<p>One</p>");
    await put(moved, "Levels/Cave/one.json", "First cave");
    await put(moved, "Levels/Cave/two.json", "Second cave");
    await save(moved);
    const levels = join(moved.workspacePath, "levels");
    await rename(join(moved.workspacePath, "Levels"), levels);
    await rename(join(levels, "Cave"), join(levels, "cave"));
    await put(moved, "levels/cave/one.json", "Changed cave");
    await save(moved);
    const [small, large] = await list(moved);
    assert.ok(small && large);
    assert.ok(files(moved).includes("levels/cave/one.json"));
    const folders = async () => {
      const top = (await readdir(moved.workspacePath)).filter((name) => name.toLowerCase() === "levels");
      const inside = await Promise.all(top.map((name) => readdir(join(moved.workspacePath, name))));
      return [top, ...inside];
    };
    const capitals = await versions(moved, { kind: "restore", version: large.id, current: small.id });
    assert.equal(capitals.kind, "restored");
    assert.deepEqual(await folders(), [["Levels"], ["Cave"]]);
    assert.equal(await readFile(join(moved.workspacePath, "Levels/Cave/one.json"), "utf8"), "First cave");
    const again = await versions(moved, { kind: "restore", version: capitals.previous, current: capitals.version });
    assert.equal(again.kind, "restored");
    assert.deepEqual(await folders(), [["levels"], ["cave"]]);
    assert.equal(await readFile(join(levels, "cave/one.json"), "utf8"), "Changed cave");
    await interruptRestore(moved, large.id, again.version);
    await rm(join(levels, "cave/two.json"));
    await rename(levels, join(moved.workspacePath, "Levels"));
    await rename(join(moved.workspacePath, "Levels/cave"), join(moved.workspacePath, "Levels/Cave"));
    await put(moved, "Levels/Cave/one.json", "First cave");
    assert.equal((await list(moved))[0]?.id, again.version);
    assert.deepEqual(await folders(), [["levels"], ["cave"]]);
    assert.equal(await readFile(join(levels, "cave/one.json"), "utf8"), "Changed cave");
    assert.equal(await readFile(join(levels, "cave/two.json"), "utf8"), "Second cave");
    checks.push("Restore, Undo and recovery work when only the capital letters of folder names changed");
  }

  const secretLevel = await create(GAME_STUDIO_PROMPT);
  await put(secretLevel, "index.html", "<p>One</p>");
  await put(secretLevel, "levels/secret_room/map.json", "Hidden room");
  await put(secretLevel, "levels/secret_room/token.json", "Private");
  await put(secretLevel, "secrets/list.json", "Private");
  await save(secretLevel);
  assert.deepEqual(files(secretLevel), ["index.html", "levels/secret_room/map.json"]);
  checks.push("A level folder with a secret room is saved, and private folders and files are not");

  const tools = join(root, "game-engine");
  await mkdir(join(tools, "old"), { recursive: true });
  await writeFile(join(tools, "old", "engine.bin"), Buffer.alloc(300_000, 1));
  const target = gameEngineTarget("darwin", "arm64");
  assert.ok(target);
  const engine = new GameEngine({ directory: tools, target });
  const usage = async (withHistory: boolean) => {
    const scanner = new StorageUsageScanner({
      roots: {
        database: database.path,
        downloads: home,
        caches: [],
        logs: [],
        runtimes: null,
        gameEngine: tools,
        data,
      },
      database: () => database.connection,
      mailbox: { listStoredFiles: () => [], deleteStoredFile: () => Effect.void },
      agents: () =>
        [secondGame, ordinary].map((agent) => ({
          id: agent.id,
          workspacePath: agent.workspacePath,
          historyPath: withHistory && agent === secondGame ? store.studioHistory.folder(agent.id) : undefined,
        })),
    });
    const { usage: result } = await runCauseEffect(scanner.scan({ scope: "host" }));
    const part = (category: string) => result.breakdown.find((row) => row.category === category)?.bytes ?? 0;
    const row = (agent: AgentSummary) => {
      const found = result.agents.find((item) => item.agentId === agent.id);
      assert.ok(found);
      return found.bytes;
    };
    return { workspaces: part("workspaces"), runtimes: part("runtimes"), game: row(secondGame), other: row(ordinary) };
  };
  const without = await usage(false);
  const counted = await usage(true);
  const versionBytes = counted.game - without.game;
  assert.ok(versionBytes > 0);
  assert.equal(counted.workspaces - without.workspaces, versionBytes);
  assert.equal(counted.other, without.other);
  const engineBytes = await runCauseEffect(engine.size());
  assert.ok(engineBytes >= 300_000);
  assert.equal(counted.runtimes, engineBytes);
  let stopped = false;
  const started = Promise.withResolvers<void>();
  const saving = Effect.runPromiseExit(
    engine.use(
      Effect.acquireUseRelease(
        Effect.sync(() => started.resolve()),
        () => Effect.never,
        () =>
          Effect.sleep("50 millis").pipe(
            Effect.andThen(
              Effect.sync(() => {
                stopped = true;
              }),
            ),
          ),
      ),
    ),
  );
  await started.promise;
  await assert.rejects(runCauseEffect(engine.remove()), {
    message: sourceText("error.storage.studioToolsInUse"),
  });
  assert.equal(existsSync(join(tools, "old", "engine.bin")), true);
  await runCauseEffect(engine.dispose());
  assert.equal(stopped, true);
  assert.equal((await saving)._tag, "Failure");
  checks.push("The game tools stay while a game is saved as an app, and closing OpenBot stops that work");
  assert.equal(await runCauseEffect(engine.remove()), 0);
  assert.equal(existsSync(tools), false);
  assert.equal((await usage(true)).runtimes, 0);
  assert.equal(await runCauseEffect(engine.remove()), 0);
  await runCauseEffect(engine.dispose());
  assert.ok((await list(secondGame)).length > 0);
  checks.push("Storage counts the saved versions and the game tools, and removes the tools without a loss of games");

  await Promise.all([save(secondGame), runCauseEffect(store.deleteAgent(secondGame.id))]);
  assert.equal(existsSync(history(secondGame)), false);
  assert.equal(existsSync(secondGame.workspacePath), false);
  assert.equal(count(web), 3);
  assert.equal(await readFile(outside, "utf8"), "Outside");
  checks.push("Permanent deletion clears only that project's history, including during a save");
  const report = join(out, "report.json");
  await writeFile(report, JSON.stringify({ passed: true, checks }, null, 2));
  process.stdout.write(`App Studio history passed. ${report}\n`);
} finally {
  database.close();
  await rm(root, { recursive: true, force: true });
}
