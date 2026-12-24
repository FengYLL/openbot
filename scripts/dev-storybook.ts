import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { withDevPortAllocation } from "./dev-automation/port-allocation";
import {
  conflictingDevStacks,
  type DevStackRecord,
  describeDevStack,
  heldDevStackPorts,
  removeDevStackRecord,
  writeDevStackRecord,
} from "./dev-automation/stack-registry";
import { stopGroupWhenSupervisorExits } from "./dev-automation/supervisor-guard";
import { type DevServerCommand, devServerCommand, devServerEnvironment } from "./dev-server-command";
import { findAvailablePort, stopOwnedProcesses } from "./dev-services";
import {
  keepStaticStorybook,
  STATIC_STORYBOOK_FOLDER,
  staticStorybookBuildCommand,
  staticStorybookIsCurrent,
  staticStorybookServerCommand,
  staticStorybookSourceKey,
} from "./static-storybook";
import { takeWorkSlot } from "./work-slots";

const logger = createOpenBotLogger("dev-storybook");

const scriptsRoot = dirname(fileURLToPath(import.meta.url));
const projectRoot = dirname(scriptsRoot);

export const DEFAULT_STORYBOOK_PORT = 6_006;

export interface StorybookInvocation {
  force: boolean;
  staticBuild: boolean;
  passthrough: string[];
}

export function parseStorybookInvocation(args: string[]): StorybookInvocation {
  const conflicting = args.find(
    (argument) => argument === "-p" || argument === "--port" || argument.startsWith("--port="),
  );
  if (conflicting) {
    throw new Error(
      "Storybook's port is allocated per worktree, so --port cannot be passed through. " +
        "Set OPENBOT_STORYBOOK_PORT to change where the search starts.",
    );
  }
  const staticBuild = args.includes("--static");
  const passthrough = args.filter((argument) => argument !== "--force" && argument !== "--static");
  const unsupported = passthrough.filter((argument) => argument !== "--no-open");
  if (staticBuild && unsupported.length > 0) {
    throw new Error(`The static Storybook does not support ${unsupported.join(" ")}.`);
  }
  return { force: args.includes("--force"), staticBuild, passthrough };
}

export function createStorybookStackRecord(port: number, supervisorPid: number, startedAt: number): DevStackRecord {
  return {
    services: ["storybook"],
    projectRoot,
    supervisorPid,
    startedAt,
    ports: [{ name: "storybook", port }],
    processes: [],
  };
}

function readPreferredPort(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return DEFAULT_STORYBOOK_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1_024 || port > 65_535) {
    throw new Error("OPENBOT_STORYBOOK_PORT must be an integer from 1024 to 65535.");
  }
  return port;
}

async function main(): Promise<void> {
  const { force, staticBuild, passthrough } = parseStorybookInvocation(process.argv.slice(2));

  const { port, stack } = await withDevPortAllocation(async (records) => {
    const conflicts = conflictingDevStacks(records, { projectRoot, services: ["storybook"] });
    if (conflicts.length > 0) {
      const detail = conflicts.map((record) => `- ${describeDevStack(record)}`).join("\n");
      if (!force) {
        throw new Error(
          `This worktree already runs Storybook:\n${detail}\n` +
            "Open that one, stop it with `bun run dev:stop`, or start beside it with --force.",
        );
      }
      logger.warn(`This worktree already runs Storybook:\n${detail}`);
    }
    const preferred = readPreferredPort(process.env.OPENBOT_STORYBOOK_PORT);
    const allocated = await findAvailablePort(preferred, new Set(), heldDevStackPorts(records));
    if (allocated !== preferred) logger.info(`Storybook port ${preferred} is busy. Using ${allocated}.`);
    const record = createStorybookStackRecord(allocated, process.pid, Date.now());
    writeDevStackRecord(record);
    return { port: allocated, stack: record };
  });

  const running = new Set<ChildProcess>();
  let stopping = false;
  const stopAll = async (signal: NodeJS.Signals): Promise<void> => {
    if (stopping) return;
    stopping = true;
    await stopOwnedProcesses([...running], signal);
    removeDevStackRecord(stack);
  };

  process.once("SIGINT", () => void stopAll("SIGTERM").then(() => process.exit(130)));
  process.once("SIGTERM", () => void stopAll("SIGTERM").then(() => process.exit(143)));
  process.once("SIGHUP", () => void stopAll("SIGTERM").then(() => process.exit(129)));

  const run = async (command: DevServerCommand, environment = process.env): Promise<number> => {
    const child = spawn(command.executable, command.args, {
      cwd: projectRoot,
      env: devServerEnvironment(environment),
      stdio: "inherit",
      detached: process.platform !== "win32",
    });
    running.add(child);
    const exited = once(child, "exit");
    stopGroupWhenSupervisorExits(child.pid, (error) =>
      logger.warn("Storybook will keep running if this script is killed:", error.message),
    );
    if (child.pid) {
      stack.processes = [{ name: "storybook", pid: child.pid, startedAt: Date.now() }];
      writeDevStackRecord(stack);
    }
    const [code] = await exited;
    if (stopping) return new Promise<never>(() => {});
    running.delete(child);
    return typeof code === "number" ? code : 1;
  };

  try {
    if (staticBuild) await prepareStaticStorybook(run);
    logger.info(`Storybook: http://localhost:${port}`);
    process.exitCode = staticBuild
      ? await run(staticStorybookServerCommand(projectRoot, port), {
          ...process.env,
          VITE_CONFIG_NATIVE_IGNORE_WARNING: "true",
        })
      : await run(
          devServerCommand(projectRoot, "storybook", ["dev", ...passthrough, "--port", String(port), "--exact-port"]),
        );
  } finally {
    if (!stopping) removeDevStackRecord(stack);
  }
}

async function prepareStaticStorybook(
  run: (command: DevServerCommand, environment: NodeJS.ProcessEnv) => Promise<number>,
): Promise<void> {
  if (staticStorybookIsCurrent(projectRoot, staticStorybookSourceKey(projectRoot))) {
    logger.info(`No source file changed. Using the build in ${STATIC_STORYBOOK_FOLDER}.`);
    return;
  }
  const slot = await takeWorkSlot("build");
  try {
    const key = staticStorybookSourceKey(projectRoot);
    logger.info("Building all stories. The server starts after the build.");
    const exitCode = await run(staticStorybookBuildCommand(projectRoot), {
      ...process.env,
      NODE_ENV: "development",
      STORYBOOK_DISABLE_TELEMETRY: "1",
    });
    if (exitCode !== 0) throw new Error(`The Storybook build stopped with code ${exitCode}.`);
    const changedDuringBuild = staticStorybookSourceKey(projectRoot) !== key;
    if (changedDuringBuild) logger.warn("A source file changed during the build. The next start builds again.");
    keepStaticStorybook(projectRoot, changedDuringBuild ? null : key);
  } finally {
    slot.release();
  }
}

const invokedFile = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedFile === fileURLToPath(import.meta.url)) {
  void main().catch((error) => {
    logger.error(error instanceof Error ? error.message : toLogValue(error));
    process.exitCode = 1;
  });
}
