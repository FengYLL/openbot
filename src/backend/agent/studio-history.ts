import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readdir, rm } from "node:fs/promises";
import { extname, join } from "node:path";
import { Worker } from "node:worker_threads";
import {
  hasStudioGame,
  isStudioHistoryResult,
  isStudioProject,
  type StudioHistoryInput,
  type StudioHistoryResult,
  WEB_GAME_FILE,
} from "@openbot/contracts/game-studio";
import { type AgentSummary, OPENBOT_COMMIT_TRAILER } from "@openbot/contracts/ipc";
import { isGeneratedAgentId } from "@openbot/contracts/validation";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect, Result, Schema, Semaphore } from "effect";
import { z } from "zod";
import { isMissingFileError } from "../file-errors";
import { isPathInside } from "../path-containment";
import { storedIO } from "../stored-state-effects";
import { openBotToolFailure, openBotToolResult } from "./routine-tools";

const logger = createOpenBotLogger("studio-history");
const workers = Semaphore.makeUnsafe(2);

const REFERENCE_PREFIX = ".studio-reference-";
const REFERENCE_COPY = /^\.studio-reference-[a-f0-9-]{36}\.[a-z0-9]{1,12}$/iu;

const previousFileSchema = z.strictObject({
  file: z.string().min(1).max(1024).optional().describe("Project file, such as main.gd. Default index.html."),
  versionsBack: z.number().int().min(0).max(50).optional().describe("1: previous version. 0: latest save."),
});

export const PREVIOUS_GAME_FILE_TOOL = {
  name: "previous_game_file",
  description:
    "Only when the person asks about an earlier version of this App Studio app: get a temporary copy of an earlier project file. The app does not change. The copy expires when this turn ends. Never attach it or put it in a download.",
  shape: previousFileSchema.shape,
};

export interface StudioHistoryRequest {
  workspace: string;
  gitdir: string;
  excludedFolders: string[];
  trailer: string;
  messageId?: string;
  history?: { input: StudioHistoryInput; busy: boolean; canRestore: boolean };
  reference?: { file: string; versionsBack: number; destination: string };
}

class StudioSaveFailed extends Schema.TaggedError<StudioSaveFailed>()("StudioSaveFailed", {}) {}

function runWorker(request: StudioHistoryRequest) {
  return workers.withPermit(
    Effect.callback<StudioHistoryResult | undefined, StudioSaveFailed>((resume) => {
      const fail = () => resume(Effect.fail(new StudioSaveFailed()));
      let worker: Worker;
      try {
        const built = join(__dirname, "studio-history-worker.js");
        worker = new Worker(existsSync(built) ? built : join(__dirname, "studio-history-worker.ts"), {
          workerData: request,
        });
      } catch {
        fail();
        return;
      }
      worker.once("message", (result: unknown) => {
        if (result === true) resume(Effect.succeed(undefined));
        else if (isStudioHistoryResult(result)) resume(Effect.succeed(result));
        else fail();
      });
      worker.once("error", fail);
      worker.once("exit", fail);
      return Effect.promise(async () => {
        await worker.terminate();
      });
    }),
  );
}

export class StudioHistory {
  readonly #queues = new Map<string, Semaphore.Semaphore>();
  readonly #references = new Map<string, Set<string>>();

  constructor(
    private readonly root: string,
    private readonly workspaces: string,
    private readonly lookup: (id: string) => AgentSummary | undefined,
    private readonly coAuthor: () => boolean,
  ) {}

  folder(id: string): string {
    return join(this.root, `${id}.git`);
  }

