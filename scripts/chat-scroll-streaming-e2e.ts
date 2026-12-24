import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type Page } from "playwright-core";

const OUT = resolve(import.meta.dirname, "../.openbot-build/chat-scroll-streaming-e2e");
const SCROLL = ".conversation-scroll";
const AGENT_COMPOSER = ".composer [contenteditable='true']";
const REPLY = '[data-chat-search-message="reading-history-reply"]';

interface StoryCase {
  id: string;
  anchor?: string;
  composer?: string;
}

const STORIES: StoryCase[] = [
  { id: "conversation-conversation--streaming-while-reading-history", anchor: REPLY },
  { id: "conversation-conversation--streaming-while-reading-long-history", anchor: REPLY },
  {
    id: "conversation-conversation--reply-burst-while-reading-history",
    composer: AGENT_COMPOSER,
  },
  {
    id: "conversation-conversation--reply-burst-while-reading-long-history",
    composer: AGENT_COMPOSER,
  },
  { id: "conversation-channel--streaming-while-reading-history", anchor: REPLY },
  { id: "conversation-channel--streaming-while-reading-long-history", anchor: REPLY },
  { id: "conversation-channel--reply-burst-while-reading-history", composer: AGENT_COMPOSER },
  { id: "conversation-channel--reply-burst-while-reading-long-history", composer: AGENT_COMPOSER },
];
const LIVE_CALL_STORIES = [
  "conversation-conversation--gpt-live-voice-call",
  "conversation-conversation--gemini-live-voice-call",
];
const GROWTH = 400;
const TOLERANCE = 2;
const storybook = option("storybook");
assert.ok(storybook, "Pass --storybook=<url> with the URL that `bun run storybook:static` reports.");
const filters = option("stories")?.split(",");

function option(name: string): string | undefined {
  return process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}

interface Position {
  scrollTop: number;
  scrollHeight: number;
  distanceFromBottom: number;
  anchorTop: number;
}

interface HoldResult {
  before: Position;
  after: Position;
  scrollTopMoved: number;
  anchorMoved: number;
}

interface StoryResult {
  follows?: Position;
  followsAfterSidewaysSwipe?: Position;
  staysAtBottom?: Awaited<ReturnType<typeof measureFollowing>>;
  shortScrollUp?: HoldResult;
  longScrollUp?: HoldResult;
  followsAgain?: Position;
  arrowKeyScrollUp?: HoldResult;
  followsBeforeRailJump?: Position;
  railJump?: HoldResult;
  newMessageCounts?: number[];
  followsAfterJump?: Position;
  followsAfterSend?: Position;
  followsAfterFocusReturn?: Position;
  focusAbove?: HoldResult;
  liveCall?: LiveCallStep[];
  error?: string;
}

interface LiveCallStep {
  name: string;
  distanceFromBottom: number;
  scrollTopMoved: number;
}

interface Report {
  stories: Record<string, StoryResult>;
  passed: boolean;
}

const report: Report = { stories: {}, passed: false };

function position(page: Page, story: StoryCase, anchorIndex?: string): Promise<Position> {
  return page.evaluate(
    ({ scrollSelector, anchor, index }) => {
      const scroll = document.querySelector<HTMLElement>(scrollSelector);
      if (!scroll) throw new Error("The conversation is missing.");
      const row = anchor
        ? document.querySelector<HTMLElement>(anchor)
        : index !== undefined
          ? scroll.querySelector<HTMLElement>(`[data-index="${index}"]`)
          : null;
      return {
        scrollTop: scroll.scrollTop,
        scrollHeight: scroll.scrollHeight,
        distanceFromBottom: scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight,
        anchorTop: row ? row.getBoundingClientRect().top - scroll.getBoundingClientRect().top : Number.NaN,
      };
    },
    { scrollSelector: SCROLL, anchor: story.anchor, index: anchorIndex },
  );
}

function topRowIndex(page: Page): Promise<string | undefined> {
  return page.evaluate((scrollSelector) => {
    const scroll = document.querySelector<HTMLElement>(scrollSelector);
    if (!scroll) throw new Error("The conversation is missing.");
    const top = scroll.getBoundingClientRect().top;
    const rows = [...scroll.querySelectorAll<HTMLElement>("[data-index]")];
    return rows.find((row) => row.getBoundingClientRect().bottom > top)?.dataset.index;
  }, SCROLL);
}

