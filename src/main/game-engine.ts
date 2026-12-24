import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as wait } from "node:timers/promises";
import { createInflateRaw } from "node:zlib";
import { GAME_ENGINE_VERSION, type GameEngineStatus, type GameProblem } from "@openbot/contracts/game-studio";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { Effect, Exit, Fiber, Schema, Scope } from "effect";
import { HELD_TARGET_WAITS_MS, isHeldTargetError } from "../backend/atomic-json-file";
import { causeHelpers } from "../backend/effect-boundary";
import { isMissingFileError } from "../backend/file-errors";
import { measureTree } from "../backend/storage-usage";
import {
  GAME_APP_TEMPLATES,
  GAME_EDITORS,
  GAME_TEMPLATES_URL,
  GAME_WEB_TEMPLATES,
  type GameEngineTarget,
  type GameTemplate,
} from "./game-engine-files";
import { extractZipTree } from "./provider-runtime-archive";

const logger = createOpenBotLogger("game-engine");
const STALL_MS = 45_000;
const RETRY_WAITS_MS = [1_000, 4_000, 10_000];
const PARTIAL = ".part";
const STAGING = ".staging-";
const INVALID = "The game engine download is not valid.";

export type GameEnginePart = "editor" | "web" | "webTest" | "app";

interface DownloadSource {
  url: string;
  offset: number;
  bytes: number;
  exact: boolean;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface GameEngineOptions {
  directory: string;
  target: GameEngineTarget;
  fetch?: Fetch;
  retryWaits?: readonly number[];
}

export class GameEngineFailed extends Schema.TaggedError<GameEngineFailed>()("GameEngineFailed", {
  cause: Schema.Defect(),
}) {}

export function isFullDisk(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause)
    if ("code" in cause && (cause.code === "ENOSPC" || cause.code === "EDQUOT")) return true;
  return false;
}

export function engineProblem({ cause }: GameEngineFailed): GameProblem {
  return isFullDisk(cause) ? "space" : "offline";
}

const { io: engineIO, rewrap: toEngineFailure } = causeHelpers(GameEngineFailed);

export class GameEngine extends EventEmitter<{ status: [GameEngineStatus] }> {
  readonly target: GameEngineTarget;
  readonly #directory: string;
  readonly #root: string;
  readonly #fetch: Fetch;
  readonly #retryWaits: readonly number[];
  readonly #scope = Scope.makeUnsafe();
  readonly #running = new Map<GameEnginePart, Fiber.Fiber<void, GameEngineFailed>>();
  readonly #progress = new Map<GameEnginePart, { done: number; total: number }>();
  readonly #building = new Set<string>();
  readonly #problems = new Map<string, GameProblem>();
  #uses = 0;
  #cleaning: Promise<void> | undefined;
  #shown: number | null = null;

  constructor(options: GameEngineOptions) {
    super();
    this.target = options.target;
    this.#directory = options.directory;
    this.#root = join(options.directory, GAME_ENGINE_VERSION);
    this.#retryWaits = options.retryWaits ?? RETRY_WAITS_MS;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
  }

