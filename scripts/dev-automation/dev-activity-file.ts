import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface UsedDevApp {
  activityFile: string;
  remoteDebuggingPort: number;
}

export function devActivityFile(projectRoot: string, remoteDebuggingPort: number): string {
  return join(projectRoot, ".openbot-build", `dev-activity-${remoteDebuggingPort}`);
}

export function markDevActivity(activityFile: string): void {
  try {
    mkdirSync(dirname(activityFile), { recursive: true });
    writeFileSync(activityFile, "");
  } catch (error) {
    process.stderr.write(`Could not mark the dev app as used: ${error instanceof Error ? error.message : error}\n`);
  }
}
