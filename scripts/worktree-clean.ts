import { execFile, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createOpenBotLogger } from "@openbot/logging";
import { z } from "zod";
import { developmentInstanceIdForWorktree } from "../src/main/development-profile";
import {
  type DevInstanceRecord,
  devInstanceRegistryDirectory,
  parseDevInstanceRecord,
} from "./dev-automation/instance-registry";
import { isProcessGroupAlive, verifyRecordedProcess } from "./dev-automation/registry-files";
import { type DevStackRecord, devStackRegistryDirectory, parseDevStackRecord } from "./dev-automation/stack-registry";
import { readProfileWorktree } from "./dev-profile-worktree";
import { resolveDevelopmentAppDataRoot } from "./development-state-paths";
import { readScriptArguments } from "./script-arguments";
import { OPEN_T3_THREAD_CONDITION, T3_STATE_FILE } from "./t3-threads";

const logger = createOpenBotLogger("worktree-clean");
const runFile = promisify(execFile);
const projectRoot = realpathSync(dirname(dirname(fileURLToPath(import.meta.url))));

const USAGE = [
  "Usage: bun run worktree:clean [--apply] [--also=<worktree name>]... [--root=<worktree folder>]",
  "",
  "Lists the worktrees whose work is merged and that nothing uses, and the dev profiles of removed worktrees.",
  "It deletes nothing without --apply. Branches always stay.",
  "  --apply  Delete the worktrees and profiles marked `remove`. Each one is checked again first.",
  "  --also   Also remove a worktree marked `review`, after you looked at the reason.",
  "  --root   The folder that holds the worktrees. Default: ~/.t3/worktrees/openbot.",
].join("\n");

const OUTPUT_LIMIT = 1024 * 1024 * 1024;
const KIB_PER_GIB = 1024 * 1024;
const LARGE_BUILD_FOLDER_KIB = KIB_PER_GIB;
const PARALLEL_READS = 4;
const MOUNT_FOLDERS = ["/Volumes", "/mnt", "/media"];
const HEADS_PER_QUERY = 15;
const PROFILE_NAME = /^OpenBot Dev(?: Test Client)? (wt-[a-f0-9]{64})$/u;
const ENVIRONMENT_FILE = /(^|\/)(\.env(\..+)?|\.dev\.vars(\..+)?)$/u;
const REGENERATED = [
  /(^|\/)(node_modules|out|out-[^/]+|dist|coverage|\.wrangler|\.expo|\.openbot|\.openbot-build|\.playwright-mcp)\/?$/u,
  /(^|\/)node_modules\//u,
  /(^|\/)(\.DS_Store|expo-env\.d\.ts|worker-configuration\.d\.ts)$/u,
  /\.tsbuildinfo$/u,
  /^TASKS\.md$/u,
  /^build\/(cua-driver|remote-desktop-runtime)\/$/u,
  /^apps\/mobile\/(targets\/[^/]+\/Assets\.xcassets|modules\/speech\/ios\/vendor)\/$/u,
  /^scripts\/provider-live\/\.e2e\/$/u,
];
const OUTPUT_FILE =
  /(\.(png|jpe?g|webp|gif|svg|ico|icns|mp4|webm|mov|mkv|wav|mp3|m4a|ogg|pcm|json|jsonl|ndjson|log|err|out|map|pid|lock|pyc|wasm|woff2?|ttf|cpuprofile|heapsnapshot|sample)|\.(sqlite|db)(-wal|-shm)?|^\.DS_Store|^seed\.sql)$/u;
const TOOL_OUTPUT_FOLDER = /\/(node_modules|\.openbot-build\/(storybook-static|voice))$/u;
const UNFINISHED_GIT_WORK = [
  "index.lock",
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "BISECT_LOG",
  "rebase-merge",
  "rebase-apply",
];

interface Worktree {
  path: string;
  head: string;
  branch: string | null;
  locked: boolean;
}

type Decision = "remove" | "review" | "keep";

interface Verdict {
  worktree: Worktree;
  decision: Decision;
  reasons: string[];
}

interface Surroundings {
  worktrees: Worktree[];
  openThreads: Map<string, boolean>;
  openPaths: string[];
  runningProjectRoots: Set<string>;
  dependencyFolders: { path: string; targets: string[] }[];
  processCommands: string;
  pullRequestStates: Map<string, Set<string>>;
}

