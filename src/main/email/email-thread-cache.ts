import { createHash } from "node:crypto";
import { readdir, readFile, rm, stat, utimes } from "node:fs/promises";
import { join } from "node:path";
import type { EmailMessage, EmailMessageRef } from "@openbot/contracts/ipc";
import { isEmailThread } from "@openbot/contracts/ipc";
import { isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { Effect, Semaphore } from "effect";
import { writeFileAtomically } from "../../backend/atomic-json-file";
import type { SecretStorageCipher } from "../secret-storage-cipher";
import type { ReadMessage } from "./email-read";

const FILE_FORMAT = 4;
const FILE_SUFFIX = ".bin";
const FILE_CONCURRENCY = 4;
const ENTRY_OVERHEAD_BYTES = 256;
const FLAG_LOG_LIMIT = 256;

export interface CachedThread {
  readonly accountId: string;
  readonly folders: readonly string[];
  readonly reads: readonly ReadMessage[];
  readonly validity: Readonly<Record<string, string>>;
  readonly versions: Readonly<Record<string, string | null>>;
  readonly at: number;
}

interface StoredThread extends CachedThread {
  readonly bytes: number;
}

export interface SavedThread extends CachedThread {
  readonly key: string;
}

export interface FlagChange {
  readonly seen?: boolean | undefined;
  readonly flagged?: boolean | undefined;
}

export interface ThreadMark {
  readonly generation: number;
  readonly flagSeq: number;
}

interface LoggedFlagChange {
  readonly seq: number;
  readonly accountId: string;
  readonly refs: readonly EmailMessageRef[];
  readonly change: FlagChange;
}

export function threadKey(accountId: string, refs: readonly EmailMessageRef[], drafts: boolean): string {
  const ids = refs.map((ref) => [ref.folderPath, ref.uid] as const).sort(compareRefs);
  return JSON.stringify([accountId, drafts, ids]);
}

function compareRefs(left: readonly [string, number], right: readonly [string, number]): number {
  return left[0] === right[0] ? left[1] - right[1] : left[0] < right[0] ? -1 : 1;
}

function sizeOf(thread: CachedThread): number {
  return thread.reads.reduce(
    (sum, read) =>
      sum +
      ENTRY_OVERHEAD_BYTES +
      Buffer.byteLength(read.message.text) +
      Buffer.byteLength(read.message.html ?? "") +
      Buffer.byteLength(read.message.subject),
    ENTRY_OVERHEAD_BYTES,
  );
}

function sameRef(left: EmailMessageRef, right: EmailMessageRef): boolean {
  return left.folderPath === right.folderPath && left.uid === right.uid;
}

function flagged(message: EmailMessage, change: FlagChange): EmailMessage {
  return {
    ...message,
    unread: change.seen === undefined ? message.unread : !change.seen,
    starred: change.flagged ?? message.starred,
  };
}

function touchesRefs(reads: readonly ReadMessage[], refs: readonly EmailMessageRef[]): boolean {
  return reads.some((read) => refs.some((ref) => sameRef(ref, read.message.ref)));
}

function patchedReads(reads: readonly ReadMessage[], refs: readonly EmailMessageRef[], change: FlagChange) {
  return reads.map((read) =>
    refs.some((ref) => sameRef(ref, read.message.ref)) ? { ...read, message: flagged(read.message, change) } : read,
  );
}

function dependsOn(entry: CachedThread, paths: ReadonlySet<string>): boolean {
  return entry.folders.some((path) => paths.has(path)) || Object.keys(entry.versions).some((path) => paths.has(path));
}

export class EmailThreadCache {
  readonly #entries = new Map<string, StoredThread>();
  readonly #generations = new Map<string, number>();
  readonly #count: number;
  readonly #bytes: number;
  #used = 0;
  #revision = 0;
  #clears = 0;
  #flagSeq = 0;
  #flagLog: LoggedFlagChange[] = [];

  constructor(limits: { count: number; bytes: number }) {
    this.#count = limits.count;
    this.#bytes = limits.bytes;
  }

  revision(): number {
    return this.#revision;
  }

  #generation(accountId: string): number {
    return this.#clears + (this.#generations.get(accountId) ?? 0);
  }

  mark(accountId: string): ThreadMark {
    return { generation: this.#generation(accountId), flagSeq: this.#flagSeq };
  }

  setIfCurrent(key: string, thread: CachedThread, mark: ThreadMark): boolean {
    if (this.#generation(thread.accountId) !== mark.generation) return false;
    const oldest = this.#flagLog[0];
    if (oldest && oldest.seq > mark.flagSeq + 1) return false;
    const reads = this.#flagLog
      .filter((entry) => entry.seq > mark.flagSeq && entry.accountId === thread.accountId)
      .reduce((current, entry) => patchedReads(current, entry.refs, entry.change), thread.reads);
    this.set(key, { ...thread, reads });
    return true;
  }

  get(key: string): CachedThread | undefined {
    const entry = this.#entries.get(key);
    if (!entry) return undefined;
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    return entry;
  }

  set(key: string, thread: CachedThread): void {
    this.#remove(key);
    const stored = { ...thread, bytes: sizeOf(thread) };
    this.#entries.set(key, stored);
    this.#used += stored.bytes;
    this.#revision += 1;
    for (const [oldest, entry] of this.#entries) {
      if (this.#entries.size <= this.#count && this.#used <= this.#bytes) break;
      if (entry === stored) break;
      this.#remove(oldest);
    }
  }

  forgetKey(key: string): void {
    if (this.#remove(key)) this.#revision += 1;
  }

  patchFlags(accountId: string, refs: readonly EmailMessageRef[], change: FlagChange): void {
    this.#flagSeq += 1;
    this.#flagLog.push({ seq: this.#flagSeq, accountId, refs: [...refs], change });
    if (this.#flagLog.length > FLAG_LOG_LIMIT) this.#flagLog.shift();
    for (const [key, entry] of this.#entries) {
      if (entry.accountId !== accountId || !touchesRefs(entry.reads, refs)) continue;
      this.#entries.set(key, { ...entry, reads: patchedReads(entry.reads, refs, change) });
    }
  }

  invalidate(accountId: string, paths: readonly string[] | null, changed: readonly EmailMessageRef[] = []): void {
    this.#bump(accountId);
    const touched = paths === null ? null : new Set(paths);
    const holdsChanged = (entry: StoredThread) =>
      changed.length === 0 ? entry.folders.some((path) => touched?.has(path)) : touchesRefs(entry.reads, changed);
    for (const [key, entry] of [...this.#entries]) {
      if (entry.accountId !== accountId) continue;
      if (touched === null || holdsChanged(entry)) {
        this.#remove(key);
        this.#revision += 1;
      } else if (dependsOn(entry, touched) && entry.at !== 0) {
        this.#entries.set(key, { ...entry, at: 0 });
      }
    }
  }

  dropAccount(accountId: string): void {
    this.invalidate(accountId, null);
  }

  clear(): void {
    this.#clears += 1;
    this.#flagLog = [];
    this.#entries.clear();
    this.#used = 0;
    this.#revision += 1;
  }

  restore(saved: readonly SavedThread[], accountIds: ReadonlySet<string>): void {
    for (const { key, ...thread } of [...saved].reverse()) {
      if (accountIds.has(thread.accountId) && !this.#entries.has(key)) this.set(key, { ...thread, at: 0 });
    }
  }

  newestFirst(): SavedThread[] {
    return [...this.#entries].reverse().map(([key, { bytes: _bytes, ...thread }]) => ({ key, ...thread }));
  }

  #bump(accountId: string): void {
    this.#generations.set(accountId, this.#generation(accountId) + 1);
  }

  #remove(key: string): boolean {
    const entry = this.#entries.get(key);
    if (!entry) return false;
    this.#entries.delete(key);
    this.#used -= entry.bytes;
    return true;
  }
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isDynamicRecord(value) && Object.values(value).every(isString);
}

function isVersionRecord(value: unknown): value is Record<string, string | null> {
  return isDynamicRecord(value) && Object.values(value).every((version) => version === null || isString(version));
}

function isRead(value: unknown): value is Omit<ReadMessage, "message"> & { message: unknown } {
  return isDynamicRecord(value) && (value.messageId === null || isString(value.messageId)) && isNumber(value.at);
}

function decodeThread(value: unknown): SavedThread | null {
  if (!isDynamicRecord(value) || !isString(value.key) || !isString(value.accountId)) return null;
  const { reads, folders, validity, versions } = value;
  if (!Array.isArray(reads) || !reads.every(isRead)) return null;
  if (!Array.isArray(folders) || !folders.every(isString)) return null;
  if (!isStringRecord(validity) || !isVersionRecord(versions)) return null;
  const messages: unknown[] = reads.map((read) => read.message);
  const thread = { messages };
  if (!isEmailThread(thread)) return null;
  return {
    key: value.key,
    accountId: value.accountId,
    folders,
    reads: reads.flatMap((read, index) => {
      const message = thread.messages[index];
      return message ? [{ message, messageId: read.messageId, at: read.at }] : [];
    }),
    validity,
    versions,
    at: 0,
  };
}

interface SavedFile {
  readonly thread: SavedThread;
  readonly size: number;
  readonly stamp: number;
}

interface PlannedFile {
  readonly name: string;
  readonly thread: SavedThread;
  readonly encoded: string | null;
  readonly size: number;
}

function fileName(key: string): string {
  return `${createHash("sha256").update(key).digest("hex")}${FILE_SUFFIX}`;
}

function encodeThread({ at: _at, ...thread }: SavedThread): string {
  return JSON.stringify({ format: FILE_FORMAT, ...thread });
}

function decodeFile(name: string, value: unknown): SavedThread | null {
  if (!isDynamicRecord(value) || value.format !== FILE_FORMAT) return null;
  const thread = decodeThread(value);
  return thread && fileName(thread.key) === name ? thread : null;
}

function sameContent(left: SavedThread, right: SavedThread): boolean {
  return (
    left.reads === right.reads &&
    left.folders === right.folders &&
    left.validity === right.validity &&
    left.versions === right.versions
  );
}

export class EmailThreadFiles {
  readonly #directory: string;
  readonly #replacedPath: string;
  readonly #cipher: SecretStorageCipher;
  readonly #maxBytes: number;
  readonly #turns = Semaphore.makeUnsafe(1);
  readonly #saved = new Map<string, SavedFile>();

  constructor(options: { directory: string; replacedPath: string; cipher: SecretStorageCipher; maxBytes: number }) {
    this.#directory = options.directory;
    this.#replacedPath = options.replacedPath;
    this.#cipher = options.cipher;
    this.#maxBytes = options.maxBytes;
  }

  read(): Effect.Effect<SavedThread[]> {
    return this.#inTurn(
      this.#deleteReplaced().pipe(
        Effect.andThen(this.#names()),
        Effect.flatMap((names) =>
          Effect.forEach(names, (name) => this.#readFile(name), { concurrency: FILE_CONCURRENCY }),
        ),
        Effect.map((files) =>
          files
            .flatMap((file) => (file ? [file] : []))
            .sort((left, right) => right.stamp - left.stamp)
            .map((file) => file.thread),
        ),
      ),
    );
  }

  write(threads: readonly SavedThread[]): Effect.Effect<void> {
    return this.#inTurn(
      Effect.suspend(() =>
        threads.length === 0 || !this.#cipher.canPersist() ? this.#deleteAll() : this.#save(threads),
      ),
    );
  }

  remove(): Effect.Effect<void> {
    return this.#inTurn(this.#deleteAll());
  }

  #inTurn<Value>(work: Effect.Effect<Value>): Effect.Effect<Value> {
    return Effect.uninterruptible(this.#turns.withPermit(work));
  }

  #names(): Effect.Effect<string[]> {
    return Effect.tryPromise(() => readdir(this.#directory)).pipe(Effect.orElseSucceed((): string[] => []));
  }

  #readFile(name: string): Effect.Effect<SavedFile | null> {
    const path = join(this.#directory, name);
    return Effect.tryPromise(() => Promise.all([readFile(path), stat(path)])).pipe(
      Effect.flatMap(([sealed, { mtimeMs }]) =>
        Effect.try(() => {
          const encoded = this.#cipher.decrypt(sealed);
          const thread = decodeFile(name, JSON.parse(encoded));
          if (!thread) return null;
          const file = { thread, size: Buffer.byteLength(encoded), stamp: mtimeMs };
          this.#saved.set(name, file);
          return file;
        }),
      ),
      Effect.orElseSucceed(() => null),
    );
  }

  #save(threads: readonly SavedThread[]): Effect.Effect<void> {
    return Effect.flatMap(this.#names(), (names) => {
      const planned = this.#plan(threads, new Set(names));
      const wanted = new Set(planned.map((file) => file.name));
      return Effect.forEach(
        names.filter((name) => !wanted.has(name)),
        (name) => this.#delete(name),
        { concurrency: FILE_CONCURRENCY, discard: true },
      ).pipe(Effect.andThen(this.#writePlanned(planned)));
    });
  }

  #plan(threads: readonly SavedThread[], present: ReadonlySet<string>): PlannedFile[] {
    const planned: PlannedFile[] = [];
    let bytes = 0;
    for (const thread of threads) {
      const name = fileName(thread.key);
      const saved = present.has(name) ? this.#saved.get(name) : undefined;
      const encoded = saved && sameContent(saved.thread, thread) ? null : encodeThread(thread);
      const size = encoded === null ? (saved?.size ?? 0) : Buffer.byteLength(encoded);
      if (bytes + size > this.#maxBytes) break;
      planned.push({ name, thread, encoded, size });
      bytes += size;
    }
    return planned;
  }

  #writePlanned(planned: readonly PlannedFile[]): Effect.Effect<void> {
    const now = Date.now();
    let last = 0;
    const stamped = [...planned].reverse().map((file) => {
      const known = file.encoded === null ? this.#saved.get(file.name)?.stamp : undefined;
      last = known !== undefined && known > last ? known : Math.max(now, Math.floor(last) + 1);
      return { file, stamp: last, moved: last !== known };
    });
    return Effect.forEach(
      stamped.filter(({ moved }) => moved),
      ({ file, stamp }) => this.#writeFile(file, stamp),
      { concurrency: FILE_CONCURRENCY, discard: true },
    );
  }

  #writeFile({ name, thread, encoded, size }: PlannedFile, stamp: number): Effect.Effect<void> {
    const path = join(this.#directory, name);
    const content =
      encoded === null
        ? Effect.void
        : Effect.try(() => this.#cipher.encrypt(encoded)).pipe(
            Effect.flatMap((sealed) => writeFileAtomically(path, sealed, { createDirectory: true })),
          );
    return content.pipe(
      Effect.andThen(Effect.tryPromise(() => utimes(path, new Date(stamp), new Date(stamp)))),
      Effect.andThen(Effect.sync(() => this.#saved.set(name, { thread, size, stamp }))),
      Effect.catch(() => Effect.sync(() => this.#saved.delete(name))),
      Effect.asVoid,
    );
  }

  #delete(name: string): Effect.Effect<void> {
    this.#saved.delete(name);
    return Effect.ignore(
      Effect.tryPromise(() => rm(join(this.#directory, name), { recursive: true, force: true, maxRetries: 3 })),
    );
  }

  #deleteReplaced(): Effect.Effect<void> {
    return Effect.ignore(Effect.tryPromise(() => rm(this.#replacedPath, { force: true })));
  }

  #deleteAll(): Effect.Effect<void> {
    return Effect.suspend(() => {
      this.#saved.clear();
      return Effect.ignore(
        Effect.tryPromise(() => rm(this.#directory, { recursive: true, force: true, maxRetries: 3 })),
      );
    }).pipe(Effect.andThen(this.#deleteReplaced()));
  }
}