  #queue(id: string) {
    let queue = this.#queues.get(id);
    if (!queue) {
      queue = Semaphore.makeUnsafe(1);
      this.#queues.set(id, queue);
    }
    return queue;
  }

  #project(id: string): StudioHistoryRequest | undefined {
    const agent = this.lookup(id);
    if (
      !agent ||
      !isStudioProject(agent) ||
      agent.workspacePath !== join(this.workspaces, id) ||
      agent.excludedFolders?.some((dir) => isPathInside(dir, agent.workspacePath))
    )
      return;
    return {
      workspace: agent.workspacePath,
      gitdir: this.folder(id),
      excludedFolders: agent.excludedFolders ?? [],
      trailer: this.coAuthor() ? OPENBOT_COMMIT_TRAILER : "",
    };
  }

  history(input: StudioHistoryInput, access: { busy: () => boolean; canRestore: boolean }) {
    const id = input.agentId;
    const unavailable: StudioHistoryResult = { kind: "unavailable" };
    if (!isGeneratedAgentId(id)) return Effect.succeed(unavailable);
    return this.#queue(id)
      .withPermit(
        Effect.gen({ self: this }, function* (): Effect.fn.Return<StudioHistoryResult, StudioSaveFailed> {
          const project = this.#project(id);
          if (!project) return unavailable;
          const busy = access.busy();
          const operation = runWorker({
            ...project,
            history: { input, busy, canRestore: access.canRestore },
          });
          if (input.kind !== "restore") return (yield* operation) ?? unavailable;
          if (!access.canRestore) return unavailable;
          if (busy) return { kind: "busy" };
          const result = yield* operation.pipe(Effect.uninterruptible);
          return result ?? unavailable;
        }),
      )
      .pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            logger.warn("Could not read or restore an App Studio version.", { request: input.kind });
            return unavailable;
          }),
        ),
      );
  }

  save(id: string, when: "before" | "after", messageId?: string, build: Effect.Effect<void> = Effect.void) {
    if (!isGeneratedAgentId(id)) return Effect.void;
    return this.#queue(id)
      .withPermit(
        when === "before"
          ? Effect.andThen(this.#removeOldReferences(id), this.#save(id))
          : Effect.andThen(build, this.#save(id, messageId)),
      )
      .pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            logger.warn("Could not save an App Studio version. The project files are unchanged.");
          }),
        ),
      );
  }

  #removeOldReferences(id: string) {
    const project = this.#project(id);
    if (!project) return Effect.void;
    return storedIO(async () => {
      if (!(await lstat(project.workspace)).isDirectory()) return;
      const inUse = new Set(
        [...this.#references].flatMap(([key, copies]) => (key.startsWith(`${id}:`) ? [...copies] : [])),
      );
      for (const name of await readdir(project.workspace))
        if (REFERENCE_COPY.test(name) && !inUse.has(name)) await rm(join(project.workspace, name), { force: true });
    }).pipe(
      Effect.catch(() => Effect.sync(() => logger.warn("Could not remove an old temporary App Studio reference."))),
    );
  }

  #save = Effect.fn("StudioHistory.save")(function* (this: StudioHistory, id: string, messageId?: string) {
    const project = this.#project(id);
    if (!project) return;
    const ready = yield* storedIO(async () => {
      if (existsSync(project.gitdir)) return true;
      if (!(await lstat(project.workspace)).isDirectory()) return false;
      return hasStudioGame(await readdir(project.workspace));
    });
    if (!ready) return;
    yield* runWorker({ ...project, ...(messageId && /^[a-z0-9._:-]{1,128}$/iu.test(messageId) ? { messageId } : {}) });
  });

  previousFile = Effect.fn("StudioHistory.previousFile")(function* (
    this: StudioHistory,
    id: string,
    turnId: string,
    input: unknown,
  ) {
    const project = isGeneratedAgentId(id) && this.#project(id);
    if (!project) return openBotToolFailure("Only App Studio projects have saved versions.");
    const args = previousFileSchema.safeParse(input);
    if (!args.success) return openBotToolFailure("Use a project file and a version from 0 to 50.");
    const { file = WEB_GAME_FILE, versionsBack = 1 } = args.data;
    const extension = extname(file);
    if (
      !/^\.[a-z0-9]{1,12}$/iu.test(extension) ||
      file.split("/").some((part) => !part || part.startsWith(".") || /[\\:\p{Cc}]/u.test(part)) ||
      project.excludedFolders.some((dir) => isPathInside(dir, join(project.workspace, file)))
    )
      return openBotToolFailure("Choose a file of the current project.");
    const destination = `${REFERENCE_PREFIX}${randomUUID()}${extension}`;
    const key = `${id}:${turnId}`;
    const copies = this.#references.get(key) ?? new Set<string>();
    copies.add(destination);
    this.#references.set(key, copies);
    const result = yield* this.#queue(id)
      .withPermit(runWorker({ ...project, reference: { file, versionsBack, destination } }))
      .pipe(Effect.result);
    if (Result.isFailure(result))
      return openBotToolFailure("That game file or version is unavailable. Leave the current game intact.");
    return openBotToolResult({ temporaryCopy: destination, versionsBack });
  });

  finishTurn(id: string, turnId: string) {
    const key = `${id}:${turnId}`;
    const copies = this.#references.get(key);
    if (!copies) return Effect.void;
    this.#references.delete(key);
    return this.#queue(id)
      .withPermit(
        storedIO(async () => {
          const workspace = join(this.workspaces, id);
          if (!(await lstat(workspace)).isDirectory()) return;
          for (const name of copies) await rm(join(workspace, name), { force: true });
        }),
      )
      .pipe(Effect.catch(() => Effect.sync(() => logger.warn("Could not remove a temporary App Studio reference."))));
  }

  remove(id: string) {
    if (!isGeneratedAgentId(id)) return Effect.void;
    return this.#queue(id).withPermit(
      storedIO(async () => {
        const root = await lstat(this.root).catch((cause) => {
          if (isMissingFileError(cause)) return undefined;
          throw cause;
        });
        if (root?.isDirectory()) await rm(this.folder(id), { recursive: true, force: true });
        this.#queues.delete(id);
      }),
    );
  }
}