async function waitForGrowth(page: Page, story: StoryCase): Promise<void> {
  const from = (await position(page, story)).scrollHeight;
  await page.waitForFunction(
    ([scrollSelector, height, growth]) =>
      (document.querySelector(scrollSelector)?.scrollHeight ?? 0) >= height + growth,
    [SCROLL, from, GROWTH] as const,
  );
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(undefined)))),
  );
}

async function scrollWith(page: Page, up: boolean, input: () => Promise<void>): Promise<void> {
  const from = await page.locator(SCROLL).evaluate((scroll) => scroll.scrollTop);
  await input();
  await page.waitForFunction(
    ({ scrollSelector, towardTop, from }) => {
      const scroll = document.querySelector<HTMLElement>(scrollSelector);
      if (!scroll) throw new Error("The conversation is missing.");
      return towardTop ? scroll.scrollTop < from : scroll.scrollTop > from;
    },
    { scrollSelector: SCROLL, towardTop: up, from },
  );
}

function wheel(page: Page, deltaY: number): Promise<void> {
  return scrollWith(page, deltaY < 0, () => page.mouse.wheel(0, deltaY));
}

async function longScrollUp(page: Page): Promise<void> {
  for (let step = 0; step < 8; step += 1) await wheel(page, -40);
}

async function holds(page: Page, story: StoryCase, scrollUp: () => Promise<void>): Promise<HoldResult> {
  await scrollUp();
  const anchorIndex = story.anchor ? undefined : await topRowIndex(page);
  const before = await position(page, story, anchorIndex);
  await waitForGrowth(page, story);
  const after = await position(page, story, anchorIndex);
  return {
    before,
    after,
    scrollTopMoved: after.scrollTop - before.scrollTop,
    anchorMoved: after.anchorTop - before.anchorTop,
  };
}

function assertHolds(story: string, name: string, hold: HoldResult): void {
  assert.ok(hold.after.distanceFromBottom > 80, `${story}: the chat went back to the bottom after ${name}.`);
  assert.ok(Math.abs(hold.scrollTopMoved) <= TOLERANCE, `${story}: the chat moved after ${name}.`);
  assert.ok(Math.abs(hold.anchorMoved) <= TOLERANCE, `${story}: the content moved after ${name}.`);
}

async function assertFollows(page: Page, story: StoryCase, name: string): Promise<Position> {
  await waitForGrowth(page, story);
  const result = await position(page, story);
  assert.ok(result.distanceFromBottom <= 80, `${story.id}: the chat does not follow ${name}.`);
  return result;
}

async function measureFollowing(page: Page, story: StoryCase) {
  const observation = await page.evaluate(
    async ({ selector, minimum }) => {
      const area = document.querySelector(selector);
      if (!area) throw new Error("The conversation is missing.");
      const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
      const read = () => {
        const { scrollHeight, scrollTop, clientHeight } = area;
        const row = Array.from(area.querySelectorAll("[data-index]")).at(-1);
        return {
          scrollHeight,
          scrollTop,
          clientHeight,
          gap: scrollHeight - clientHeight - scrollTop,
          lastIndex: row?.getAttribute("data-index"),
          rowHeight: row?.getBoundingClientRect().height,
          attached: area.isConnected,
        };
      };
      const first = read();
      const started = performance.now();
      let before = first;
      const start = first.scrollHeight;
      let largestDrop: { before: typeof before; after: typeof before } | undefined;
      let lost = false;
      let maxRemaining = 0;
      let minScrollTopDelta = 0;
      let samples = 1;
      while (samples <= 1800) {
        await frame();
        samples++;
        const after = read();
        if (before.gap > 80 && after.gap > 80) lost = true;
        maxRemaining = Math.max(after.gap, maxRemaining);
        const delta = after.scrollTop - before.scrollTop;
        if (delta < minScrollTopDelta) {
          minScrollTopDelta = delta;
          largestDrop = { before, after };
        }
        before = after;
        if (after.scrollHeight - start >= minimum) break;
      }
      const current = document.querySelector(selector);
      return {
        start,
        end: area.scrollHeight,
        first,
        last: before,
        elapsed: Math.round(performance.now() - started),
        visibility: document.visibilityState,
        sameArea: current === area,
        currentHeight: current?.scrollHeight,
        lost,
        samples,
        maxRemaining,
        minScrollTopDelta,
        largestDrop,
      };
    },
    { selector: SCROLL, minimum: GROWTH },
  );
  const { start, end, samples, maxRemaining, minScrollTopDelta, lost } = observation;
  assert(
    end - start >= GROWTH && samples > 1,
    `Expected ${story.id} to grow by at least ${GROWTH} px. ${JSON.stringify(observation)}`,
  );
  assert(!lost, `Two frames in ${story.id} were more than 80 pixels from the latest message.`);
  assert(
    minScrollTopDelta >= -TOLERANCE,
    `The chat moved up ${-minScrollTopDelta} px in ${story.id}. ${JSON.stringify(observation.largestDrop)}`,
  );
  await page.waitForFunction(
    ({ selector, limit }) => {
      const area = document.querySelector(selector);
      return area && area.scrollHeight - area.scrollTop <= area.clientHeight + limit;
    },
    { selector: SCROLL, limit: TOLERANCE },
  );
  return { maxRemaining, minScrollTopDelta, samples };
}

