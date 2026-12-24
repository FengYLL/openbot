import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type DevServerCommand, devServerCommand } from "./dev-server-command";
import { readSourceFiles } from "./source-files";

export const STATIC_STORYBOOK_FOLDER = ".openbot-build/storybook-static";

const NEW_BUILD_FOLDER = `${STATIC_STORYBOOK_FOLDER}-new`;
const SOURCE_KEY_FILE = "source-key.txt";
const BUILD_HEAP_MB = "4096";
const FOLDERS_WITHOUT_STORY_SOURCES = [".agents/", ".github/", "changelog.d/", "docs/", "scripts/"];

export function staticStorybookSourceKey(root: string): string {
  const { blobs, uncommitted, deleted } = readSourceFiles(root);
  const key = createHash("sha256").update(`docgen ${process.env.OPENBOT_STORYBOOK_DOCGEN ?? ""}\n`);
  for (const path of [...new Set([...blobs.keys(), ...uncommitted])].sort()) {
    if (deleted.has(path) || FOLDERS_WITHOUT_STORY_SOURCES.some((folder) => path.startsWith(folder))) continue;
    key.update(`${path}\n`);
    key.update(uncommitted.has(path) ? readFileSync(join(root, path)) : (blobs.get(path) ?? ""));
    key.update("\n");
  }
  return key.digest("hex");
}

export function staticStorybookIsCurrent(root: string, key: string): boolean {
  const keyFile = join(root, STATIC_STORYBOOK_FOLDER, SOURCE_KEY_FILE);
  return existsSync(keyFile) && readFileSync(keyFile, "utf8") === key;
}

export function staticStorybookBuildCommand(root: string): DevServerCommand {
  return devServerCommand(root, "storybook", ["build", "--test", "--quiet", "--output-dir", NEW_BUILD_FOLDER], {
    OPENBOT_DEV_SERVER_HEAP_MB: BUILD_HEAP_MB,
  });
}

export function keepStaticStorybook(root: string, key: string | null): void {
  const kept = join(root, STATIC_STORYBOOK_FOLDER);
  const built = join(root, NEW_BUILD_FOLDER);
  if (key !== null) writeFileSync(join(built, SOURCE_KEY_FILE), key);
  rmSync(kept, { recursive: true, force: true });
  renameSync(built, kept);
}

export function staticStorybookServerCommand(root: string, port: number): DevServerCommand {
  return devServerCommand(root, "vite", [
    "preview",
    "--config",
    ".storybook/static-server.config.ts",
    "--outDir",
    STATIC_STORYBOOK_FOLDER,
    "--port",
    String(port),
    "--strictPort",
  ]);
}
