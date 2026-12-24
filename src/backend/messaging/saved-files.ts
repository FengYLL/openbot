import { createHash } from "node:crypto";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";

export const SAVED_FILES_MAX_BYTES = 2 * 1024 ** 3;
const PART_SUFFIX = ".part";
const PART_FILE_MAX_AGE_MS = 60 * 60_000;
const NAME_CHARACTERS = 100;
const NAME_BYTES = 200;

export class SavedMessagingFiles {
  readonly #root: string;
  readonly #now: () => number;

  constructor(root: string, now: () => number = Date.now) {
    this.#root = resolve(root);
    this.#now = now;
  }

  folder(connectionId: string): string {
    return join(this.#root, connectionId);
  }

  delete(connectionId: string): void {
    rmSync(this.folder(connectionId), { recursive: true, force: true });
  }

  deletePaths(paths: readonly string[]): void {
    for (const path of paths) if (this.owns(path)) rmSync(path, { force: true });
  }

  owns(path: string): boolean {
    return resolve(path).startsWith(`${this.#root}${sep}`);
  }

  prune(savedBefore: number): void {
    if (!existsSync(this.#root)) return;
    const partsBefore = this.#now() - PART_FILE_MAX_AGE_MS;
    for (const folder of readdirSync(this.#root, { withFileTypes: true })) {
      if (!folder.isDirectory()) continue;
      for (const file of readdirSync(join(this.#root, folder.name), { withFileTypes: true })) {
        if (!file.isFile()) continue;
        const path = join(this.#root, folder.name, file.name);
        const before = file.name.endsWith(PART_SUFFIX) ? partsBefore : savedBefore;
        const modified = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
        if (modified !== undefined && modified < before) rmSync(path, { force: true });
      }
    }
  }
}

export function savedFileName(id: string, fileName: string): string {
  const hash = createHash("sha256").update(id).digest("hex").slice(0, 16);
  const characters = [...fileName.replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^[._]+/u, "")].slice(-NAME_CHARACTERS);
  while (Buffer.byteLength(characters.join("")) > NAME_BYTES) characters.shift();
  const name = characters.join("").replace(/\.part$/u, `${PART_SUFFIX}_`);
  return `${hash}-${name || "file"}`;
}