async function focusAbove(page: Page, preventScroll = false): Promise<void> {
  await page
    .locator(SCROLL)
    .first()
    .evaluate(async (area, stay) => {
      const ceiling = area.getBoundingClientRect().top - 200;
      const buttons = Array.from(area.querySelectorAll("button"));
      const target = buttons.findLast(
        (button) => button !== document.activeElement && button.getBoundingClientRect().bottom < ceiling,
      );
      if (!target) throw new Error("The test needs a button above the visible messages.");
      target.focus({ preventScroll: stay });
      for (let frame = 0; frame < 2; frame++) await new Promise<number>((resolve) => requestAnimationFrame(resolve));
    }, preventScroll);
}

async function railJump(page: Page): Promise<void> {
  await page
    .locator(SCROLL)
    .first()
    .evaluate(async (area) => {
      const sections = document.querySelectorAll<HTMLElement>(".chat-scroll-rail-link");
      const target = sections[sections.length - 5];
      if (!target) throw new Error("The test needs at least five sections on the rail.");
      target.click();
      let lastMovement = 0;
      let previous = area.scrollTop;
      for (let frame = 1; frame <= 1801; frame++) {
        await new Promise<number>((resolve) => requestAnimationFrame(resolve));
        const next = area.scrollTop;
        if (previous !== next) lastMovement = frame;
        if (frame - lastMovement >= 6) return;
        previous = next;
      }
      throw new Error("The chat continued to scroll after the rail jump.");
    });
}

async function newMessageCount(page: Page): Promise<number> {
  const label = await page.locator(".scroll-to-latest-count").textContent();
  return Number(label?.match(/\d+/)?.[0] ?? 0);
}

async function openStory(page: Page, story: StoryCase): Promise<void> {
  await page.goto(`${storybook}/iframe.html?id=${story.id}&viewMode=story`);
  const selector = `${SCROLL} ${story.anchor ?? '[data-chat-search-message^="reply-burst-"]'}`;
  const latest = page.locator(selector).last();
  await latest.waitFor();
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const firstText = await latest.textContent();
  await page.waitForFunction(
    ({ selector, initial }) => {
      const replies = document.querySelectorAll(selector);
      const text = replies.item(replies.length - 1)?.textContent;
      return text && text !== initial;
    },
    { selector, initial: firstText },
  );
}