interface OrphanProfile {
  path: string;
  worktreePath: string;
}

function run(command: string, args: string[]): string {
  const result = spawnSync(command, args, { cwd: projectRoot, encoding: "utf8", maxBuffer: OUTPUT_LIMIT });
  if (result.error || result.status !== 0) {
    const detail = result.error?.message ?? result.stderr.trim().split("\n")[0] ?? "";
    throw new Error(`${command} ${args.slice(0, 3).join(" ")} failed, so no state is certain: ${detail}`);
  }
  return result.stdout;
}

async function git(worktree: string, ...args: string[]): Promise<string> {
  const { stdout } = await runFile("git", ["-C", worktree, ...args], { encoding: "utf8", maxBuffer: OUTPUT_LIMIT });
  return stdout;
}

async function inParallel<Item, Result>(items: Item[], read: (item: Item) => Promise<Result>): Promise<Result[]> {
  const results: Result[] = [];
  let next = 0;
  const readNext = async (): Promise<void> => {
    for (let index = next++; index < items.length; index = next++) {
      const item = items[index];
      if (item !== undefined) results[index] = await read(item);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_READS }, readNext));
  return results;
}

function realPath(path: string): string {
  return existsSync(path) ? realpathSync(path) : resolve(path);
}

function readWorktrees(): Worktree[] {
  return run("git", ["worktree", "list", "--porcelain", "-z"])
    .split("\0\0")
    .filter((block) => block.startsWith("worktree "))
    .map((block) => {
      const fields = new Map(
        block.split("\0").map((line) => {
          const [key = "", ...value] = line.split(" ");
          return [key, value.join(" ")];
        }),
      );
      return {
        path: fields.get("worktree") ?? "",
        head: fields.get("HEAD") ?? "",
        branch: fields.get("branch")?.replace("refs/heads/", "") ?? null,
        locked: fields.has("locked"),
      };
    });
}

const threadRowsSchema = z.array(z.object({ worktree: z.string(), open: z.number().nullable() }));

function readT3Threads(): Map<string, boolean> {
  const database = join(homedir(), T3_STATE_FILE);
  if (!existsSync(database)) throw new Error(`${database} does not exist, so open T3 threads are not known.`);
  const query = [
    `select json_extract(payload_json, '$.worktreePath') as worktree, max(${OPEN_T3_THREAD_CONDITION}) as open`,
    "from orchestration_v2_projection_threads",
    "where json_extract(payload_json, '$.worktreePath') is not null group by 1",
  ].join(" ");
  const output = run("sqlite3", ["-readonly", "-json", `file:${encodeURI(database)}?mode=ro`, query]);
  const rows = threadRowsSchema.parse(output.trim() ? JSON.parse(output) : []);
  if (rows.length === 0) throw new Error(`${database} has no worktree threads, so open T3 threads are not known.`);
  const threads = new Map<string, boolean>();
  for (const row of rows) {
    const path = realPath(row.worktree);
    threads.set(path, row.open === 1 || threads.get(path) === true);
  }
  return threads;
}

const pullRequestsSchema = z.object({
  data: z.object({
    repository: z.record(
      z.string(),
      z
        .object({
          oid: z.string(),
          associatedPullRequests: z.object({ nodes: z.array(z.object({ state: z.string() })) }),
        })
        .nullable(),
    ),
  }),
});

async function readPullRequestStates(heads: string[]): Promise<Map<string, Set<string>>> {
  const unique = [...new Set(heads)];
  const groups = Array.from({ length: Math.ceil(unique.length / HEADS_PER_QUERY) }, (_, index) =>
    unique.slice(index * HEADS_PER_QUERY, (index + 1) * HEADS_PER_QUERY),
  );
  return new Map((await inParallel(groups, queryPullRequestStates)).flat());
}

