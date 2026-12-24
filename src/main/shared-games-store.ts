import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { isIdentifier } from "@openbot/contracts/ipc-bounded-values";
import { type DynamicRecord, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { Effect, Semaphore } from "effect";
import { writeFileAtomically } from "../backend/atomic-json-file";
import { type StoredStateFailure, storedIO, toStoredStateFailure } from "../backend/stored-state-effects";
import { readVersionedJsonFile, type VersionedJsonFormat } from "../backend/versioned-json-store";

export const SHARED_GAMES_FILE = "openbot-shared-games-v1.json";
const STORED_VERSION = 1;

export interface SharedGame {
  siteId: string;
  url: string;
  expiresAt: number;
  contentHash: string;
}

interface SharedGames {
  games: ReadonlyMap<string, SharedGame>;
  deletes: ReadonlyMap<string, number>;
}

function isSharedGame(value: unknown): value is SharedGame {
  return (
    isDynamicRecord(value) &&
    isString(value.siteId) &&
    isString(value.url) &&
    isNumber(value.expiresAt) &&
    isString(value.contentHash)
  );
}

function decodeSharedGames({ games, deletes }: DynamicRecord): SharedGames {
  if (!isDynamicRecord(games) || !isDynamicRecord(deletes)) throw new Error("Invalid shared games file.");
  const decoded = new Map<string, SharedGame>();
  for (const [agentId, game] of Object.entries(games))
    if (isIdentifier(agentId) && isSharedGame(game)) decoded.set(agentId, game);
  const pending = new Map<string, number>();
  for (const [siteId, expiresAt] of Object.entries(deletes)) if (isNumber(expiresAt)) pending.set(siteId, expiresAt);
  return { games: decoded, deletes: pending };
}

const FORMAT: VersionedJsonFormat<SharedGames> = {
  current: STORED_VERSION,
  releases: { 1: decodeSharedGames },
};

export class SharedGamesStore {
  readonly #path: string;
  readonly #writes = Semaphore.makeUnsafe(1);
  #writePath: string;
  #state: SharedGames = { games: new Map(), deletes: new Map() };

  constructor(path: string) {
    this.#path = path;
    this.#writePath = path;
  }

  readonly initialize = Effect.fn("SharedGames.initialize")(function* (this: SharedGamesStore) {
    yield* storedIO(() => mkdir(dirname(this.#path), { recursive: true, mode: 0o700 }));
    const loaded = yield* readVersionedJsonFile(this.#path, FORMAT);
    this.#writePath = loaded.writePath;
    if (loaded.value) this.#state = loaded.value;
  }).bind(this);

  get(agentId: string): SharedGame | undefined {
    return this.#state.games.get(agentId);
  }

  pendingDeletes(): Pick<SharedGame, "siteId" | "expiresAt">[] {
    return [...this.#state.deletes].map(([siteId, expiresAt]) => ({ siteId, expiresAt }));
  }

  set(agentId: string, game: SharedGame) {
    return this.#change(({ games, deletes }) => ({ games: new Map(games).set(agentId, game), deletes }));
  }

  requestDelete({ siteId, expiresAt }: SharedGame) {
    return this.#change((state) => ({
      ...withoutSite(state, siteId),
      deletes: new Map(state.deletes).set(siteId, expiresAt),
    }));
  }

  forgetSite(siteId: string) {
    return this.#change((state) => {
      const deletes = new Map(state.deletes);
      deletes.delete(siteId);
      return { ...withoutSite(state, siteId), deletes };
    });
  }

  forgetAll() {
    return this.#change(() => ({ games: new Map(), deletes: new Map() }));
  }

  #change(change: (state: SharedGames) => SharedGames): Effect.Effect<void, StoredStateFailure> {
    return this.#writes.withPermit(
      Effect.suspend(() => {
        const next = change(this.#state);
        const file = {
          version: STORED_VERSION,
          games: Object.fromEntries(next.games),
          deletes: Object.fromEntries(next.deletes),
        };
        return writeFileAtomically(this.#writePath, `${JSON.stringify(file)}\n`).pipe(
          toStoredStateFailure,
          Effect.andThen(() =>
            Effect.sync(() => {
              this.#state = next;
            }),
          ),
        );
      }).pipe(Effect.uninterruptible),
    );
  }
}

function withoutSite(state: SharedGames, siteId: string): SharedGames {
  return { ...state, games: new Map([...state.games].filter(([, game]) => game.siteId !== siteId)) };
}
