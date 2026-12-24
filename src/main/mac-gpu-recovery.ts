import { createOpenBotLogger } from "@openbot/logging";
import { app } from "electron";

const CRASH_LIMIT_OFF = "disable-gpu-process-crash-limit";
const FAILURE_LIMIT = 6;
const FAILURE_WINDOW_MS = 10 * 60_000;
const WEB_GRAPHICS_BLOCK_MS = 125_000;

const logger = createOpenBotLogger("mac-gpu");

let failures: number[] = [];
let recovers = false;

export function webGraphicsReturnSoon(): boolean {
  const last = failures.at(-1);
  return recovers && last !== undefined && performance.now() - last < WEB_GRAPHICS_BLOCK_MS;
}

export function configureMacGpu({ ownsInstance }: { ownsInstance: boolean }): void {
  if (process.platform !== "darwin" || !ownsInstance) return;
  recovers = true;
  app.commandLine.appendSwitch(CRASH_LIMIT_OFF);
  let quitting = false;
  app.once("before-quit", () => {
    quitting = true;
  });
  app.on("child-process-gone", (_event, { type, reason, exitCode }) => {
    if (quitting || !recovers || type !== "GPU" || reason === "clean-exit") return;
    const now = performance.now();
    failures = [...failures.filter((at) => now - at < FAILURE_WINDOW_MS), now];
    const stopped = `The GPU process stopped (${reason}, exit code ${exitCode}).`;
    if (failures.length < FAILURE_LIMIT) {
      logger.warn(`${stopped} It starts again.`);
      return;
    }
    recovers = false;
    app.commandLine.removeSwitch(CRASH_LIMIT_OFF);
    logger.warn(
      `${stopped} It stopped ${FAILURE_LIMIT} times in 10 minutes, so OpenBot renders on the CPU after the next failure.`,
    );
  });
}
