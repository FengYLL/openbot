import { open, read, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { app } from "electron";
import { stopStuckExitAfterLimit } from "../src/main/exit-watchdog";
import { startMainLog } from "../src/main/provider-log";
import { configureProbeProfile } from "./electron-probe-profile";

const LIBUV_THREADS = 4;

const { argument, userDataPath } = configureProbeProfile();
const hasLock = app.requestSingleInstanceLock();
const logs = join(userDataPath, "logs");
if (hasLock) {
  startMainLog(logs);
  stopStuckExitAfterLimit(logs);
}

void app.whenReady().then(() => {
  writeFileSync(argument("ready-file"), JSON.stringify({ pid: process.pid, hasLock }));
  if (!hasLock) {
    app.quit();
    return;
  }
  createInterface({ input: process.stdin }).on("line", (line) => {
    if (line === "stall") stallFileRequests(argument("fifo"));
    if (line === "quit") app.quit();
    if (line === "exit") app.exit(0);
    if (line === "process-exit") process.exit(0);
  });
});

function stallFileRequests(path: string): void {
  for (let thread = 0; thread < LIBUV_THREADS; thread++) {
    if (process.platform !== "win32") {
      open(path, "r", () => undefined);
      continue;
    }
    open(path, "r", (error, descriptor) => {
      if (!error) read(descriptor, Buffer.alloc(1), 0, 1, null, () => undefined);
    });
  }
}
