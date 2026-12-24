const PAGE_WORK: ReadonlySet<string> = new Set(["mainFrame", "subFrame", "xhr"]);
const SENDING_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH"]);
const REQUEST_KEEP_MS = 60_000;
const FINISHED_PRUNE_SIZE = 256;

export interface PageRequestDetails {
  readonly id: number;
  readonly url: string;
  readonly method: string;
  readonly resourceType: string;
  readonly webContentsId?: number;
}

export interface PageRequestState {
  readonly pending: number;
  readonly changedAt: number;
}

interface OpenRequest {
  readonly url: string;
  readonly startedAt: number;
}

interface ContentsRequests {
  readonly open: Map<number, OpenRequest>;
  readonly finished: Map<string, number>;
  readonly scripts: Map<number, OpenRequest>;
  readonly sending: Set<number>;
  changedAt: number;
  sentAt: number;
}

export class BrowserPageRequests {
  readonly #contents = new Map<number, ContentsRequests>();

  started(details: PageRequestDetails): void {
    if (details.webContentsId === undefined) return;
    const isScript = details.resourceType === "script";
    if (!isScript && !PAGE_WORK.has(details.resourceType)) return;
    const requests = this.#requestsOf(details.webContentsId);
    const now = Date.now();
    if (isScript) {
      if (requests.scripts.size > FINISHED_PRUNE_SIZE) pruneOpen(requests.scripts, now);
      requests.scripts.set(details.id, { url: details.url, startedAt: now });
      return;
    }
    if (requests.open.size > FINISHED_PRUNE_SIZE) pruneOpen(requests.open, now);
    requests.open.set(details.id, { url: details.url, startedAt: now });
    requests.changedAt = now;
    if (!SENDING_METHODS.has(details.method)) return;
    requests.sending.add(details.id);
    requests.sentAt = now;
  }

  ended(details: PageRequestDetails): void {
    if (details.webContentsId === undefined) return;
    const requests = this.#contents.get(details.webContentsId);
    if (requests?.sending.delete(details.id)) requests.sentAt = Date.now();
    if (requests?.scripts.delete(details.id)) return;
    const request = requests?.open.get(details.id);
    if (!requests || !request) return;
    const now = Date.now();
    requests.open.delete(details.id);
    requests.finished.set(request.url, now);
    requests.changedAt = now;
    if (requests.finished.size > FINISHED_PRUNE_SIZE) pruneFinished(requests.finished, now);
  }

  forget(webContentsId: number): void {
    this.#contents.delete(webContentsId);
  }

  state(webContentsId: number, since: number): PageRequestState {
    const requests = this.#contents.get(webContentsId);
    if (!requests) return { pending: 0, changedAt: 0 };
    let pending = 0;
    for (const request of requests.open.values()) {
      if (request.startedAt < since) continue;
      const finishedAt = requests.finished.get(request.url);
      if (finishedAt !== undefined && finishedAt >= since && finishedAt <= request.startedAt) continue;
      pending += 1;
    }
    return { pending, changedAt: requests.changedAt };
  }

  loadsContent(webContentsId: number, since: number): boolean {
    const requests = this.#contents.get(webContentsId);
    if (!requests) return false;
    return [...requests.open.values(), ...requests.scripts.values()].some((request) => request.startedAt >= since);
  }

  sendsData(webContentsId: number, since: number): boolean {
    const requests = this.#contents.get(webContentsId);
    return requests !== undefined && (requests.sending.size > 0 || requests.sentAt >= since);
  }

  #requestsOf(webContentsId: number): ContentsRequests {
    const existing = this.#contents.get(webContentsId);
    if (existing) return existing;
    const created: ContentsRequests = {
      open: new Map(),
      finished: new Map(),
      scripts: new Map(),
      sending: new Set(),
      changedAt: 0,
      sentAt: 0,
    };
    this.#contents.set(webContentsId, created);
    return created;
  }
}

function pruneOpen(open: Map<number, OpenRequest>, now: number): void {
  for (const [id, request] of open) if (now - request.startedAt > REQUEST_KEEP_MS) open.delete(id);
}

function pruneFinished(finished: Map<string, number>, now: number): void {
  for (const [url, finishedAt] of finished) if (now - finishedAt > REQUEST_KEEP_MS) finished.delete(url);
  if (finished.size <= FINISHED_PRUNE_SIZE) return;
  const excess = finished.size - FINISHED_PRUNE_SIZE / 2;
  let removed = 0;
  for (const url of finished.keys()) {
    if (removed >= excess) break;
    finished.delete(url);
    removed += 1;
  }
}
