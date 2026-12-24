import { lstat, mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { PAGE_FILE_LIMIT } from "@openbot/contracts/chat-visual";
import {
  hasStudioGame,
  STUDIO_VERSIONS_PAGE,
  type StudioHistoryResult,
  type StudioVersion,
  WEB_GAME_FILE,
} from "@openbot/contracts/game-studio";
import { isUuidV4 } from "@openbot/contracts/validation";
import { Effect } from "effect";
import git, { type ReadCommitResult } from "isomorphic-git";
import { MAX_FILE_BYTES } from "./game-source-files";
import type { StudioHistoryRequest } from "./studio-history";
import { buildTree, checkVersionPath, historyStorage, REF } from "./studio-version-files";
import { recoverRestore, restoreVersion } from "./studio-version-restore";

const job: StudioHistoryRequest = workerData;
const storage = historyStorage(job.gitdir);
const { fs } = storage;

async function privateDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await lstat(path)).isDirectory()) throw new Error("Invalid history folder.");
}

async function copyReference(request: StudioHistoryRequest, reference: NonNullable<StudioHistoryRequest["reference"]>) {
  const { workspace, gitdir } = request;
  const { file, versionsBack, destination } = reference;
  const root = await realpath(workspace);
  await checkVersionPath(request, file);
  const commits = await git.log({ fs, gitdir, ref: REF, depth: versionsBack + 1 });
  const version = commits[versionsBack];
  if (!version) throw new Error("No earlier version.");
  const { blob } = await git.readBlob({ fs, gitdir, oid: version.oid, filepath: file });
  if (blob.length > MAX_FILE_BYTES) throw new Error("File too large.");
  await writeFile(join(root, destination), blob, { flag: "wx", mode: 0o600 });
}

async function commit(request: StudioHistoryRequest, tree: string, parent?: string, restoredFrom?: number) {
  const title = restoredFrom ? "Restore game version" : parent ? "Save game changes" : "Save the first game version";
  const detail = restoredFrom
    ? `Studio-Restore: ${restoredFrom}`
    : request.messageId
      ? `Studio-Message: ${request.messageId}`
      : undefined;
  return git.commit({
    ...storage,
    tree,
    ref: REF,
    parent: parent ? [parent] : [],
    noUpdateBranch: !!restoredFrom,
    author: { name: "App Studio", email: "studio@localhost" },
    message: [title, detail, request.trailer].filter(Boolean).join("\n\n"),
  });
}

function version(entry: ReadCommitResult, number: number): StudioVersion {
  const { message, committer } = entry.commit;
  const messageId = /^Studio-Message: ([a-z0-9._:-]{1,128})$/imu.exec(message)?.[1];
  const restoredFrom = Number(/^Studio-Restore: (\d+)$/mu.exec(message)?.[1]);
  return {
    id: entry.oid,
    number,
    savedAt: committer.timestamp * 1000,
    ...(messageId ? { messageId } : {}),
    ...(restoredFrom > 0 && restoredFrom < number ? { restoredFrom } : {}),
  };
}

async function preview(request: StudioHistoryRequest, entry: ReadCommitResult): Promise<StudioHistoryResult> {
  const { tree } = await git.readTree({ ...storage, oid: entry.commit.tree });
  const index = tree.find((item) => item.path === WEB_GAME_FILE && item.type === "blob");
  if (!index) return { kind: "empty" };
  await checkVersionPath(request, WEB_GAME_FILE);
  const { blob } = await git.readBlob({ ...storage, oid: index.oid });
  if (!blob.length || blob.length > PAGE_FILE_LIMIT) return { kind: "unavailable" };
  return { kind: "web", html: Buffer.from(blob).toString("utf8") };
}

async function history(
  request: StudioHistoryRequest,
  query: NonNullable<StudioHistoryRequest["history"]>,
  head?: string,
): Promise<StudioHistoryResult> {
  const { input, busy, canRestore } = query;
  const commits = head ? await git.log({ ...storage, ref: REF }) : [];
  if (input.kind === "list") {
    const start = input.before ? commits.findIndex((entry) => entry.oid === input.before) + 1 : 0;
    if (input.before && !start) return { kind: "changed" };
    const items = commits
      .slice(start, start + STUDIO_VERSIONS_PAGE)
      .map((entry, i) => version(entry, commits.length - start - i));
    return { kind: "versions", items, older: start + items.length < commits.length, canRestore, busy };
  }
  const i = commits.findIndex((entry) => entry.oid === input.version);
  const target = commits[i];
  const latest = commits[0];
  if (!target || !latest || !head) return { kind: "unavailable" };
  if (input.kind === "preview") return preview(request, target);
  if (!canRestore) return { kind: "unavailable" };
  if (busy) return { kind: "busy" };
  if (input.current !== head || input.version === head) return { kind: "changed" };
  const current = await buildTree(request, latest.commit.tree);
  if (!current) return { kind: "unavailable" };
  if (current !== latest.commit.tree) {
    await commit(request, current, head);
    return { kind: "changed" };
  }
  const next = await commit(request, target.commit.tree, head, commits.length - i);
  await restoreVersion(request, head, next, current, target.commit.tree);
  return { kind: "restored", version: next, previous: head };
}

async function run(request: StudioHistoryRequest): Promise<StudioHistoryResult | undefined> {
  const { gitdir, history: query } = request;
  if (!(await lstat(request.workspace)).isDirectory()) throw new Error("Invalid project folder.");
  await privateDirectory(dirname(gitdir));
  await privateDirectory(gitdir);
  const entries = await readdir(gitdir);
  for (const name of entries) {
    if (name.endsWith(".tmp") && isUuidV4(name.slice(0, -4))) await rm(join(gitdir, name), { force: true });
  }
  if (entries.includes("config") && !entries.includes("HEAD"))
    await fs.promises.writeFile(join(gitdir, "HEAD"), `ref: ${REF}\n`);
  await git.init({ fs, gitdir, bare: true, defaultBranch: "main", noHooks: true });
  const head = await git.resolveRef({ fs, gitdir, ref: REF }).catch((cause) => {
    if (cause instanceof git.Errors.NotFoundError) return undefined;
    throw cause;
  });
  await recoverRestore(request, head);
  if (request.reference) {
    await copyReference(request, request.reference);
    return;
  }
  if (query && (query.input.kind !== "list" || query.input.before || query.busy || !query.canRestore))
    return history(request, query, head);
  if (!head) {
    const names = await readdir(request.workspace);
    if (!hasStudioGame(names)) return query ? history(request, query) : undefined;
  }
  const previous = head ? (await git.readCommit({ ...storage, oid: head })).commit.tree : undefined;
  const tree = await buildTree(request, previous);
  const current = tree && tree !== previous ? await commit(request, tree, head) : head;
  if (query) return history(request, query, current);
}

const operation = Effect.tryPromise(() => run(job)).pipe(
  Effect.match({ onSuccess: (value) => value ?? true, onFailure: () => false }),
);
void Effect.runPromise(operation).then((ok) => parentPort?.postMessage(ok));
