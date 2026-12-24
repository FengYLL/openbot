import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { app, type Details, powerMonitor } from "electron";
import { isMissingFileError } from "../backend/file-errors";
import { usesX11Windows } from "./linux-wayland-output";
import { countCrashDumps } from "./run-marker";

const GPU_START_FILE = "gpu-start.json";
const GPU_CRASH_FILE = "gpu-crash.json";
const GPU_RESTART_LOOP_FILE = "gpu-restart-loop.json";
const GPU_RECORD_VERSION = 2;
const STARTUP_GRACE_MS = 30_000;
const GPU_EXIT_ON_CONTEXT_LOST = 34 << 8;
const GPU_RESTART_LOOP_LIMIT = 10;
const GPU_RESTART_LOOP_WINDOW_MS = 60_000;

const logger = createOpenBotLogger("linux-gpu");

type GpuFailurePlatform = "wayland" | "x11";

interface GpuFailureRecord {
  chromium: string;
  retried: boolean;
  platform: GpuFailurePlatform | undefined;
  writtenAt: number;
}

interface UnfinishedStart extends GpuFailureRecord {
  crashed: boolean;
}

const accelerationByReason = {
  default: true,
  server: true,
  "not-linux": true,
  "environment-on": true,
  "environment-off": false,
  "unfinished-start": false,
  "unfinished-start-retry": true,
  "gpu-process-crash": false,
  "wayland-gpu-process-crash": true,
  "server-gpu-restart-loop": false,
};

export type LinuxGpuMode = {
  reason: keyof typeof accelerationByReason;
  hardwareAcceleration: boolean;
};

function gpuMode(reason: LinuxGpuMode["reason"]): LinuxGpuMode {
  return { reason, hardwareAcceleration: accelerationByReason[reason] };
}

function resolveLinuxGpuMode(input: {
  platform: NodeJS.Platform;
  server: boolean;
  disableGpu: string | undefined;
  chromiumMajor: string;
  windowPlatform: GpuFailurePlatform;
  movedForSoftwareRendering: boolean;
  crash: GpuFailureRecord | undefined;
  unfinishedStart: UnfinishedStart | undefined;
  restartLoop: GpuFailureRecord | undefined;
}): LinuxGpuMode {
  const { platform, server, disableGpu, chromiumMajor, unfinishedStart, restartLoop } = input;
  if (platform !== "linux") return gpuMode("not-linux");
  switch (disableGpu) {
    case "1":
      return gpuMode("environment-off");
    case "0":
      if (!server) return gpuMode("environment-on");
  }
  if (server) return gpuMode(restartLoop?.chromium === chromiumMajor ? "server-gpu-restart-loop" : "server");
  const crash = input.crash?.chromium === chromiumMajor ? input.crash : undefined;
  const crashPlatform = crash?.platform ?? (input.movedForSoftwareRendering ? "wayland" : "x11");
  if (crash && (input.windowPlatform === "wayland" || crashPlatform === "x11")) return gpuMode("gpu-process-crash");
  if (crash && (unfinishedStart?.chromium !== chromiumMajor || unfinishedStart.writtenAt <= crash.writtenAt))
    return gpuMode("wayland-gpu-process-crash");
  if (unfinishedStart?.chromium !== chromiumMajor) return gpuMode("default");
  return gpuMode(unfinishedStart.crashed || unfinishedStart.retried ? "unfinished-start" : "unfinished-start-retry");
}

export type ConfigureLinuxGpuOptions = {
  server: boolean;
  ownsInstance: boolean;
  userDataPath: string;
  movedForSoftwareRendering: boolean;
  startConfirmMs?: number;
};

export function readLinuxGpuMode(
  userDataPath: string,
  server: boolean,
  movedForSoftwareRendering: boolean,
): LinuxGpuMode {
  const linux = process.platform === "linux" && !server;
  return resolveLinuxGpuMode({
    platform: process.platform,
    server,
    disableGpu: process.env.OPENBOT_DISABLE_GPU,
    chromiumMajor: chromiumMajorVersion(),
    windowPlatform: windowPlatform(),
    movedForSoftwareRendering,
    crash: linux ? readGpuFailure(join(userDataPath, GPU_CRASH_FILE)) : undefined,
    unfinishedStart: linux ? readUnfinishedStart(join(userDataPath, GPU_START_FILE)) : undefined,
    restartLoop:
      process.platform === "linux" && server ? readGpuFailure(join(userDataPath, GPU_RESTART_LOOP_FILE)) : undefined,
  });
}

