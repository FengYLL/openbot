import { spawn } from "node:child_process";
import { bundlerEnvironment } from "./dev-server-command";
import { takeWorkSlot, type WorkKind } from "./work-slots";

const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

async function runWithWorkSlot(kind: WorkKind, command: string, args: readonly string[]): Promise<number> {
  const slot = await takeWorkSlot(kind);
  try {
    return await runCommand(command, args);
  } finally {
    slot.release();
  }
}

export function runCommand(command: string, args: readonly string[]): Promise<number> {
  return new Promise((resolveExit, reject) => {
    const child = spawn(command, args, { stdio: "inherit", env: bundlerEnvironment(process.env) });
    const forward = (signal: NodeJS.Signals) => child.kill(signal);
    for (const signal of STOP_SIGNALS) process.on(signal, forward);
    const stopForwarding = () => {
      for (const signal of STOP_SIGNALS) process.off(signal, forward);
    };
    child.once("error", (error) => {
      stopForwarding();
      reject(error);
    });
    child.once("exit", (code) => {
      stopForwarding();
      resolveExit(code ?? 1);
    });
  });
}

if (import.meta.main) {
  const [kind, command, ...args] = process.argv.slice(2);
  if (kind !== "build" || !command) {
    process.stderr.write("Usage: bun scripts/with-work-slot.ts build <command> [<argument>...]\n");
    process.exit(2);
  }
  process.exit(await runWithWorkSlot(kind, command, args));
}
