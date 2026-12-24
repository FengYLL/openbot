import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join, matchesGlob, relative, resolve, sep } from "node:path";
import {
  DOM_TESTS,
  EXCLUDED_TESTS,
  FULL_RUN_INPUTS,
  INPUTS_OF_EVERY_TEST,
  NODE_TESTS,
  RENDERER_TESTS,
} from "../tools/vitest/test-files";
import { ImportGraph } from "./import-graph";
import { gitPaths, readSourceFiles, type SourceFiles } from "./source-files";
import { runCommand } from "./with-work-slot";

const ROOT = realpathSync(resolve(import.meta.dirname, ".."));
const BASE = "origin/main";
const FLAGS_WITH_VALUE = new Set([
  "-t",
  "--testNamePattern",
  "--shard",
  "--reporter",
  "--outputFile",
  "--project",
  "--testTimeout",
  "--hookTimeout",
  "--retry",
  "--bail",
  "--maxWorkers",
]);

const PATHS_READ_BY_FILE: Readonly<Record<string, readonly string[]>> = {
  "scripts/anti-slop-rules.test.ts": ["biome.json", "tools/biome/anti-slop/", ".agents/skills/biome-anti-slop/"],
  "scripts/ui-foundation-check.test.ts": ["tools/ui-foundation/"],
  "src/main/ipc-channel-coverage.test.ts": ["src/main/", "src/preload/"],
  "src/backend/agent-data/agent-database-version.test.ts": ["src/backend/agent-data/"],
  "src/backend/migration-harness.ts": ["src/backend/released-schemas/"],
  "src/backend/browser-profile-migration.test.ts": ["src/backend/released-schemas/"],
  "src/backend/pre-registry-schema-migration.test.ts": ["src/backend/released-schemas/"],
};

const TESTS_OF_EVERY_PULL_REQUEST = [
  "scripts/anti-slop-rules.test.ts",
  "scripts/ui-foundation-check.test.ts",
  "src/main/ipc-channel-coverage.test.ts",
  "src/backend/agent-data/agent-database-version.test.ts",
];

const NOTICE_FOR_EVERY_TEST = [...INPUTS_OF_EVERY_TEST, "**/package.json"];

function testFilesOf(sources: SourceFiles): string[] {
  const included = [...NODE_TESTS, ...RENDERER_TESTS, ...DOM_TESTS];
  return [...new Set([...sources.blobs.keys(), ...sources.uncommitted])]
    .filter((path) => path.includes(".test.") && existsSync(join(sources.root, path)))
    .filter((path) => matchesAny(path, included) && !matchesAny(path, EXCLUDED_TESTS))
    .sort();
}

function selectTests(sources: SourceFiles, changed: ReadonlySet<string>): string[] {
  const deleted = new Set([
    ...sources.deleted,
    ...[...changed].filter((path) => !existsSync(join(sources.root, path))),
  ]);
  const graph = new ImportGraph({ ...sources, deleted });
  const selected = testFilesOf(sources).filter((test) => {
    const reached = graph.reachableFrom(test);
    const readFromDisk = [...reached].flatMap((path) => PATHS_READ_BY_FILE[path] ?? []);
    return [...changed].some((path) => reached.has(path) || readFromDisk.some((prefix) => path.startsWith(prefix)));
  });
  graph.saveCache();
  return selected;
}

function changedSinceBase(sources: SourceFiles): Set<string> {
  const mergeBase = spawnSync("git", ["merge-base", BASE, "HEAD"], { cwd: ROOT, encoding: "utf8" });
  if (mergeBase.status !== 0) {
    throw new Error(`There is no common commit with ${BASE}. Run git fetch origin main.\n${mergeBase.stderr.trim()}`);
  }
  return new Set([
    ...gitPaths(ROOT, "diff", "--no-renames", "--name-only", "-z", mergeBase.stdout.trim(), "HEAD"),
    ...gitPaths(ROOT, "diff", "--no-renames", "--name-only", "-z", "--cached"),
    ...sources.uncommitted,
  ]);
}

function namedSources(paths: readonly string[], sources: SourceFiles): Set<string> {
  if (paths.length === 0) throw new Error("Name one or more source files: bun run test:related -- <source>...");
  const known = [...sources.blobs.keys(), ...sources.uncommitted];
  return new Set(
    paths.flatMap((path) => {
      const file = relative(ROOT, resolve(path)).split(sep).join("/");
      const found = known.filter((candidate) => candidate === file || candidate.startsWith(`${file}/`));
      if (found.length === 0) throw new Error(`${path} is not a file or folder of this repository.`);
      return found;
    }),
  );
}

function splitArguments(args: readonly string[]): { paths: string[]; options: string[] } {
  const paths: string[] = [];
  const options: string[] = [];
  let valueExpected = false;
  for (const argument of args) {
    if (argument === "--") continue;
    if (valueExpected || argument.startsWith("-")) options.push(argument);
    else paths.push(argument);
    valueExpected = !valueExpected && FLAGS_WITH_VALUE.has(argument);
  }
  return { paths, options };
}

function matchesAny(path: string, globs: readonly string[]): boolean {
  return globs.some((glob) => matchesGlob(path, glob));
}

function runVitest(options: readonly string[], tests: readonly string[]): Promise<number> {
  return runCommand("node", [
    join(ROOT, "node_modules/vitest/vitest.mjs"),
    "run",
    ...options,
    ...tests.map((test) => join(ROOT, test)),
  ]);
}

function runPullRequestTests(options: readonly string[]): Promise<number> {
  const changed = new Set(gitPaths(ROOT, "diff", "--no-renames", "--name-only", "-z", "HEAD^1", "HEAD"));
  const fullRunInputs = [...changed].filter((path) => matchesAny(path, FULL_RUN_INPUTS));
  if (fullRunInputs.length > 0) {
    process.stdout.write(`Running every test file, because of ${fullRunInputs.join(", ")}.\n`);
    return runVitest(options, []);
  }
  const selected = selectTests(readSourceFiles(ROOT), changed);
  const tests = [...new Set([...selected, ...TESTS_OF_EVERY_PULL_REQUEST])];
  process.stdout.write(`Running ${tests.length} test files.\n`);
  return runVitest(options, tests);
}

async function main(): Promise<number> {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === "pull-request") return runPullRequestTests(rest);
  if (mode !== "changed" && mode !== "related") throw new Error("Use test:changed or test:related.");
  const { paths, options } = splitArguments(rest);
  const sources = readSourceFiles(ROOT);
  const changed = mode === "changed" ? changedSinceBase(sources) : namedSources(paths, sources);
  const shared = [...changed].filter((path) => matchesAny(path, NOTICE_FOR_EVERY_TEST));
  if (shared.length > 0) {
    process.stderr.write(
      `Every test can depend on ${shared.join(", ")}. ` +
        "Run the test files that it can affect with bun run test:desktop -- <path>.\n",
    );
  }
  const selected = selectTests(sources, changed);
  const tests = mode === "changed" && paths.length > 0 ? selected.filter((test) => containsAny(test, paths)) : selected;
  if (tests.length === 0) {
    process.stdout.write(`No test file imports the ${changed.size} changed or named files.\n`);
    return 0;
  }
  process.stdout.write(`Running ${tests.length} test files.\n`);
  return runVitest(["--maxWorkers=1", "--passWithNoTests", ...options], tests);
}

function containsAny(test: string, parts: readonly string[]): boolean {
  return parts.some((part) => test.includes(part));
}

if (import.meta.main) {
  process.exitCode = await main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  });
}