export function configureLinuxGpu({
  userDataPath,
  server,
  ownsInstance,
  movedForSoftwareRendering,
  startConfirmMs,
}: ConfigureLinuxGpuOptions): LinuxGpuMode {
  const mode = readLinuxGpuMode(userDataPath, server, movedForSoftwareRendering);
  if (process.platform !== "linux") return mode;

  if (mode.reason !== "environment-off" && mode.reason !== "server-gpu-restart-loop") {
    app.commandLine.appendSwitch("enable-unsafe-swiftshader");
  }
  if (mode.reason === "server") {
    startGpuProcessOnSwiftShader(ownsInstance, join(userDataPath, GPU_RESTART_LOOP_FILE));
    return mode;
  }
  if (!mode.hardwareAcceleration) {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch("disable-gpu-process-crash-limit");
    if (ownsInstance) {
      quitOnGpuRestartLoop();
      if (mode.reason === "gpu-process-crash" || mode.reason === "unfinished-start") {
        const marker = join(userDataPath, mode.reason === "unfinished-start" ? GPU_START_FILE : GPU_CRASH_FILE);
        logger.warn(
          `Using software rendering (${mode.reason}). Remove ${marker} or set OPENBOT_DISABLE_GPU=0 to retry hardware acceleration.`,
        );
      }
      if (mode.reason === "server-gpu-restart-loop") {
        logger.warn(
          `WebGL is off because the GPU process stopped in a loop. Remove ${join(userDataPath, GPU_RESTART_LOOP_FILE)} to try it again.`,
        );
      }
    }
  } else if (ownsInstance) {
    monitorGpu(userDataPath, mode, movedForSoftwareRendering, startConfirmMs ?? STARTUP_GRACE_MS);
  }
  return mode;
}

function monitorGpu(
  userDataPath: string,
  mode: LinuxGpuMode,
  movedForSoftwareRendering: boolean,
  confirmAfterMs: number,
): void {
  const chromiumMajor = chromiumMajorVersion();
  const crashPath = join(userDataPath, GPU_CRASH_FILE);
  if (mode.reason === "unfinished-start-retry") {
    logger.warn("The previous start stopped before it was confirmed, with no crash dump. The GPU gets one more start.");
  }
  const startPath = join(userDataPath, GPU_START_FILE);
  writeGpuFailure(startPath, chromiumMajor, { retried: mode.reason === "unfinished-start-retry" });
  const confirmStart = () => removeFile(startPath);
  void app.whenReady().then(() =>
    setTimeout(() => {
      confirmStart();
      if (movedForSoftwareRendering) blameWaylandForOldCrash(crashPath, chromiumMajor);
    }, confirmAfterMs),
  );
  app.once("before-quit", confirmStart);
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  app.once("before-quit", stop);
  void app.whenReady().then(() => powerMonitor.on("shutdown", stop));
  app.on("child-process-gone", (_, details) => {
    if (stopping || !isGpuFailure(details)) return;
    logger.warn(`GPU failure: ${details.reason} (exit code ${details.exitCode}).`);
    recordGpuCrash(crashPath, chromiumMajor);
  });
}

function recordGpuCrash(crashPath: string, chromiumMajor: string): void {
  const previous = readGpuFailure(crashPath);
  if (previous?.chromium === chromiumMajor && previous.platform === "x11") return;
  writeGpuFailure(crashPath, chromiumMajor, { platform: windowPlatform() });
}

function blameWaylandForOldCrash(crashPath: string, chromiumMajor: string): void {
  const crash = readGpuFailure(crashPath);
  if (crash?.chromium !== chromiumMajor || crash.platform !== undefined) return;
  writeGpuFailure(crashPath, chromiumMajor, { platform: "wayland" });
}

