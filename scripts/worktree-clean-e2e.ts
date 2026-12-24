import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { developmentInstanceIdForWorktree } from "../src/main/development-profile";
import { saveProfileWorktree } from "./dev-profile-worktree";

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const work = realpathSync(mkdtempSync(join(tmpdir(), "openbot-worktree-clean-e2e-")));
const home = join(work, "home");
const mainCheckout = join(work, "main");
const worktreeRoot = join(home, ".t3/worktrees/openbot");
const appData = join(home, "Library/Application Support");
const savedWorktree = join(work, "saved-worktree");
const movedAppData = join(work, "app-data");
const commands = join(work, "bin");
const pullRequestFile = join(work, "pull-requests.json");
const lateFile = join(work, "late-file");
const threadFile = join(home, ".t3/userdata/statev2.sqlite");
const environment: NodeJS.ProcessEnv = {
  ...process.env,
  HOME: home,
  XDG_CONFIG_HOME: appData,
  PATH: `${commands}:${process.env.PATH}`,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};
const pullRequests: Record<string, string[]> = {};
const threads: { worktree: string; payload: object }[] = [];
const checks: { name: string; passed: boolean }[] = [];

const GH_STUB = `#!/usr/bin/env bun
import { existsSync, readFileSync, writeFileSync } from "node:fs";
if (existsSync(${JSON.stringify(join(work, "gh-fails"))})) { console.error("HTTP 502"); process.exit(1); }
const states = JSON.parse(readFileSync(${JSON.stringify(pullRequestFile)}, "utf8"));
const query = process.argv.find((value) => value.startsWith("query=")) ?? "";
const lateFile = ${JSON.stringify(lateFile)};
if (existsSync(lateFile) && !query.includes("c1:")) writeFileSync(readFileSync(lateFile, "utf8"), "diff");
const repository = Object.fromEntries([...query.matchAll(/(c\\d+): object\\(oid: "([a-f0-9]+)"\\)/g)].map(([, alias, oid]) =>
  [alias, states[oid] ? { oid, associatedPullRequests: { nodes: states[oid].map((state) => ({ state })) } } : null]));
console.log(JSON.stringify({ data: { repository } }));
`;

