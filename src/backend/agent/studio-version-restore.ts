import { realpath, rename, unlink } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { isStudioVersionId } from "@openbot/contracts/game-studio";
import { Effect } from "effect";
import git from "isomorphic-git";
import { writeFileAtomically } from "../atomic-json-file";
import { isMissingFileError } from "../file-errors";
import { MAX_FILE_BYTES, readFile } from "./game-source-files";
import type { StudioHistoryRequest } from "./studio-history";
import { buildTree, checkVersionPath, historyStorage, isSameName, REF, versionFiles } from "./studio-version-files";

const MARKER = "pending-restore";
type Files = Map<string, string>;

async function optional<T>(operation: Promise<T>) {
  return operation.catch((cause) => {
    if (isMissingFileError(cause)) return undefined;
    throw cause;
  });
}

async function blob(gitdir: string, oid: string) {
  const { blob: bytes } = await git.readBlob({ ...historyStorage(gitdir), oid });
  if (bytes.length > MAX_FILE_BYTES || (await git.hashBlob({ object: bytes })).oid !== oid)
    throw new Error("Invalid game file.");
  return bytes;
}

async function hasOtherCaseName(workspace: string, path: string, known: (file: string) => boolean) {
  const actual = await realpath(path);
  const file = relative(await realpath(workspace), actual).replaceAll("\\", "/");
  return actual !== path && isSameName(actual, path) && known(file);
}

async function currentFile(request: StudioHistoryRequest, file: string, known: (file: string) => boolean) {
  const path = await checkVersionPath(request, file);
  const bytes = await optional(readFile(path, MAX_FILE_BYTES));
  if (bytes === null && !(await hasOtherCaseName(request.workspace, path, known)))
    throw new Error("Invalid project file.");
  return { path, oid: bytes ? (await git.hashBlob({ object: bytes })).oid : undefined };
}

async function matchFolderNames(workspace: string, file: string) {
  let folder = await realpath(workspace);
  for (const name of dirname(file).split("/")) {
    folder = join(folder, name);
    const actual = await optional(realpath(folder));
    if (actual === undefined) return;
    if (actual !== folder) await rename(actual, folder);
  }
}

async function applyFiles(
  request: StudioHistoryRequest,
  from: Files,
  to: Files,
  phase: "check" | "restore" | "recover",
) {
  const known = (file: string) => from.has(file) || to.has(file);
  for (const file of new Set([...from.keys(), ...to.keys()])) {
    const expected = from.get(file);
    const target = to.get(file);
    if (expected === target) continue;
    const bytes = target ? await blob(request.gitdir, target) : undefined;
    const { path, oid } = await currentFile(request, file, known);
    if (oid !== expected) {
      if (phase === "recover") continue;
      throw new Error("Project changed.");
    }
    if (phase === "check") continue;
    if (bytes) {
      await matchFolderNames(request.workspace, file);
      await Effect.runPromise(writeFileAtomically(path, bytes, { createDirectory: true }));
    } else await unlink(path);
  }
}

export async function recoverRestore(request: StudioHistoryRequest, head?: string) {
  const { gitdir } = request;
  const marker = join(await realpath(gitdir), MARKER);
  const pending = await optional(readFile(marker, 256));
  if (pending === undefined) return;
  if (!pending) throw new Error("Invalid restore marker.");
  const [before, after] = pending.toString("utf8").split("\n");
  if (!isStudioVersionId(before) || !isStudioVersionId(after) || (head !== before && head !== after))
    throw new Error("Invalid restore marker.");
  if (head === before) {
    const storage = historyStorage(gitdir);
    const { commit } = await git.readCommit({ ...storage, oid: after });
    if (commit.parent[0] !== before) throw new Error("Invalid restore parent.");
    const original = (await git.readCommit({ ...storage, oid: before })).commit;
    await applyFiles(
      request,
      await versionFiles(gitdir, commit.tree),
      await versionFiles(gitdir, original.tree),
      "recover",
    );
  }
  await unlink(marker);
}

export async function restoreVersion(
  request: StudioHistoryRequest,
  before: string,
  after: string,
  fromTree: string,
  toTree: string,
) {
  const { gitdir } = request;
  const from = await versionFiles(gitdir, fromTree);
  const to = await versionFiles(gitdir, toTree);
  await applyFiles(request, from, to, "check");
  const { fs } = historyStorage(gitdir);
  await fs.promises.writeFile(join(gitdir, MARKER), [before, after].join("\n"));
  try {
    await applyFiles(request, from, to, "restore");
    if ((await buildTree(request, toTree)) !== toTree) throw new Error("Project changed.");
    await fs.promises.writeFile(join(gitdir, REF), `${after}\n`);
  } catch (cause) {
    await recoverRestore(request, before);
    throw cause;
  }
  await recoverRestore(request, after);
}