function windowPlatform(): GpuFailurePlatform {
  return usesX11Windows() ? "x11" : "wayland";
}

function isGpuFailure({ type, reason, exitCode }: Details): boolean {
  if (type !== "GPU") return false;
  switch (reason) {
    case "abnormal-exit":
      return exitCode !== GPU_EXIT_ON_CONTEXT_LOST;
    case "launch-failed":
    case "crashed":
    case "oom":
      return true;
    default:
      return false;
  }
}

function startGpuProcessOnSwiftShader(ownsInstance: boolean, restartLoopPath: string): void {
  app.commandLine.appendSwitch("disable-gpu-compositing");
  app.commandLine.appendSwitch("use-gl", "angle");
  app.commandLine.appendSwitch("use-angle", "swiftshader-webgl");
  app.commandLine.appendSwitch("disable-gpu-process-crash-limit");
  if (ownsInstance) quitOnGpuRestartLoop(() => writeGpuFailure(restartLoopPath, chromiumMajorVersion()));
}

function quitOnGpuRestartLoop(recordLoop?: () => void): void {
  const exits: number[] = [];
  let quitting = false;
  app.once("before-quit", () => {
    quitting = true;
  });
  app.on("child-process-gone", (_event, details) => {
    if (quitting || details.type !== "GPU" || details.reason === "clean-exit") return;
    if (details.reason === "abnormal-exit" && details.exitCode === GPU_EXIT_ON_CONTEXT_LOST) return;
    const now = performance.now();
    while (exits.length > 0 && now - (exits[0] ?? now) >= GPU_RESTART_LOOP_WINDOW_MS) exits.shift();
    exits.push(now);
    if (exits.length < GPU_RESTART_LOOP_LIMIT) {
      logger.warn(`The GPU process stopped (${details.reason}, exit code ${details.exitCode}). It starts again.`);
      return;
    }
    quitting = true;
    logger.error(
      `The GPU process stopped ${GPU_RESTART_LOOP_LIMIT} times in ${GPU_RESTART_LOOP_WINDOW_MS / 1000} s, so OpenBot quits.`,
    );
    recordLoop?.();
    app.quit();
  });
}

function chromiumMajorVersion(): string {
  return process.versions.chrome?.split(".")[0] ?? "";
}

function readGpuFailure(path: string): GpuFailureRecord | undefined {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (isDynamicRecord(value) && value.version === GPU_RECORD_VERSION && isString(value.chromium)) {
      const platform = value.platform === "wayland" || value.platform === "x11" ? value.platform : undefined;
      return {
        chromium: value.chromium,
        retried: value.retried === true,
        platform,
        writtenAt: statSync(path).mtimeMs,
      };
    }
  } catch (error) {
    if (!(error instanceof SyntaxError) && !isMissingFileError(error)) {
      logger.warn(`Cannot read GPU record ${path}:`, toLogValue(error));
    }
  }
  return undefined;
}

function readUnfinishedStart(path: string): UnfinishedStart | undefined {
  const record = readGpuFailure(path);
  if (!record) return undefined;
  const crashDumps = countCrashDumps(app.getPath("crashDumps"), record.writtenAt, Number.POSITIVE_INFINITY);
  return { ...record, crashed: crashDumps > 0 };
}

function updateRecord(path: string, operation: "write" | "remove", update: () => void): void {
  try {
    update();
  } catch (error) {
    logger.warn(`Cannot ${operation} GPU record ${path}:`, toLogValue(error));
  }
}

function writeGpuFailure(
  path: string,
  chromiumMajor: string,
  { retried = false, platform }: Partial<Pick<GpuFailureRecord, "retried" | "platform">> = {},
): void {
  updateRecord(path, "write", () => {
    mkdirSync(dirname(path), { mode: 0o700, recursive: true });
    writeFileSync(
      path,
      JSON.stringify({
        version: GPU_RECORD_VERSION,
        chromium: chromiumMajor,
        ...(retried ? { retried } : {}),
        ...(platform ? { platform } : {}),
      }),
    );
  });
}

function removeFile(path: string): void {
  updateRecord(path, "remove", () => rmSync(path, { force: true }));
}