function command(name: string, args: string[], cwd = mainCheckout): string {
  const result = spawnSync(name, args, { cwd, env: environment, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${name} ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function addWorktree(name: string, state: "MERGED" | "OPEN" | null = "MERGED"): string {
  const path = join(worktreeRoot, name);
  command("git", ["worktree", "add", "-q", "-b", `t3/${name}`, path, "main"]);
  write(join(path, "work.txt"), name);
  command("git", ["add", "work.txt"], path);
  command("git", ["commit", "-qm", name], path);
  if (state) pullRequests[command("git", ["rev-parse", "HEAD"], path)] = [state];
  threads.push({ worktree: path, payload: { settledOverride: "settled" } });
  return path;
}

function addProfile(worktree: string): string {
  const path = join(appData, `OpenBot Dev ${developmentInstanceIdForWorktree(worktree)}`);
  write(join(path, "openbot.db"), "data");
  return path;
}

function saveState(): void {
  writeFileSync(pullRequestFile, JSON.stringify(pullRequests));
  rmSync(threadFile, { force: true });
  mkdirSync(dirname(threadFile), { recursive: true });
  const rows = threads.map(({ worktree, payload }) => {
    const json = JSON.stringify({ worktreePath: worktree, ...payload }).replaceAll("'", "''");
    return `insert into orchestration_v2_projection_threads values (null, null, '${json}');`;
  });
  const table =
    "create table orchestration_v2_projection_threads (deleted_at text, archived_at text, payload_json text);";
  command("sqlite3", [threadFile, [table, ...rows].join("\n")]);
}

function clean(...args: string[]): { status: number | null; output: string } {
  const result = spawnSync("bun", ["scripts/worktree-clean.ts", ...args], {
    cwd: mainCheckout,
    env: environment,
    encoding: "utf8",
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function check(name: string, passed: boolean): void {
  checks.push({ name, passed });
  process.stdout.write(`${passed ? "ok  " : "FAIL"}  ${name}\n`);
}

function createMainCheckout(): void {
  mkdirSync(mainCheckout, { recursive: true });
  command("git", ["init", "-q", "-b", "main"]);
  write(join(mainCheckout, ".gitignore"), "node_modules/\n.env*\n.openbot-build/\n*.local\n");
  write(join(mainCheckout, "apps/site/index.txt"), "site");
  command("git", ["add", ".gitignore", "apps/site/index.txt"]);
  command("git", ["commit", "-qm", "first"]);
  command("git", ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  writeFileSync(join(mainCheckout, ".git/info/exclude"), "/scripts\n/src\n/package.json\n/node_modules\n");
  for (const path of ["scripts", "src/main", "package.json"])
    cpSync(join(repositoryRoot, path), join(mainCheckout, path), { recursive: true });
  symlinkSync(realpathSync(join(repositoryRoot, "node_modules")), join(mainCheckout, "node_modules"));
  write(join(mainCheckout, ".env"), "KEY=main");
  write(join(commands, "gh"), GH_STUB);
  chmodSync(join(commands, "gh"), 0o755);
}

async function main(): Promise<void> {
  createMainCheckout();
  mkdirSync(join(home, "Library"), { recursive: true });
  mkdirSync(movedAppData);
  symlinkSync(movedAppData, appData);

  const merged = addWorktree("merged");
  write(join(merged, ".env"), "KEY=main");
  write(join(merged, ".openbot-build/live/probe/seed.sql"), "select 1;");
  const linked = addWorktree("linked");
  symlinkSync(join(mainCheckout, "node_modules"), join(linked, "node_modules"));
  symlinkSync(join(mainCheckout, "node_modules"), join(linked, "apps/site/node_modules"));
  const otherSecret = addWorktree("other-secret");
  write(join(otherSecret, ".env"), "KEY=other");
  const notes = addWorktree("notes");
  write(join(notes, ".openbot-build/film/cut.ts"), "export {};");
  const localData = addWorktree("local-data");
  write(join(localData, "report.local"), "data");
  const unmerged = addWorktree("unmerged", null);
  const mergedThenChanged = addWorktree("merged-then-changed");
  command("git", ["commit", "-q", "--allow-empty", "-m", "later"], mergedThenChanged);
  const dirty = addWorktree("dirty");
  write(join(dirty, "work.txt"), "changed");
  const untracked = addWorktree("untracked");
  write(join(untracked, "draft.txt"), "draft");
  const openPullRequest = addWorktree("open-pull-request", "OPEN");
  const openThread = addWorktree("open-thread");
  threads.push({ worktree: openThread, payload: { settledOverride: "active", settledAt: "2026-12-24" } });
  const linkedRoot = join(work, "linked-root");
  symlinkSync(worktreeRoot, linkedRoot);
  const linkedThread = addWorktree("linked-thread");
  threads.push({ worktree: join(linkedRoot, "linked-thread"), payload: { settledOverride: "active" } });
  const linkedLender = addWorktree("linked-lender");
  mkdirSync(join(linkedLender, "node_modules"));
  const linkedBorrower = addWorktree("linked-borrower", null);
  symlinkSync(join(linkedRoot, "linked-lender/node_modules"), join(linkedBorrower, "node_modules"));
  const lender = addWorktree("lender");
  mkdirSync(join(lender, "node_modules"));
  const borrower = addWorktree("borrower", null);
  symlinkSync(join(lender, "node_modules"), join(borrower, "node_modules"));
  const locked = addWorktree("locked");
  command("git", ["worktree", "lock", locked]);
  const detached = addWorktree("detached", null);
  command("git", ["checkout", "-q", "--detach"], detached);
  const busy = addWorktree("busy");
  const hidden = addWorktree("hidden");
  command("git", ["update-index", "--skip-worktree", "work.txt"], hidden);
  write(join(hidden, "work.txt"), "changed");
  const parent = addWorktree("parent");
  command("git", ["worktree", "add", "-q", "--detach", join(parent, ".openbot-build/inner"), "main"]);
  const cloned = addWorktree("cloned");
  command("git", ["init", "-q", join(cloned, ".openbot-build/a/b/c/d/copy")]);
  const bare = addWorktree("bare");
  command("git", ["init", "-q", "--bare", join(bare, ".openbot-build/backup.git")]);
  const patch = addWorktree("patch");
  write(join(patch, ".openbot-build/unfinished.patch"), "diff");
  const late = addWorktree("late");
  write(join(late, ".openbot-build/a.patch"), "diff");
  const noExtension = addWorktree("no-extension");
  write(join(noExtension, ".openbot-build/plan"), "text");
  const output = addWorktree("output");
  write(join(output, ".openbot-build/e2e/report.json"), "{}");
  write(join(output, ".openbot-build/e2e/openbot.db-wal"), "data");
  write(join(output, ".openbot-build/voice/runtime-package.txt"), "text");
  const deepSecret = addWorktree("deep-secret");
  write(join(deepSecret, ".openbot-build/a/b/c/x-e2e/.env"), "KEY=deep");
  saveState();

  const profiles = {
    merged: addProfile(merged),
    dirty: addProfile(dirty),
    unknown: addProfile("/a/removed/worktree"),
    saved: addProfile(savedWorktree),
    wrongPath: addProfile("/another/removed/worktree"),
  };
  saveProfileWorktree(profiles.saved, developmentInstanceIdForWorktree(savedWorktree), savedWorktree);
  const firstRunProfile = join(appData, `OpenBot Dev Test Client ${developmentInstanceIdForWorktree(savedWorktree)}`);
  saveProfileWorktree(firstRunProfile, developmentInstanceIdForWorktree(savedWorktree), savedWorktree);
  write(join(profiles.wrongPath, "openbot-dev-worktree.txt"), savedWorktree);
  const sharedProfile = join(appData, "OpenBot Dev");
  write(join(sharedProfile, "openbot.db"), "data");

  const kept = [
    dirty,
    untracked,
    openPullRequest,
    openThread,
    linkedThread,
    linkedLender,
    linkedBorrower,
    lender,
    locked,
    detached,
    busy,
    unmerged,
    mergedThenChanged,
    localData,
    notes,
    borrower,
    hidden,
    parent,
    cloned,
    bare,
    patch,
    noExtension,
    late,
    deepSecret,
  ];
  const everything = [merged, linked, output, otherSecret, ...kept];

  const sleeper = spawn("sleep", ["600"], { cwd: busy, stdio: "ignore" });
  try {
    const plan = clean();
    const has = (decision: string, path: string, reason = ""): boolean =>
      plan.output
        .split("\n")
        .some(
          (line) => line.startsWith(decision) && line.includes(`  ${path.split("/").pop()}`) && line.includes(reason),
        );
    check("a dry run succeeds", plan.status === 0);
    check("a dry run deletes nothing", [...everything, ...Object.values(profiles)].every(existsSync));
    check("a merged worktree can go", has("remove", merged));
    check("untracked node_modules links do not block", has("remove", linked));
    check("a different .env needs a review", has("review", otherSecret, "not in the main checkout: .env"));
    check("scripts in .openbot-build need a review", has("review", notes, "film/cut.ts"));
    check("a patch in .openbot-build needs a review", has("review", patch, "unfinished.patch"));
    check("a file with no extension needs a review", has("review", noExtension, ".openbot-build/plan"));
    check("a bare repository needs a review", has("review", bare, "backup.git/"));
    check("test output in .openbot-build can go", has("remove", output));
    check("a dry run lists the profile that --apply deletes", has("remove", profiles.saved, "profile of"));
    check("a dry run lists the profile of a first start", has("remove", firstRunProfile, "profile of"));
    check("a dry run lists no other profile", !has("remove", profiles.dirty) && !has("remove", profiles.wrongPath));
    check("unknown ignored files need a review", has("review", localData, "ignored files: report.local"));
    check("commits with no merged PR need a review", has("review", unmerged, "not in a merged PR"));
    check("commits after the merge need a review", has("review", mergedThenChanged, "not in a merged PR"));
    check("changed files stay", has("keep", dirty, "uncommitted"));
    check("untracked files stay", has("keep", untracked, "uncommitted"));
    check("an open PR stays", has("keep", openPullRequest, "open PR"));
    check("an open T3 thread stays", has("keep", openThread, "open T3 thread"));
    check("an open T3 thread on a linked path stays", has("keep", linkedThread, "open T3 thread"));
    check("a node_modules lent on a linked path stays", has("keep", linkedLender, "linked-borrower uses"));
    check("a lent node_modules stays", has("keep", lender, "borrower uses its node_modules"));
    check("a locked worktree stays", has("keep", locked, "locked"));
    check("detached commits stay", has("keep", detached, "no branch"));
    check("a folder that a process uses stays", has("keep", busy, "a process uses it"));

    check("edits that Git does not check stay", has("keep", hidden, "Git does not check"));
    check("a worktree in a worktree stays", has("keep", parent, "contains the worktree inner"));
    check("a repository in .openbot-build needs a review", has("review", cloned, "copy/.git"));
    check("a deep .env needs a review", has("review", deepSecret, "x-e2e/.env"));

    const registry = join(home, "Library/Caches/OpenBot/dev/stacks");
    write(join(registry, "stack-1.json"), "{}");
    check("a broken stack record stops the command", clean("--apply").status === 1);
    rmSync(join(registry, "stack-1.json"));
    renameSync(threadFile, `${threadFile}.old`);
    check("a missing T3 database stops the command", clean("--apply").status === 1);
    renameSync(`${threadFile}.old`, threadFile);
    check("a stopped command deletes nothing", everything.every(existsSync));

    write(join(work, "gh-fails"), "");
    const failed = clean("--apply");
    check("a failed GitHub query stops the command", failed.status === 1);
    check("a failed GitHub query deletes nothing", [...everything, ...Object.values(profiles)].every(existsSync));
    rmSync(join(work, "gh-fails"));

    check("an unknown --also name stops the command", clean("--apply", "--also=missing").status === 1);
    check("an unknown --also name deletes nothing", everything.every(existsSync));

    write(lateFile, join(late, ".openbot-build/b.patch"));
    const applied = clean("--apply", "--also=other-secret", "--also=dirty", "--also=late");
    check("--apply reports a worktree that it kept", applied.status === 1 && applied.output.includes("Kept late"));
    check("--also does not accept a file that appears later", existsSync(join(late, ".openbot-build/b.patch")));
    check(
      "--apply removes merged worktrees",
      [merged, linked, output].every((path) => !existsSync(path)),
    );
    check("--also removes a reviewed worktree", !existsSync(otherSecret));
    check("--also does not remove changed files", existsSync(join(dirty, "work.txt")));
    check("all other worktrees stay", kept.every(existsSync));
    check("the linked node_modules stays", existsSync(join(repositoryRoot, "node_modules/zod/package.json")));
    check(
      "branches stay",
      command("git", ["branch", "--list", "t3/merged", "t3/other-secret"]).split("\n").length === 2,
    );
    check("the profile of a removed worktree goes", !existsSync(profiles.merged));
    check("the profile of a kept worktree stays", existsSync(profiles.dirty));
    check("a profile with an unknown path stays", existsSync(profiles.unknown));
    check("a profile that saved the path of its removed worktree goes", !existsSync(profiles.saved));
    check("a profile that saved its path before the first start goes", !existsSync(firstRunProfile));
    check("a profile that saved a path of another worktree stays", existsSync(profiles.wrongPath));
    check("the shared profile stays", readFileSync(join(sharedProfile, "openbot.db"), "utf8") === "data");
  } finally {
    sleeper.kill();
  }

  const reportPath = join(repositoryRoot, ".openbot-build/worktree-clean-e2e/report.json");
  write(reportPath, `${JSON.stringify({ passed: checks.every((entry) => entry.passed), checks }, null, 2)}\n`);
  process.stdout.write(`${reportPath}\n`);
  if (checks.some((entry) => !entry.passed)) process.exitCode = 1;
}

try {
  await main();
} finally {
  rmSync(work, { recursive: true, force: true });
}
