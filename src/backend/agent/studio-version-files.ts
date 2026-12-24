import { promises } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { Effect } from "effect";
import ignore from "ignore";
import git, { type TreeEntry } from "isomorphic-git";
import { writeFileAtomically } from "../atomic-json-file";
import { isMissingFileError } from "../file-errors";
import { isPathInside } from "../path-containment";
import { isGameFile, MAX_ENTRIES, MAX_FILE_BYTES, readFile, skipFolder, validName } from "./game-source-files";
import type { StudioHistoryRequest } from "./studio-history";

export function historyStorage(gitdir: string) {
  return {
    fs: {
      promises: {
        ...promises,
        writeFile: (path: string, content: string | Uint8Array) =>
          Effect.runPromise(writeFileAtomically(path, content, { createDirectory: true, temporaryDirectory: gitdir })),
      },
    },
    gitdir,
  };
}
export const REF = "refs/heads/main";

type Exclude = (path: string) => boolean;

async function ignoreRules(directory: string, folder: string, excluded: Exclude): Promise<Exclude> {
  const content = await readFile(join(directory, ".gitignore"), 1024 * 1024);
  if (!content) throw new Error("Invalid ignore file.");
  const rules = ignore().add(content.toString("utf8"));
  return (path) => {
    const match = rules.test(path.slice(folder.length));
    return match.ignored || (!match.unignored && excluded(path));
  };
}

export async function buildTree(request: StudioHistoryRequest, previous: string | undefined) {
  const { workspace, gitdir, excludedFolders } = request;
  const root = await realpath(workspace);
  const { fs } = historyStorage(gitdir);
  let count = 0;
  async function visit(folder: string, oldTree: string | undefined, excluded: Exclude): Promise<string | undefined> {
    const directory = resolve(root, folder);
    if ((await realpath(directory)) !== directory) throw new Error("The project folder changed.");
    const files = await readdir(directory, { withFileTypes: true });
    count += files.length;
    if (count > MAX_ENTRIES) throw new Error("Too many project files.");
    const skip = files.some((file) => file.name === ".gitignore")
      ? await ignoreRules(directory, folder, excluded)
      : excluded;
    const last = oldTree ? (await git.readTree({ fs, gitdir, oid: oldTree })).tree : [];
    const prior = new Map(last.map((entry) => [entry.path, entry]));
    const tree: TreeEntry[] = [];
    for (const file of files) {
      const { name } = file;
      if (!validName(name, file.isDirectory())) continue;
      const path = folder + name;
      if (excludedFolders.some((dir) => isPathInside(dir, join(workspace, path)))) continue;
      const old = prior.get(name);
      if (file.isDirectory()) {
        if (skipFolder(path) || skip(`${path}/`)) continue;
        const oid = await visit(`${path}/`, old?.type === "tree" ? old.oid : undefined, skip);
        if (oid) tree.push({ path: name, mode: "040000", type: "tree", oid });
      } else if (file.isFile() && isGameFile(name) && !skip(path)) {
        const blob = await readFile(join(directory, name), MAX_FILE_BYTES);
        if (!blob) continue;
        const unchanged = old?.type === "blob" && (await git.hashBlob({ object: blob })).oid === old.oid;
        const oid = unchanged ? old.oid : await git.writeBlob({ fs, gitdir, blob });
        tree.push({ path: name, mode: "100644", type: "blob", oid });
      }
    }
    return tree.length || (!folder && previous) ? git.writeTree({ fs, gitdir, tree }) : undefined;
  }
  return visit("", previous, () => false);
}

export function isSameName(actual: string, expected: string) {
  return actual.toLowerCase() === expected.toLowerCase();
}

export async function checkVersionPath(request: StudioHistoryRequest, file: string) {
  const { workspace, excludedFolders } = request;
  const isExcluded = (path: string) => excludedFolders.some((dir) => isPathInside(dir, join(workspace, path)));
  if (isExcluded(file)) throw new Error("File excluded.");
  const root = await realpath(workspace);
  let skip: Exclude = () => false;
  let folder = "";
  for (const part of file.split("/")) {
    const path = folder + part;
    if (!validName(part, path !== file)) throw new Error("Invalid file name.");
    const directory = resolve(root, folder);
    const info = await lstat(directory).catch((cause) => {
      if (isMissingFileError(cause)) return undefined;
      throw cause;
    });
    if (info) {
      const actual = await realpath(directory);
      if (!info.isDirectory() || !isSameName(actual, directory) || isExcluded(relative(root, actual)))
        throw new Error("Invalid project folder.");
      skip = await ignoreRules(directory, folder, skip).catch((cause) => {
        if (isMissingFileError(cause)) return skip;
        throw cause;
      });
    }
    if (path === file ? skip(path) : skipFolder(path) || skip(`${path}/`)) throw new Error("File excluded.");
    folder = `${path}/`;
  }
  return join(root, file);
}

export async function versionFiles(gitdir: string, tree: string) {
  const files = new Map<string, string>();
  const storage = historyStorage(gitdir);
  let count = 0;
  async function visit(oid: string, folder: string) {
    for (const entry of (await git.readTree({ ...storage, oid })).tree) {
      if (++count > MAX_ENTRIES || !validName(entry.path, entry.type === "tree"))
        throw new Error("Invalid game version.");
      const path = folder + entry.path;
      if (entry.type === "tree" && entry.mode === "040000" && !skipFolder(path)) {
        await visit(entry.oid, `${path}/`);
      } else if (entry.type === "blob" && entry.mode === "100644" && isGameFile(entry.path)) {
        files.set(path, entry.oid);
      } else throw new Error("Invalid game file.");
    }
  }
  await visit(tree, "");
  return files;
}
