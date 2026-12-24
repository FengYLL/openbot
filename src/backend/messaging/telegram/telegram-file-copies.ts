import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import type { MessagingHistoryStore } from "../messaging-history-store";
import { type ContextEntry, type InboundFile, MessagingAdapterError } from "../messaging-types";
import { SAVED_FILES_MAX_BYTES, type SavedMessagingFiles, savedFileName } from "../saved-files";

export interface TelegramFileCopiesOptions {
  connectionId: string;
  chatId: string;
  store: MessagingHistoryStore;
  files: SavedMessagingFiles;
}

export class TelegramFileCopies {
  readonly #options: TelegramFileCopiesOptions;

  constructor(options: TelegramFileCopiesOptions) {
    this.#options = options;
  }

  message(messageId: string): Effect.Effect<ContextEntry | null, MessagingAdapterError> {
    const { store, connectionId, chatId } = this.#options;
    return copyStep(() => store.message(connectionId, chatId, messageId));
  }

  has(file: InboundFile): boolean {
    return file.path !== undefined && this.#options.files.owns(file.path) && existsSync(file.path);
  }

  readonly save = Effect.fnUntraced(function* (
    this: TelegramFileCopies,
    messageId: string,
    file: InboundFile,
    download: (destination: string) => Effect.Effect<void, MessagingAdapterError>,
  ) {
    const folder = this.#options.files.folder(this.#options.connectionId);
    const path = join(folder, savedFileName(`${messageId}|${file.id}`, file.name));
    const part = join(folder, `${randomUUID()}.part`);
    yield* copyStep(() => mkdirSync(folder, { recursive: true, mode: 0o700 }));
    yield* download(part).pipe(
      Effect.andThen(copyStep(() => this.#keep(messageId, file.id, part, path))),
      Effect.ensuring(Effect.sync(() => rmSync(part, { force: true }))),
    );
    return path;
  });

  #keep(messageId: string, fileId: string, part: string, path: string): void {
    const { store, files, connectionId, chatId } = this.#options;
    const { size } = statSync(part);
    files.deletePaths(store.trimFiles(connectionId, SAVED_FILES_MAX_BYTES - size));
    renameSync(part, path);
    if (store.saveFilePath(connectionId, chatId, messageId, fileId, path, size)) return;
    rmSync(path, { force: true });
    throw new Error("message_deleted");
  }
}

function copyStep<T>(run: () => T): Effect.Effect<T, MessagingAdapterError> {
  return Effect.try({ try: run, catch: (cause) => new MessagingAdapterError({ cause }) });
}
