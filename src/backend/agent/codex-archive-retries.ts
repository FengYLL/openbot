import { readFile, rename, writeFile } from "node:fs/promises";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect, Option, Result, Schema, Semaphore } from "effect";
import type { AgentClient, AgentProvider, ProviderTurn } from "../agent-client";
import { isCodexThreadInUse, isMissingProviderSessionError } from "./thread-items";

const logger = createOpenBotLogger("codex-archive-retries");

const ARCHIVED_AT = "archived-at:";

const PendingArchivesFile = Schema.fromJsonString(Schema.Record(Schema.String, Schema.NullOr(Schema.String)));

export interface CodexArchiveRetriesOptions {
  path: () => string;
  logFailure: (provider: AgentProvider, error: unknown) => void;
}

function hasNewerTurn(saved: string | null, newest: ProviderTurn | null): boolean {
  if (!saved?.startsWith(ARCHIVED_AT)) return (newest?.id ?? null) !== saved;
  if (newest === null) return false;
  return newest.startedAtMs === null || newest.startedAtMs > Number(saved.slice(ARCHIVED_AT.length));
}

export class CodexArchiveRetries {
  readonly #path: () => string;
  readonly #logFailure: (provider: AgentProvider, error: unknown) => void;
  readonly #writes = Semaphore.makeUnsafe(1);
  #pending: Map<string, string | null> | undefined;

  constructor(options: CodexArchiveRetriesOptions) {
    this.#path = options.path;
    this.#logFailure = options.logFailure;
  }

  readonly archive = Effect.fn("CodexArchiveRetries.archive")(function* (
    this: CodexArchiveRetries,
    client: AgentClient,
    threadId: string,
  ) {
    if (!client.running) return;
    const failure = yield* this.#tryArchive(client, threadId);
    if (failure === null || isMissingProviderSessionError(failure, client.provider))
      return yield* this.forget(threadId);
    if (!isCodexThreadInUse(failure) || !client.newestTurn) return this.#logFailure(client.provider, failure);
    const newest = yield* Effect.result(client.newestTurn(threadId));
    if (Result.isFailure(newest)) return this.#logFailure(client.provider, newest.failure.cause);
    yield* this.#remember(threadId, newest.success?.id ?? null);
  });

  archiveLater(threadId: string): Effect.Effect<void> {
    return this.#remember(threadId, `${ARCHIVED_AT}${Date.now()}`);
  }

  archiveUnlessContinued(threadId: string, lastOwnTurnId: string | null): Effect.Effect<void> {
    return this.#remember(threadId, lastOwnTurnId);
  }

  readonly forget = Effect.fn("CodexArchiveRetries.forget")(function* (this: CodexArchiveRetries, threadId: string) {
    yield* this.#writes.withPermit(
      Effect.gen({ self: this }, function* () {
        const pending = yield* this.#load();
        if (pending.delete(threadId)) yield* this.#save(pending);
      }),
    );
  });

  readonly retry = Effect.fn("CodexArchiveRetries.retry")(function* (this: CodexArchiveRetries, client: AgentClient) {
    if (!client.archiveThread || !client.newestTurn) return;
    const pending = [...(yield* this.#writes.withPermit(this.#load()))];
    const settled: [string, string | null][] = [];
    for (const [threadId, saved] of pending)
      if (yield* this.#settles(client, threadId, saved)) settled.push([threadId, saved]);
    if (settled.length === 0) return;
    yield* this.#writes.withPermit(
      Effect.gen({ self: this }, function* () {
        const current = yield* this.#load();
        for (const [threadId, saved] of settled) if (current.get(threadId) === saved) current.delete(threadId);
        yield* this.#save(current);
      }),
    );
  });

  readonly #settles = Effect.fn("CodexArchiveRetries.settles")(function* (
    this: CodexArchiveRetries,
    client: AgentClient,
    threadId: string,
    saved: string | null,
  ) {
    if (!client.newestTurn) return false;
    const newest = yield* Effect.result(client.newestTurn(threadId));
    if (Result.isFailure(newest)) return isMissingProviderSessionError(newest.failure.cause, client.provider);
    if (hasNewerTurn(saved, newest.success)) {
      logger.info("Kept a replaced or archived Codex session that has new turns from another Codex app.");
      return true;
    }
    const work = yield* Effect.result(client.archiveEndsWork?.(threadId) ?? Effect.succeed(false));
    if (Result.isFailure(work) || work.success) return false;
    if (!(yield* this.#load()).has(threadId)) return true;
    if (!client.running) return false;
    const failure = yield* this.#tryArchive(client, threadId);
    if (failure === null || isMissingProviderSessionError(failure, client.provider)) return true;
    if (!isCodexThreadInUse(failure)) this.#logFailure(client.provider, failure);
    return false;
  });

  readonly #remember = Effect.fn("CodexArchiveRetries.remember")(function* (
    this: CodexArchiveRetries,
    threadId: string,
    saved: string | null,
  ) {
    yield* this.#writes.withPermit(
      Effect.gen({ self: this }, function* () {
        const pending = yield* this.#load();
        pending.set(threadId, saved);
        yield* this.#save(pending);
      }),
    );
  });

  readonly #tryArchive = Effect.fn("CodexArchiveRetries.tryArchive")(function* (
    this: CodexArchiveRetries,
    client: AgentClient,
    threadId: string,
  ) {
    if (!client.archiveThread) return null;
    const archived = yield* Effect.result(client.archiveThread(threadId));
    return Result.isSuccess(archived) ? null : archived.failure.cause;
  });

  readonly #load = Effect.fn("CodexArchiveRetries.load")(function* (this: CodexArchiveRetries) {
    if (this.#pending) return this.#pending;
    const text = yield* Effect.result(Effect.tryPromise(() => readFile(this.#path(), "utf8")));
    const stored = Result.isSuccess(text)
      ? Schema.decodeUnknownOption(PendingArchivesFile)(text.success)
      : Option.none<Record<string, string | null>>();
    if (Result.isSuccess(text) && Option.isNone(stored)) logger.warn("Could not read the pending Codex archives.");
    this.#pending = new Map(Object.entries(Option.getOrElse(stored, () => ({}))));
    return this.#pending;
  });

  readonly #save = Effect.fn("CodexArchiveRetries.save")(function* (
    this: CodexArchiveRetries,
    pending: ReadonlyMap<string, string | null>,
  ) {
    const text = JSON.stringify(Object.fromEntries(pending));
    const path = this.#path();
    const staged = `${path}.tmp`;
    yield* Effect.tryPromise(async () => {
      await writeFile(staged, text, { mode: 0o600 });
      await rename(staged, path);
    }).pipe(
      Effect.catch((error) => Effect.sync(() => logger.warn("Could not save the pending Codex archives.", { error }))),
    );
  });
}
