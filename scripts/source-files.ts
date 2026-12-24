import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

export interface SourceFiles {
  root: string;
  blobs: ReadonlyMap<string, string>;
  uncommitted: ReadonlySet<string>;
  deleted: ReadonlySet<string>;
}

export function readSourceFiles(root: string): SourceFiles {
  const blobs = new Map<string, string>();
  for (const entry of gitPaths(root, "ls-files", "-s", "-z")) {
    const [, blob, path] = /^\d+ ([0-9a-f]+) \d\t(.+)$/su.exec(entry) ?? [];
    if (blob && path) blobs.set(path, blob);
  }
  const untracked = gitPaths(root, "ls-files", "--others", "--exclude-standard", "-z");
  const edited = gitPaths(root, "diff", "--no-renames", "--name-only", "-z");
  const removed = [
    ...gitPaths(root, "diff", "--no-renames", "--name-only", "--diff-filter=D", "-z", "HEAD"),
    ...gitPaths(root, "diff", "--no-renames", "--name-only", "--diff-filter=D", "-z"),
  ];
  return {
    root,
    blobs,
    uncommitted: new Set([...untracked, ...edited].filter((path) => !isFolder(join(root, path)))),
    deleted: new Set(removed.filter((path) => !existsSync(join(root, path)))),
  };
}

function isFolder(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

export function gitPaths(root: string, ...args: string[]): string[] {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout.split("\0").filter(Boolean);
}
