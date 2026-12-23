import { isBoolean, isDynamicRecord, isNumber } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { automationContextId, type SendCommand } from "./browser-cdp-values";

const BUSY_SELECTOR = `[aria-busy="true"], [class*="skeleton" i], [class*="shimmer" i]`;

export const SETTLE_BUSY_WAIT_MS = 2_000;

const SETTLE_EMPTY_WAIT_MS = 1_000;

const SETTLE_BLANK_WAIT_MS = 2_000;

const SETTLE_BLANK_READ_MS = 500;

export const SETTLE_RESERVE_MS = 1_000;

const SETTLE_YOUNG_DOCUMENT_MS = 2_500;

const SETTLE_AFTER_LOAD_MS = 500;

const SETTLE_QUIET_MS = 150;

const BUSY_FUNCTION = `() => [...document.querySelectorAll(${JSON.stringify(BUSY_SELECTOR)})].some((element) => {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
})`;

export const PAGE_SCRIPTS_DISABLED = "matchMedia('(scripting: none)').matches";

interface SettleProbe {
  busy: boolean;
  emptyWaitMs: number;
  blankWaitMs: number;
  document: number;
}

const evaluateMain = Effect.fn("Browser.evaluateSettle")(function* (
  send: SendCommand,
  expression: string,
  awaitPromise: boolean,
) {
  const contextId = yield* automationContextId(send);
  const result = yield* send("Runtime.evaluate", { expression, contextId, returnByValue: true, awaitPromise });
  return isDynamicRecord(result.result) ? result.result.value : undefined;
});

export const probeSettle = Effect.fn("Browser.probeSettle")(function* (send: SendCommand) {
  const value = yield* evaluateMain(
    send,
    `(() => {
  if (${PAGE_SCRIPTS_DISABLED})
    return { busy: false, emptyWaitMs: 0, blankWaitMs: 0, document: performance.timeOrigin };
  const now = performance.now();
  const loadEnd = performance.getEntriesByType("navigation")[0]?.loadEventEnd ?? 0;
  const emptyWaitMs = now >= ${SETTLE_YOUNG_DOCUMENT_MS}
    ? 0
    : loadEnd > 0
      ? Math.max(0, ${SETTLE_AFTER_LOAD_MS} - (now - loadEnd))
      : document.readyState === "complete"
        ? 0
        : ${SETTLE_EMPTY_WAIT_MS};
  const blankWaitMs = loadEnd > 0
    ? Math.max(${SETTLE_EMPTY_WAIT_MS}, ${SETTLE_BLANK_WAIT_MS} - (now - loadEnd))
    : ${SETTLE_BLANK_WAIT_MS};
  return {
    busy: (${BUSY_FUNCTION})(),
    emptyWaitMs: Math.round(emptyWaitMs),
    blankWaitMs: Math.round(blankWaitMs),
    document: performance.timeOrigin,
  };
})()`,
    false,
  ).pipe(Effect.catch(() => Effect.succeed(undefined)));
  if (
    !isDynamicRecord(value) ||
    !isBoolean(value.busy) ||
    !isNumber(value.emptyWaitMs) ||
    !isNumber(value.blankWaitMs) ||
    !isNumber(value.document)
  )
    return null;
  return {
    busy: value.busy,
    emptyWaitMs: value.emptyWaitMs,
    blankWaitMs: value.blankWaitMs,
    document: value.document,
  } satisfies SettleProbe;
});

export const waitForSettle = Effect.fn("Browser.waitForSettle")(function* (
  send: SendCommand,
  waitForChange: boolean,
  timeoutMs: number,
) {
  const limit = Math.max(1, Math.floor(timeoutMs));
  const value = yield* evaluateMain(
    send,
    `new Promise((resolve) => {
  const busy = ${BUSY_FUNCTION};
  let quietTimer;
  let changed = false;
  const finish = (value) => {
    observer.disconnect();
    clearTimeout(quietTimer);
    clearTimeout(limitTimer);
    resolve(value);
  };
  const settle = () => {
    clearTimeout(quietTimer);
    if (busy()) return;
    quietTimer = setTimeout(() => finish(true), ${SETTLE_QUIET_MS});
  };
  const observer = new MutationObserver(() => {
    changed = true;
    settle();
  });
  const limitTimer = setTimeout(() => finish(${waitForChange ? "changed && !busy()" : "!busy()"}), ${limit});
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  if (!${waitForChange}) settle();
})`,
    true,
  ).pipe(Effect.catch(() => Effect.succeed(false)));
  return value === true;
});

interface BlankPage<Page, Failure> {
  read: () => Effect.Effect<Page, Failure>;
  isBlank: (page: Page) => boolean;
  loadsContent: () => boolean;
  wasReplaced: () => boolean;
}

export const waitForFirstDraw = Effect.fn("Browser.waitForFirstDraw")(function* <Page, Failure>(
  send: SendCommand,
  probe: SettleProbe,
  budgetMs: number,
  page: BlankPage<Page, Failure>,
) {
  const started = Date.now();
  const limit = started + Math.min(probe.blankWaitMs, budgetMs);
  const idleLimit = Math.min(limit, started + probe.emptyWaitMs);
  let latest: Page | null = null;
  while (Date.now() < limit) {
    const now = Date.now();
    const waitMs = idleLimit > now ? idleLimit - now : Math.min(SETTLE_BLANK_READ_MS, limit - now);
    const loadedContent = page.loadsContent();
    const [changed] = yield* Effect.all(
      [waitForSettle(send, true, waitMs), Effect.sleep(Math.min(SETTLE_QUIET_MS, waitMs))],
      { concurrency: "unbounded" },
    );
    if (page.wasReplaced()) return latest;
    const read = yield* Effect.result(page.read());
    if (page.wasReplaced()) return latest;
    latest = yield* Effect.fromResult(read);
    const working = changed || loadedContent || page.loadsContent();
    if (!page.isBlank(latest) || (!working && Date.now() >= idleLimit)) return latest;
  }
  return latest;
});