async function checkStory(page: Page, story: StoryCase, result: StoryResult): Promise<void> {
  await openStory(page, story);
  const box = await page.locator(SCROLL).boundingBox();
  assert.ok(box, `${story.id}: the conversation has no box.`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

  result.follows = await assertFollows(page, story, "new content at the bottom");

  await page.mouse.wheel(-60, -1);
  result.followsAfterSidewaysSwipe = await assertFollows(page, story, "new content after a sideways swipe");

  result.staysAtBottom = await measureFollowing(page, story);
  result.shortScrollUp = await holds(page, story, () => wheel(page, -40));
  result.longScrollUp = await holds(page, story, () => longScrollUp(page));
  await page.screenshot({ path: resolve(OUT, `${story.id.replace("conversation-", "")}.png`) });
  assertHolds(story.id, "a short scroll up", result.shortScrollUp);
  assertHolds(story.id, "a long scroll up", result.longScrollUp);

  await wheel(page, 100_000);
  result.followsAgain = await assertFollows(page, story, "new content again at the bottom");

  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  result.arrowKeyScrollUp = await holds(page, story, () =>
    scrollWith(page, true, () => page.keyboard.press("ArrowUp")),
  );
  assertHolds(story.id, "a scroll up with the arrow key", result.arrowKeyScrollUp);

  if (!story.composer) return;
  const firstCount = await newMessageCount(page);
  await waitForGrowth(page, story);
  result.newMessageCounts = [firstCount, await newMessageCount(page)];
  assert.ok(firstCount > 0, `${story.id}: the jump button does not count the new messages.`);
  assert.ok(
    (result.newMessageCounts[1] ?? 0) > firstCount,
    `${story.id}: the jump button does not count the messages that arrived later.`,
  );
  await page.locator(".scroll-to-latest-button").click();
  result.followsAfterJump = await assertFollows(page, story, "new content after the jump to the latest message");

  await longScrollUp(page);
  await page.locator(story.composer).click();
  await page.keyboard.type("Thanks, keep going.");
  await page.keyboard.press("Enter");
  result.followsAfterSend = await assertFollows(page, story, "new content after a send");

  await focusAbove(page, true);
  result.followsAfterFocusReturn = await assertFollows(page, story, "new content after a focus return");

  result.focusAbove = await holds(page, story, () => focusAbove(page));
  assertHolds(story.id, "a focus move up", result.focusAbove);
}

async function addLiveCallRows(page: Page, ...rows: string[]): Promise<void> {
  const from = await page
    .locator(SCROLL)
    .first()
    .evaluate((scroll) => scroll.scrollHeight);
  await page.evaluate((detail) => document.dispatchEvent(new CustomEvent("story:live-call-rows", { detail })), rows);
  await page.waitForFunction(({ selector, height }) => (document.querySelector(selector)?.scrollHeight ?? 0) > height, {
    selector: SCROLL,
    height: from,
  });
  await page
    .locator(SCROLL)
    .first()
    .evaluate(async (scroll) => {
      let still = 0;
      for (let previous = Number.NaN; still < 12; ) {
        await new Promise<number>((done) => requestAnimationFrame(done));
        still = previous === scroll.scrollTop ? still + 1 : 0;
        previous = scroll.scrollTop;
      }
    });
}

async function showLiveCallThread(page: Page, open: boolean): Promise<void> {
  await page.evaluate((detail) => document.dispatchEvent(new CustomEvent("story:live-call-thread", { detail })), open);
  await page.waitForFunction(
    ({ selector, covered }) => document.querySelector(selector)?.classList.contains("conversation-covered") === covered,
    { selector: SCROLL, covered: open },
  );
}

async function checkLiveCall(page: Page, id: string, result: StoryResult): Promise<void> {
  const steps: LiveCallStep[] = [];
  result.liveCall = steps;
  const step = async (name: string, expected: "end" | "stays" | "reply start", ...rows: string[]) => {
    const before = await position(page, { id });
    await addLiveCallRows(page, ...rows);
    const after = await position(page, { id });
    const scrollTopMoved = after.scrollTop - before.scrollTop;
    steps.push({ name, distanceFromBottom: after.distanceFromBottom, scrollTopMoved });
    const atEnd = after.distanceFromBottom <= TOLERANCE;
    if (expected === "end") assert.ok(atEnd, `${id}: the chat is not at the end after ${name}.`);
    else assert.ok(!atEnd, `${id}: the chat went to the end after ${name}.`);
    if (expected === "stays") assert.ok(Math.abs(scrollTopMoved) <= TOLERANCE, `${id}: the chat moved after ${name}.`);
  };
  const toEnd = async () => {
    if ((await position(page, { id })).distanceFromBottom > TOLERANCE) await wheel(page, 100_000);
    await step("a short reply at the end", "end", "short-reply");
  };

  await page.goto(`${storybook}/iframe.html?id=${id}&viewMode=story`);
  const start = page.getByRole("button", { name: "Start voice conversation" });
  await start.waitFor();
  const box = await page.locator(SCROLL).boundingBox();
  assert.ok(box, `${id}: the conversation has no box.`);
  const overChat = () => page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await overChat();
  await toEnd();
  await step("a long reply with no call", "reply start", "long-reply");
  await step("a request with no call", "stays", "request");
  await start.click();
  await page.locator(".voice-pill-dock").waitFor();
  await overChat();

  await toEnd();
  await step("a long reply", "reply start", "long-reply");
  await step("a short reply with no request", "stays", "short-reply");
  await step("a message of another member", "stays", "member-message");
  await step("a routine", "stays", "routine");
  await step("a spoken request", "end", "request");
  await step("a short reply to the request", "end", "short-reply");
  await page.screenshot({ path: resolve(OUT, `${id.replace("conversation-", "")}.png`) });

  await step("a second long reply", "reply start", "long-reply");
  await wheel(page, 200);
  await wheel(page, -40);
  await step("a spoken request while reading the reply", "end", "request");

  await step("a third long reply", "reply start", "long-reply");
  await step("a spoken request with a long reply in one update", "reply start", "request", "long-reply");
  await step("a spoken request after that reply", "end", "request");

  await step("a long reply before a thread opens", "reply start", "long-reply");
  await showLiveCallThread(page, true);
  await addLiveCallRows(page, "request");
  await showLiveCallThread(page, false);
  await step("a short reply after a request with a thread open", "end", "short-reply");
  await step("the next spoken request", "end", "request");

  await step("a long reply before a visit to a thread", "reply start", "long-reply");
  await showLiveCallThread(page, true);
  await showLiveCallThread(page, false);
  await step("a short reply after the visit", "stays", "short-reply");
  await step("a spoken request after the visit", "end", "request");

  await showLiveCallThread(page, true);
  await addLiveCallRows(page, "request", "long-reply");
  await showLiveCallThread(page, false);
  await step("a spoken request after a long reply with a thread open", "end", "request");

  await step("a fourth long reply", "reply start", "long-reply");
  await longScrollUp(page);
  await step("a spoken request while reading older messages", "stays", "request");

  await toEnd();
  await longScrollUp(page);
  await step("a spoken request after a scroll up from the end", "stays", "request");
}

async function checkRailJump(page: Page, story: StoryCase, result: StoryResult): Promise<void> {
  await openStory(page, story);
  result.followsBeforeRailJump = await assertFollows(page, story, "new content before a rail jump");
  result.railJump = await holds(page, story, () => railJump(page));
  assertHolds(story.id, "a jump with the scroll rail", result.railJump);
}

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({
  channel: "chrome",
  args: ["--disable-smooth-scrolling", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
});
const smoothBrowser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 860 } });
  const smoothPage = await smoothBrowser.newPage({ viewport: { width: 1200, height: 860 } });
  for (const story of STORIES.filter(
    (candidate) => !filters || filters.some((filter) => candidate.id.includes(filter)),
  )) {
    const result: StoryResult = {};
    report.stories[story.id] = result;
    try {
      await checkStory(page, story, result);
      await checkRailJump(smoothPage, story, result);
    } catch (cause) {
      result.error = cause instanceof Error ? cause.message : String(cause);
    }
  }
  for (const id of LIVE_CALL_STORIES.filter((id) => !filters || filters.some((filter) => id.includes(filter)))) {
    const result: StoryResult = {};
    report.stories[id] = result;
    try {
      await checkLiveCall(page, id, result);
    } catch (cause) {
      result.error = cause instanceof Error ? cause.message : String(cause);
    }
  }
  assert.ok(Object.keys(report.stories).length > 0, "No story matched the filter.");
  const failures = Object.values(report.stories).flatMap((result) => (result.error ? [result.error] : []));
  report.passed = failures.length === 0;
  assert.equal(failures.length, 0, failures.join("\n"));
} finally {
  writeFileSync(resolve(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report)}\n`);
  await browser.close();
  await smoothBrowser.close();
}
