import { createHash } from "node:crypto";
import { readdir, readFile as readFileText, realpath } from "node:fs/promises";
import { join } from "node:path";
import { GAME_ENGINE_VERSION, WEB_GAME_FILE } from "@openbot/contracts/game-studio";
import type { GameProject } from "../backend/agent/game-build";
import {
  isGameFile,
  MAX_ENTRIES,
  MAX_FILE_BYTES,
  readFile as readGameFile,
  skipFolder,
  validName,
} from "../backend/agent/game-source-files";
import { isMissingFileError } from "../backend/file-errors";
import { isPathInside } from "../backend/path-containment";

export const EXPORT_FILE = "export_presets.cfg";
const PAGE_FORMAT = "openbot-game-page-1";
const SCRIPT_FILE = /\.(?:gd|tscn|scn|tres|res)$/iu;
const COMPRESSED_RESOURCE = Buffer.from("RSCC");

export interface GameSource {
  path: string;
  bytes: Buffer;
}

export function sourceHash(files: GameSource[]) {
  const hash = createHash("sha256").update(`${PAGE_FORMAT}\n${GAME_ENGINE_VERSION}\n`);
  for (const { path, bytes } of files) hash.update(`${path}\n${createHash("sha256").update(bytes).digest("hex")}\n`);
  return hash.digest("hex");
}

function unescaped(text: string) {
  return text.replace(
    /\\(?:u([\da-fA-F]{4})|U([\da-fA-F]{6})|(.))/gsu,
    (_match, short?: string, long?: string, plain?: string) =>
      plain ?? String.fromCodePoint(Math.min(Number.parseInt(short ?? long ?? "0", 16), 0x10ffff)),
  );
}

export function editorScript(files: GameSource[]) {
  return files.find(({ path, bytes }) => {
    if (!SCRIPT_FILE.test(path)) return false;
    return bytes.subarray(0, 4).equals(COMPRESSED_RESOURCE) || unescaped(bytes.toString("utf8")).includes("@tool");
  })?.path;
}

export function readTextFile(path: string): Promise<string> {
  return readFileText(path, "utf8").catch((cause) => {
    if (isMissingFileError(cause)) return "";
    throw cause;
  });
}

export async function gameSources({ workspace, excludedFolders }: GameProject): Promise<GameSource[]> {
  const root = await realpath(workspace);
  const found: GameSource[] = [];
  let count = 0;
  const visit = async (folder: string) => {
    const entries = await readdir(join(root, folder), { withFileTypes: true });
    count += entries.length;
    if (count > MAX_ENTRIES) throw new Error("Too many project files.");
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = folder + entry.name;
      if (!validName(entry.name, entry.isDirectory())) continue;
      if (excludedFolders.some((dir) => isPathInside(dir, join(workspace, path)))) continue;
      if (entry.isDirectory() && !skipFolder(path)) await visit(`${path}/`);
      if (!entry.isFile() || !isGameFile(path) || path === WEB_GAME_FILE || path === EXPORT_FILE) continue;
      const bytes = await readGameFile(join(root, path), MAX_FILE_BYTES);
      if (bytes) found.push({ path, bytes });
    }
  };
  await visit("");
  return found;
}