async function queryPullRequestStates(heads: string[]): Promise<[string, Set<string>][]> {
  const commits = heads.map(
    (head, index) =>
      `c${index}: object(oid: "${head}") { ... on Commit { oid associatedPullRequests(first: 50) { nodes { state } } } }`,
  );
  const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${commits.join(" ")} } }`;
  const { stdout } = await runFile(
    "gh",
    ["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-f", `query=${query}`],
    { cwd: projectRoot, encoding: "utf8", maxBuffer: OUTPUT_LIMIT },
  );
  return Object.values(pullRequestsSchema.parse(JSON.parse(stdout)).data.repository).flatMap((commit) =>
    commit ? [[commit.oid, new Set(commit.associatedPullRequests.nodes.map((node) => node.state))]] : [],
  );
}

function readOpenPaths(): string[] {
  const user = String(process.getuid?.() ?? "");
  const output = run("lsof", ["-nP", "-w", "-u", user, "-Fn"]);
  if (output === "") throw new Error("lsof listed no open files, so no state is certain.");
  return output
    .split("\n")
    .flatMap((line) => (line.startsWith("n/") && !line.endsWith(".asar") ? [line.slice(1)] : []));
}

async function readSurroundings(inspect: (worktree: Worktree) => boolean): Promise<Surroundings> {
  const worktrees = readWorktrees();
  const heads = worktrees.filter(inspect).map((worktree) => worktree.head);
  const pullRequestStates = await readPullRequestStates(heads);
  return {
    worktrees,
    openThreads: readT3Threads(),
    openPaths: readOpenPaths(),
    runningProjectRoots: readRunningProjectRoots(),
    dependencyFolders: worktrees.map(({ path }) => ({ path, targets: linkedDependencyFolders(path) })),
    processCommands: run("ps", ["-axww", "-o", "command="]),
    pullRequestStates,
  };
}

function isInside(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}

function isFolderInUse(folder: string, surroundings: Surroundings): boolean {
  if (surroundings.openPaths.some((path) => isInside(path, folder))) return true;
  return surroundings.processCommands
    .split(folder)
    .slice(1)
    .some((rest) => rest === "" || /^[/\s"']/u.test(rest));
}

function readRegistry<Entry>(directory: string, parse: (raw: unknown) => Entry | null): Entry[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const path = join(directory, name);
      const entry = parse(JSON.parse(readFileSync(path, "utf8")));
      if (!entry) throw new Error(`${path} is not a valid record, so running dev apps are not known.`);
      return entry;
    });
}

function readStacks(): DevStackRecord[] {
  return readRegistry(devStackRegistryDirectory(), parseDevStackRecord);
}

function readInstances(): DevInstanceRecord[] {
  return readRegistry(devInstanceRegistryDirectory(), parseDevInstanceRecord);
}

function readRunningProjectRoots(): Set<string> {
  const stacks = readStacks().filter((record) => !stackProcessesOf(record).every(isProcessGone));
  const instances = readInstances().filter((record) => !isProcessGone(record));
  return new Set([...stacks, ...instances].map((record) => realPath(record.projectRoot)));
}

function stackProcessesOf(record: DevStackRecord): { pid: number; startedAt: number }[] {
  return [{ pid: record.supervisorPid, startedAt: record.startedAt }, ...record.processes];
}

function isProcessGone(entry: { pid: number; startedAt: number }): boolean {
  return verifyRecordedProcess(entry) === "gone" && !isProcessGroupAlive(entry.pid);
}

function isSymbolicLink(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
}

function linkedDependencyFolders(worktree: string): string[] {
  const packages = ["apps", "packages"].flatMap((group) => {
    const folder = join(worktree, group);
    return existsSync(folder) ? readdirSync(folder).map((name) => join(folder, name)) : [];
  });
  return [worktree, ...packages]
    .map((folder) => join(folder, "node_modules"))
    .filter(isSymbolicLink)
    .map((link) => {
      const target = resolve(dirname(link), readlinkSync(link));
      return join(realPath(dirname(target)), basename(target));
    });
}

function untrackedDependencyLink(worktree: string, statusEntry: string): string | null {
  const path = statusEntry.startsWith("?? ") ? join(worktree, statusEntry.slice(3)) : "";
  return basename(path) === "node_modules" && isSymbolicLink(path) ? path : null;
}

async function statusEntries(worktree: string): Promise<string[]> {
  const output = await git(worktree, "--no-optional-locks", "status", "--porcelain", "-z", "--untracked-files=all");
  return output.split("\0").filter((entry) => entry !== "");
}

async function ignoredPaths(worktree: string): Promise<string[]> {
  const output = await git(worktree, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory");
  return output.split("\0").filter((path) => path !== "");
}

function hasSameFile(worktree: string, mainCheckout: string, path: string): boolean {
  const original = join(mainCheckout, path);
  return existsSync(original) && readFileSync(join(worktree, path)).equals(readFileSync(original));
}

function filesToReview(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.name === ".git") return [path];
    if (entry.isDirectory()) return TOOL_OUTPUT_FOLDER.test(path) ? [] : filesToReview(path);
    return entry.isFile() && !OUTPUT_FILE.test(entry.name) ? [path] : [];
  });
}

async function hiddenChanges(worktree: string): Promise<string[]> {
  const files = await git(worktree, "ls-files", "-v", "-z");
  return files
    .split("\0")
    .filter((line) => /^[a-zS] /u.test(line))
    .map((line) => line.slice(2));
}

function isOnMain(worktree: Worktree): boolean {
  const args = ["merge-base", "--is-ancestor", worktree.head, "refs/remotes/origin/main"];
  const { status } = spawnSync("git", args, { cwd: projectRoot, stdio: "ignore" });
  if (status !== 0 && status !== 1) throw new Error(`Git did not compare ${basename(worktree.path)} with main.`);
  return status === 0;
}

function describeSome(paths: string[]): string {
  return paths.length > 1 ? `${paths[0]} and ${paths.length - 1} more` : (paths[0] ?? "");
}

async function reasonsToKeep(worktree: Worktree, surroundings: Surroundings, mainCheckout: string): Promise<string[]> {
  const { path } = worktree;
  if (path === mainCheckout) return ["main checkout"];
  if (path === projectRoot) return ["this command runs in it"];
  if (!existsSync(join(path, ".git"))) return ["its folder is damaged or missing"];
  const reasons: string[] = [];
  if (isSymbolicLink(path)) reasons.push("symbolic link");
  if (worktree.locked) reasons.push("locked in Git");
  const gitFolder = (await git(path, "rev-parse", "--absolute-git-dir")).trim();
  if (UNFINISHED_GIT_WORK.some((name) => existsSync(join(gitFolder, name)))) reasons.push("unfinished Git operation");
  const changes = (await statusEntries(path)).filter((entry) => untrackedDependencyLink(path, entry) === null);
  if (changes.length > 0) reasons.push(`uncommitted: ${describeSome(changes)}`);
  const hidden = await hiddenChanges(path);
  if (hidden.length > 0) reasons.push(`Git does not check for changes: ${describeSome(hidden)}`);
  const nested = surroundings.worktrees.find((other) => other.path !== path && isInside(other.path, path));
  if (nested) reasons.push(`contains the worktree ${basename(nested.path)}`);
  if (surroundings.openThreads.get(path)) reasons.push("open T3 thread");
  const states = surroundings.pullRequestStates.get(worktree.head);
  if (states?.has("OPEN")) reasons.push("open PR");
  if (worktree.branch === null && !states?.has("MERGED") && !isOnMain(worktree))
    reasons.push("commits with no branch and no merged PR");
  if (isFolderInUse(path, surroundings)) reasons.push("a process uses it");
  if (surroundings.runningProjectRoots.has(path)) reasons.push("its dev app runs or cannot be confirmed as stopped");
  const user = surroundings.dependencyFolders.find(
    (other) => other.path !== path && other.targets.some((target) => isInside(target, path)),
  );
  if (user) reasons.push(`${basename(user.path)} uses its node_modules`);
  return reasons;
}

async function reasonsToReview(
  worktree: Worktree,
  surroundings: Surroundings,
  mainCheckout: string,
): Promise<string[]> {
  const reasons: string[] = [];
  const merged = surroundings.pullRequestStates.get(worktree.head)?.has("MERGED") && !isOnMain(worktree);
  const unusedWithNoCommits = isOnMain(worktree) && surroundings.openThreads.get(worktree.path) === false;
  if (!merged && !unusedWithNoCommits)
    reasons.push(isOnMain(worktree) ? "no commits and no settled T3 thread" : "commits that are not in a merged PR");
  const ignored = await ignoredPaths(worktree.path);
  const secrets = ignored.filter((path) => ENVIRONMENT_FILE.test(path));
  const changedSecrets = secrets.filter((path) => !hasSameFile(worktree.path, mainCheckout, path));
  if (changedSecrets.length > 0) reasons.push(`not in the main checkout: ${describeSome(changedSecrets)}`);
  const unknown = ignored.filter(
    (path) => !secrets.includes(path) && !REGENERATED.some((pattern) => pattern.test(path)),
  );
  if (unknown.length > 0) reasons.push(`ignored files: ${describeSome(unknown)}`);
  const loose = ignored
    .filter((path) => basename(path) === ".openbot-build")
    .flatMap((path) => filesToReview(join(worktree.path, path)))
    .map((path) => path.slice(worktree.path.length + 1));
  if (loose.length > 0) reasons.push(`files that can be work: ${describeSome(loose)}`);
  return reasons;
}

async function judge(
  worktree: Worktree,
  surroundings: Surroundings,
  isAccepted: (reason: string) => boolean,
): Promise<Verdict> {
  const mainCheckout = surroundings.worktrees[0]?.path ?? "";
  const blocked = await reasonsToKeep(worktree, surroundings, mainCheckout);
  if (blocked.length > 0) return { worktree, decision: "keep", reasons: blocked };
  const reasons = await reasonsToReview(worktree, surroundings, mainCheckout);
  return { worktree, decision: reasons.every(isAccepted) ? "remove" : "review", reasons };
}

function folderSize(path: string): Promise<number> {
  const exclude = process.platform === "darwin" ? ["-I", "node_modules"] : ["--exclude=node_modules"];
  return new Promise((resolveSize) => {
    const du = spawn("du", ["-skx", ...exclude, path], { stdio: ["ignore", "pipe", "ignore"] });
    let output = "";
    du.stdout.on("data", (chunk) => {
      output += String(chunk);
    });
    du.on("error", () => resolveSize(0));
    du.on("close", () => resolveSize(Number.parseInt(output, 10) || 0));
  });
}

async function folderSizes(paths: string[]): Promise<Map<string, number>> {
  const sizes = await inParallel(paths, folderSize);
  return new Map(paths.map((path, index) => [path, sizes[index] ?? 0]));
}

function total(sizes: Map<string, number>, paths: string[]): string {
  return formatSize(paths.reduce((sum, path) => sum + (sizes.get(path) ?? 0), 0));
}

function formatSize(kib: number): string {
  return `${(kib / KIB_PER_GIB).toFixed(1)} GiB`;
}

function report(line: string): void {
  process.stdout.write(`${line}\n`);
}

async function removeWorktree(name: string, plannedReasons: string[]): Promise<boolean> {
  const isTarget = (worktree: Worktree): boolean => worktree.path === name;
  const surroundings = await readSurroundings(isTarget);
  const worktree = surroundings.worktrees.find(isTarget);
  const verdict = worktree ? await judge(worktree, surroundings, (reason) => plannedReasons.includes(reason)) : null;
  if (verdict?.decision !== "remove") {
    logger.warn(`Kept ${basename(name)}: ${verdict?.reasons.join("; ") ?? "it is not a worktree now"}.`);
    return false;
  }
  for (const entry of await statusEntries(name)) {
    const link = untrackedDependencyLink(name, entry);
    if (link) unlinkSync(link);
  }
  const removed = spawnSync("git", ["worktree", "remove", name], { cwd: projectRoot, encoding: "utf8" });
  if (removed.status !== 0) {
    logger.error(`Git did not remove ${basename(name)}: ${removed.stderr.trim()}`);
    return false;
  }
  report(`removed  ${basename(name)}`);
  return true;
}

function isRemovedFolder(path: string): boolean {
  const parent = dirname(path);
  return !existsSync(path) && existsSync(parent) && !MOUNT_FOLDERS.includes(parent);
}

function findOrphanProfiles(goneWorktrees: string[]): { orphans: OrphanProfile[]; unknown: string[] } {
  const dataFolder = resolveDevelopmentAppDataRoot();
  if (!existsSync(dataFolder)) return { orphans: [], unknown: [] };
  const dataRoot = realpathSync(dataFolder);
  const recorded = [...readStacks(), ...readInstances()].map((record) => record.projectRoot);
  const pathsById = new Map(
    [...recorded, ...readT3Threads().keys(), ...goneWorktrees, ...readWorktrees().map((worktree) => worktree.path)].map(
      (path) => [developmentInstanceIdForWorktree(path), path],
    ),
  );
  const orphans: OrphanProfile[] = [];
  const unknown: string[] = [];
  for (const name of readdirSync(dataRoot)) {
    const instanceId = PROFILE_NAME.exec(name)?.[1];
    if (!instanceId) continue;
    const worktreePath = pathsById.get(instanceId) ?? readProfileWorktree(join(dataRoot, name), instanceId);
    if (worktreePath === undefined) unknown.push(name);
    else if (goneWorktrees.includes(worktreePath) || isRemovedFolder(worktreePath))
      orphans.push({ path: join(dataRoot, name), worktreePath });
  }
  return { orphans, unknown };
}

function removeProfile(profile: OrphanProfile): void {
  if (existsSync(profile.worktreePath) || readOpenPaths().some((path) => isInside(path, profile.path))) {
    logger.warn(`Kept ${basename(profile.path)}: it is in use.`);
    return;
  }
  rmSync(profile.path, { recursive: true, force: true });
  report(`removed  ${basename(profile.path)}`);
}

async function main(): Promise<void> {
  const parsed = readScriptArguments({
    usage: USAGE,
    options: { apply: { type: "boolean" }, also: { type: "string", multiple: true }, root: { type: "string" } },
  });
  if (!parsed) return;
  const { apply = false, also: accepted = [], root = join(homedir(), ".t3/worktrees/openbot") } = parsed.values;
  if (!existsSync(root)) throw new Error(`${root} does not exist.`);
  const folder = realpathSync(root);
  const isCandidate = (worktree: Worktree): boolean => dirname(worktree.path) === folder;
  const also = new Set(accepted);

  const surroundings = await readSurroundings(isCandidate);
  const candidates = surroundings.worktrees.filter(isCandidate);
  const names = new Set(candidates.map((worktree) => basename(worktree.path)));
  const wrongName = accepted.find((name) => !names.has(name));
  if (wrongName !== undefined) throw new Error(`${wrongName} is not a worktree in ${folder}.`);

  const verdicts = await inParallel(candidates, (worktree) =>
    judge(worktree, surroundings, () => also.has(basename(worktree.path))),
  );
  const pathsOf = (decision: Decision): string[] =>
    verdicts.filter((verdict) => verdict.decision === decision).map((verdict) => verdict.worktree.path);
  const removals = verdicts.filter((verdict) => verdict.decision === "remove");
  const removable = pathsOf("remove");
  const planned = findOrphanProfiles(removable);
  const profilePaths = planned.orphans.map((profile) => profile.path);
  const buildFolders = pathsOf("keep").map((path) => join(path, ".openbot-build"));
  const sizes = await folderSizes([...removable, ...pathsOf("review"), ...profilePaths, ...buildFolders]);

  for (const decision of ["keep", "review", "remove"] as const) {
    for (const { worktree, reasons } of verdicts.filter((verdict) => verdict.decision === decision)) {
      const size = decision === "keep" ? "" : `${formatSize(sizes.get(worktree.path) ?? 0)}  `;
      report(`${decision.padEnd(7)}  ${size}${basename(worktree.path)}  ${reasons.join("; ")}`.trimEnd());
    }
  }
  for (const path of buildFolders.filter((build) => (sizes.get(build) ?? 0) > LARGE_BUILD_FOLDER_KIB))
    report(`large    ${formatSize(sizes.get(path) ?? 0)}  ${basename(dirname(path))}/.openbot-build`);
  for (const { path, worktreePath } of planned.orphans)
    report(`remove   ${formatSize(sizes.get(path) ?? 0)}  ${basename(path)}  profile of ${worktreePath}`);
  for (const name of planned.unknown) report(`review   ${name}  its worktree path is not known`);
  report("");
  report(`${removable.length} worktrees to remove, ${total(sizes, removable)} without node_modules.`);
  report(`${pathsOf("review").length} to review, ${total(sizes, pathsOf("review"))}. Accept one with --also=<name>.`);
  report(`${profilePaths.length} dev profiles of removed worktrees, ${total(sizes, profilePaths)}.`);
  if (!apply) {
    report("Nothing was deleted. Use --apply to delete the items marked `remove` and these dev profiles.");
    return;
  }

  const removed: string[] = [];
  for (const { worktree, reasons } of removals)
    if (await removeWorktree(worktree.path, reasons)) removed.push(worktree.path);
  for (const profile of findOrphanProfiles(removed).orphans) removeProfile(profile);
  report(`Removed ${removed.length} worktrees. Their branches stay.`);
  if (removed.length < removable.length) process.exitCode = 1;
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    logger.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