  status(): GameEngineStatus {
    return { downloading: this.#shown, building: [...this.#building], problems: Object.fromEntries(this.#problems) };
  }

  setBuilding(agentId: string, building: boolean): void {
    if (building) this.#building.add(agentId);
    else this.#building.delete(agentId);
    this.emit("status", this.status());
  }

  setProblem(agentId: string, problem: GameProblem | null): void {
    if ((this.#problems.get(agentId) ?? null) === problem) return;
    if (problem) this.#problems.set(agentId, problem);
    else this.#problems.delete(agentId);
    this.emit("status", this.status());
  }

  ready(): boolean {
    return (["editor", "web", "webTest"] as const).every((part) => existsSync(join(this.#root, part)));
  }

  readonly editor = Effect.fn("GameEngine.editor")(function* (this: GameEngine) {
    return join(yield* this.#part("editor"), GAME_EDITORS[this.target].executable);
  }).bind(this);

  readonly appTemplate = Effect.fn("GameEngine.appTemplate")(function* (this: GameEngine) {
    return join(yield* this.#part("app"), GAME_APP_TEMPLATES[this.target].file);
  }).bind(this);

  readonly webFile = Effect.fn("GameEngine.webFile")(function* (
    this: GameEngine,
    variant: "web" | "webTest",
    name: string,
  ) {
    const folder = yield* this.#part(variant);
    return yield* engineIO(() => readFile(join(folder, name)));
  }).bind(this);

  readonly prepare = Effect.fn("GameEngine.prepare")(function* (this: GameEngine) {
    const parts = yield* Effect.forEach(
      ["editor", "web", "webTest"] as const,
      (part) => Effect.exit(this.#part(part)),
      {
        concurrency: "unbounded",
      },
    );
    for (const part of parts) yield* part;
  }).bind(this);

  #busy(): boolean {
    return this.#running.size > 0 || this.#building.size > 0 || this.#uses > 0;
  }

  readonly use = <A, E>(work: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        this.#uses += 1;
      }),
      () =>
        Effect.flatMap(Effect.forkIn(work, this.#scope), (fiber) =>
          Fiber.join(fiber).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber))),
        ),
      () =>
        Effect.sync(() => {
          this.#uses -= 1;
        }),
    );

  readonly size = Effect.fn("GameEngine.size")(function* (this: GameEngine) {
    if (this.#busy()) return 0;
    return (yield* measureTree(this.#directory).pipe(toEngineFailure)).bytes;
  }).bind(this);

  readonly remove = Effect.fn("GameEngine.remove")(function* (this: GameEngine) {
    if (this.#busy())
      return yield* new GameEngineFailed({ cause: new Error(sourceText("error.storage.studioToolsInUse")) });
    yield* engineIO(() => rm(this.#directory, { recursive: true, force: true }));
    return yield* this.size();
  }).bind(this);

  readonly dispose = Effect.fn("GameEngine.dispose")(function* (this: GameEngine) {
    yield* Scope.close(this.#scope, Exit.void);
  }).bind(this);

  readonly #part = Effect.fn("GameEngine.part")(function* (
    this: GameEngine,
    part: GameEnginePart,
  ): Effect.fn.Return<string, GameEngineFailed> {
    const folder = join(this.#root, part);
    if (existsSync(folder)) return folder;
    let fiber = this.#running.get(part);
    if (!fiber) {
      fiber = yield* this.#install(part, folder).pipe(
        Effect.tapError(({ cause }) =>
          Effect.sync(() => logger.warn("Could not get the game engine.", { part, cause: toLogValue(cause) })),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            this.#running.delete(part);
            if (this.#running.size === 0) this.#progress.clear();
            this.#report();
          }),
        ),
        Effect.forkIn(this.#scope),
      );
      this.#running.set(part, fiber);
    }
    yield* Fiber.join(fiber);
    return folder;
  });

  readonly #install = Effect.fn("GameEngine.install")(function* (
    this: GameEngine,
    part: GameEnginePart,
    folder: string,
  ): Effect.fn.Return<void, GameEngineFailed> {
    yield* engineIO(() => this.#clean());
    const download = join(this.#root, `${part}${PARTIAL}`);
    yield* engineIO((signal) => this.#download(part, download, signal));
    const staging = join(this.#root, `${STAGING}${randomBytes(6).toString("hex")}`);
    const archive = `${staging}.zip`;
    yield* Effect.gen({ self: this }, function* () {
      yield* engineIO(() => mkdir(staging));
      yield* this.#unpack(part, download, staging, archive).pipe(
        Effect.tapError((failure) =>
          engineProblem(failure) === "space"
            ? Effect.void
            : engineIO(() => rm(download, { force: true })).pipe(Effect.ignore),
        ),
      );
      yield* engineIO(() => moveFolder(staging, folder));
      yield* engineIO(() => rm(download, { force: true })).pipe(Effect.ignore);
    }).pipe(
      Effect.ensuring(
        engineIO(async () => {
          await rm(archive, { force: true });
          await rm(staging, { recursive: true, force: true });
        }).pipe(Effect.ignore),
      ),
    );
  });

  readonly #unpack = Effect.fn("GameEngine.unpack")(function* (
    this: GameEngine,
    part: GameEnginePart,
    download: string,
    staging: string,
    archive: string,
  ): Effect.fn.Return<void, GameEngineFailed> {
    if (part === "app") {
      const template = GAME_APP_TEMPLATES[this.target];
      yield* engineIO((signal) => inflateTemplate(template, download, join(staging, template.file), signal));
      return;
    }
    if (part === "editor") yield* engineIO((signal) => checkFile(download, GAME_EDITORS[this.target].sha512, signal));
    else yield* engineIO((signal) => inflateTemplate(GAME_WEB_TEMPLATES[part], download, archive, signal));
    yield* extractZipTree(part === "editor" ? download : archive, staging, "", INVALID).pipe(toEngineFailure);
  });

  async #clean(): Promise<void> {
    await mkdir(this.#root, { recursive: true });
    this.#cleaning ??= this.#removeLeftovers().catch((cause: unknown) => {
      this.#cleaning = undefined;
      throw cause;
    });
    await this.#cleaning;
  }

  async #removeLeftovers(): Promise<void> {
    for (const name of await readdir(this.#directory))
      if (name !== GAME_ENGINE_VERSION) await rm(join(this.#directory, name), { recursive: true, force: true });
    for (const name of await readdir(this.#root))
      if (name.startsWith(STAGING)) await rm(join(this.#root, name), { recursive: true, force: true });
  }

  async #download(part: GameEnginePart, path: string, signal: AbortSignal): Promise<void> {
    const source = this.#source(part);
    const progress = { done: 0, total: source.bytes };
    this.#progress.set(part, progress);
    for (let failures = 0; ; ) {
      const start = await fileSize(path);
      progress.done = Math.min(start, progress.total);
      this.#report();
      try {
        return await this.#transfer(source, start, progress, path, signal);
      } catch (cause) {
        if (signal.aborted || isFullDisk(cause)) throw cause;
        failures = (await fileSize(path)) > start ? 1 : failures + 1;
        const pause = this.#retryWaits[failures - 1];
        if (pause === undefined) throw cause;
        await wait(pause, undefined, { signal });
      }
    }
  }

  #source(part: GameEnginePart): DownloadSource {
    if (part === "editor") {
      const { url, bytes } = GAME_EDITORS[this.target];
      return { url, offset: 0, bytes, exact: false };
    }
    const template = part === "app" ? GAME_APP_TEMPLATES[this.target] : GAME_WEB_TEMPLATES[part];
    return { url: GAME_TEMPLATES_URL, offset: template.offset, bytes: template.compressedBytes, exact: true };
  }

  async #transfer(
    source: DownloadSource,
    start: number,
    progress: { done: number; total: number },
    path: string,
    signal: AbortSignal,
  ): Promise<void> {
    const { url, offset, bytes, exact } = source;
    if (exact && start >= bytes) return;
    const stalled = new AbortController();
    const watchdog = setTimeout(() => stalled.abort(new Error("The game engine download stopped.")), STALL_MS);
    const either = AbortSignal.any([signal, stalled.signal]);
    const range = exact ? `bytes=${offset + start}-${offset + bytes - 1}` : start > 0 ? `bytes=${start}-` : undefined;
    try {
      const response = await this.#fetch(url, { signal: either, ...(range ? { headers: { Range: range } } : {}) });
      if (!exact && start > 0 && response.status === 416) return;
      const resumed = response.status === 206;
      if (!response.body || (!resumed && (exact || response.status !== 200))) throw new Error(INVALID);
      const from = resumed ? start : 0;
      progress.done = from;
      if (!exact) progress.total = from + (Number(response.headers.get("content-length")) || bytes - from);
      await pipeline(
        chunks(response.body),
        new Transform({
          transform: (chunk: Buffer, _encoding, done) => {
            watchdog.refresh();
            progress.done += chunk.length;
            if (progress.done > progress.total) return done(new Error(INVALID));
            this.#report();
            done(null, chunk);
          },
        }),
        createWriteStream(path, { flags: resumed ? "a" : "w", mode: 0o600 }),
        { signal: either },
      );
      if (progress.done < progress.total) throw new Error("The game engine download is not complete.");
    } finally {
      clearTimeout(watchdog);
    }
  }

  #report(): void {
    let done = 0;
    let total = 0;
    for (const part of this.#progress.values()) {
      done += part.done;
      total += part.total;
    }
    const shown = total === 0 ? null : Math.floor((done / total) * 100) / 100;
    if (shown === this.#shown) return;
    this.#shown = shown;
    this.emit("status", this.status());
  }
}

async function moveFolder(from: string, to: string) {
  for (const pause of HELD_TARGET_WAITS_MS) {
    try {
      return await rename(from, to);
    } catch (cause) {
      if (!isHeldTargetError(cause)) throw cause;
      await wait(pause);
    }
  }
  await rename(from, to);
}

async function fileSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch (cause) {
    if (isMissingFileError(cause)) return 0;
    throw cause;
  }
}

async function checkFile(path: string, sha512: string, signal: AbortSignal): Promise<void> {
  const digest = createHash("sha512");
  await pipeline(createReadStream(path), digest, { signal });
  if (digest.digest("hex") !== sha512) throw new Error(INVALID);
}

async function inflateTemplate(template: GameTemplate, from: string, to: string, signal: AbortSignal): Promise<void> {
  const digest = createHash("sha256");
  let bytes = 0;
  await pipeline(
    createReadStream(from),
    createInflateRaw(),
    new Transform({
      transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length;
        if (bytes > template.bytes) return done(new Error(INVALID));
        digest.update(chunk);
        done(null, chunk);
      },
    }),
    createWriteStream(to, { mode: 0o600 }),
    { signal },
  );
  if (bytes !== template.bytes || digest.digest("hex") !== template.sha256) throw new Error(INVALID);
}

async function* chunks(body: NonNullable<Response["body"]>) {
  const reader = body.getReader();
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return;
      yield Buffer.from(chunk.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
