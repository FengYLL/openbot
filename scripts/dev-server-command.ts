import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

export type DevServerPackage = "storybook" | "vite" | "electron-vite";

const DEFAULT_HEAP_LIMIT_MB = 1_536;
const MINIMUM_HEAP_LIMIT_MB = 512;

export interface DevServerCommand {
  executable: string;
  args: string[];
}

export function devServerCommand(
  root: string,
  name: DevServerPackage,
  args: readonly string[],
  environment: NodeJS.ProcessEnv = process.env,
): DevServerCommand {
  return {
    executable: "node",
    args: [
      `--max-old-space-size=${readHeapLimit(environment.OPENBOT_DEV_SERVER_HEAP_MB)}`,
      packageScript(root, name),
      ...args,
    ],
  };
}

export function bundlerEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { MIMALLOC_ALLOW_THP: "0", ...environment };
}

export function devServerEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { MIMALLOC_PURGE_DELAY: "0", ...bundlerEnvironment(environment) };
}

function packageScript(root: string, name: DevServerPackage): string {
  const manifestPath = resolveManifest(root, name);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const bin = isDynamicRecord(manifest) ? manifest.bin : undefined;
  const script = isDynamicRecord(bin) ? bin[name] : bin;
  if (!isString(script)) throw new Error(`${name} has no command in ${manifestPath}. Run bun install.`);
  return join(dirname(manifestPath), script);
}

function resolveManifest(root: string, name: DevServerPackage): string {
  try {
    return createRequire(join(root, "package.json")).resolve(`${name}/package.json`);
  } catch (error) {
    throw new Error(`${name} is missing. Run bun install.`, { cause: error });
  }
}

function readHeapLimit(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return DEFAULT_HEAP_LIMIT_MB;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < MINIMUM_HEAP_LIMIT_MB) {
    throw new Error(`OPENBOT_DEV_SERVER_HEAP_MB must be an integer of ${MINIMUM_HEAP_LIMIT_MB} or more.`);
  }
  return limit;
}
