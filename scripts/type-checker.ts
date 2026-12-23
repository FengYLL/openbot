import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism, homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import tsrsPackage from "tsrs/package.json" with { type: "json" };

const ROOT = resolve(import.meta.dirname, "..");
const SLOT_FOLDER = join(homedir(), ".cache", "openbot", "typecheck-slots");
const SLOT_COUNT = Math.max(1, Math.floor(availableParallelism() / 4));
const DECLARATION_ONLY_ERRORS = new Set(["TS2742", "TS2883", "TS4023", "TS4029", "TS4058", "TS7056"]);
const LOW_CPU_OPTIONS = ["--checkers", "1", "--checkerAssignment", "go"];

function hasTsrsBinary(): boolean {
  const platformPackage = `@tsrs/${process.platform}-${process.arch}`;
  return Object.keys(tsrsPackage.optionalDependencies).some(
    (name) => name === platformPackage || name.startsWith(`${platformPackage}-`),
  );
}

export function typeCheckerScript(): string {
  if (!hasTsrsBinary()) return resolve(ROOT, "node_modules/typescript/bin/tsc");
  const packageFolder = dirname(createRequire(import.meta.url).resolve("tsrs/package.json"));
  return join(packageFolder, tsrsPackage.bin.tsrs);
}

function runTypeChecker(args: string[]): number {
  const result = spawnSync(process.execPath, [typeCheckerScript(), ...args], { stdio: "inherit" });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function tryToLock(slot: number): DatabaseSync | null {
  const database = new DatabaseSync(join(SLOT_FOLDER, `${slot}.sqlite`));
  try {
    database.exec("BEGIN EXCLUSIVE");
    return database;
  } catch (error) {
    database.close();
    if (!(error instanceof Error && error.message.includes("locked"))) throw error;
    return null;
  }
}

async function waitForSlot(): Promise<DatabaseSync> {
  mkdirSync(SLOT_FOLDER, { recursive: true });
  for (;;) {
    for (let slot = 0; slot < SLOT_COUNT; slot += 1) {
      const lock = tryToLock(slot);
      if (lock) return lock;
    }
    await sleep(100);
  }
}

function plainProject(args: string[]): string | null {
  const [noEmit, projectFlag, project, ...others] = args;
  if (noEmit !== "--noEmit" || others.length > 0) return null;
  if (projectFlag === undefined) return "tsconfig.json";
  return projectFlag === "-p" && project !== undefined ? project : null;
}

function hasOnlyDeclarationErrors(output: string): boolean {
  const findings = output.split("\n").filter((line) => line !== "" && !line.startsWith(" "));
  return (
    findings.length > 0 &&
    findings.every((line) => DECLARATION_ONLY_ERRORS.has(/^.+\(\d+,\d+\): error (TS\d+): /.exec(line)?.[1] ?? ""))
  );
}

function checkWithSignatures(project: string): number {
  const name = basename(project, ".json");
  const cache = join(dirname(project), `${name}.signatures.tsbuildinfo`);
  const errorCache = join(dirname(project), `${name}.errors.tsbuildinfo`);
  const declarations = join(
    ROOT,
    "node_modules",
    ".cache",
    "typecheck",
    relative(ROOT, resolve(dirname(project))),
    name,
  );
  const shared = ["-p", project, "--incremental", ...LOW_CPU_OPTIONS];
  const declarationOptions = [
    "--noEmit",
    "false",
    "--declaration",
    "--emitDeclarationOnly",
    "--rootDir",
    ROOT,
    "--outDir",
    declarations,
  ];
  const result = spawnSync(
    process.execPath,
    [typeCheckerScript(), ...shared, ...declarationOptions, "--tsBuildInfoFile", cache, "--pretty", "false"],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  rmSync(declarations, { recursive: true, force: true });
  if (result.error) throw result.error;
  if (result.status === 0 || hasOnlyDeclarationErrors(result.stdout)) return 0;
  if (existsSync(cache)) copyFileSync(cache, errorCache);
  return runTypeChecker([...shared, "--noEmit", "--tsBuildInfoFile", errorCache]);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (process.env.CI || !hasTsrsBinary()) process.exit(runTypeChecker(args));
  const slot = await waitForSlot();
  const project = plainProject(args);
  const status = project === null ? runTypeChecker([...LOW_CPU_OPTIONS, ...args]) : checkWithSignatures(project);
  slot.close();
  process.exit(status);
}
