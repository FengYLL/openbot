import { randomUUID } from "node:crypto";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect, Exit } from "effect";
import { type DownloadItem, type Event, type Session, session, type WebContents, webContents } from "electron";

const logger = createOpenBotLogger("private-session-pool");
const PAGE_CLOSE_WAIT_MS = 5_000;
const WIPE_WAIT_MS = 15_000;

export function openSessionPages(target: Session): WebContents[] {
  return webContents.getAllWebContents().filter((contents) => !contents.isDestroyed() && contents.session === target);
}

const pageDestroyed = (contents: WebContents) =>
  Effect.callback<void>((resume) => {
    if (contents.isDestroyed()) return resume(Effect.void);
    const done = () => resume(Effect.void);
    contents.once("destroyed", done);
    return Effect.sync(() => {
      contents.off("destroyed", done);
    });
  });

function trackDownload(downloads: Set<DownloadItem>, event: Event, item: DownloadItem): void {
  downloads.add(item);
  item.once("done", () => downloads.delete(item));
  queueMicrotask(() => {
    if (event.defaultPrevented) downloads.delete(item);
  });
}

async function flushTlsTickets(target: Session): Promise<void> {
  target.setSSLConfig({ minVersion: "tls1.3" });
  target.setSSLConfig({});
}

async function requireNoCookies(target: Session): Promise<void> {
  if ((await target.cookies.get({})).length > 0) throw new Error("A cookie stayed in the private session.");
}

const WIPE_STEPS: ReadonlyArray<(target: Session) => Promise<void>> = [
  (target) => target.closeAllConnections(),
  (target) => target.clearData(),
  (target) => target.clearStorageData(),
  (target) => target.clearCache(),
  (target) => target.clearCodeCaches({}),
  (target) => target.clearSharedDictionaryCache(),
  (target) => target.clearAuthCache(),
  (target) => target.clearHostResolverCache(),
  flushTlsTickets,
  (target) => target.closeAllConnections(),
  requireNoCookies,
];

const wipe = (target: Session) =>
  Effect.forEach(WIPE_STEPS, (step) => Effect.exit(Effect.tryPromise(() => step(target)))).pipe(
    Effect.map((steps) => steps.every(Exit.isSuccess)),
    Effect.timeoutOrElse({ duration: WIPE_WAIT_MS, orElse: () => Effect.succeed(false) }),
  );

export class PrivateSessionPool {
  readonly #name: string;
  readonly #used = new Map<Session, Set<DownloadItem>>();
  readonly #wiped: Session[] = [];

  constructor(name: string) {
    this.#name = name;
  }

  take(): Session {
    const taken = this.#wiped.pop() ?? session.fromPartition(`${this.#name}-${randomUUID()}`, { cache: false });
    const downloads = new Set<DownloadItem>();
    this.#used.set(taken, downloads);
    taken.on("will-download", (event, item) => trackDownload(downloads, event, item));
    return taken;
  }

  readonly release = Effect.fn("PrivateSessionPool.release")(function* (
    this: PrivateSessionPool,
    target: Session,
    closingPages: readonly WebContents[],
  ) {
    const downloads = this.#used.get(target);
    if (!downloads) return;
    yield* Effect.forEach(closingPages, pageDestroyed, { concurrency: "unbounded", discard: true }).pipe(
      Effect.timeoutOption(PAGE_CLOSE_WAIT_MS),
    );
    if (openSessionPages(target).length > 0) {
      yield* Effect.tryPromise(() => target.clearStorageData()).pipe(Effect.ignore);
      return;
    }
    const [active] = downloads;
    if (active) {
      active.once("done", () => Effect.runFork(this.release(target, [])));
      yield* Effect.tryPromise(() => target.clearStorageData()).pipe(Effect.ignore);
      return;
    }
    if (!this.#used.delete(target)) return;
    target.removeAllListeners("will-download");
    target.cookies.removeAllListeners("changed");
    if ((yield* wipe(target)) && openSessionPages(target).length === 0) this.#wiped.push(target);
    else logger.warn("A private browser session is not used again because its data was not fully removed.");
  });
}
