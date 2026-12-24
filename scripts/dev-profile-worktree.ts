import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { developmentInstanceIdForWorktree } from "../src/main/development-profile";

const WORKTREE_FILE = "openbot-dev-worktree.txt";

export function saveProfileWorktree(profilePath: string, instanceId: string, projectRoot: string): void {
  if (instanceId !== developmentInstanceIdForWorktree(projectRoot)) return;
  mkdirSync(profilePath, { recursive: true, mode: 0o700 });
  writeFileSync(join(profilePath, WORKTREE_FILE), projectRoot);
}

export function readProfileWorktree(profilePath: string, instanceId: string): string | undefined {
  const file = join(profilePath, WORKTREE_FILE);
  if (!existsSync(file)) return undefined;
  const projectRoot = readFileSync(file, "utf8");
  return developmentInstanceIdForWorktree(projectRoot) === instanceId ? projectRoot : undefined;
}
