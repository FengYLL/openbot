import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { BrowserWindow, type WebContents, webContents } from "electron";
import { BrowserHost } from "../src/backend/browser-host";
import { runCauseEffect } from "../src/backend/effect-boundary";

const PATH = "/site-data";
const WAIT_MS = 5_000;
const EMPTY = "state-";
const HOST_ONLY = "state-host-local-database";
const WITH_PARENT = "state-host-parent-local-database";

const PAGE = `<!doctype html><meta charset="utf-8"><title>loading</title><script>
const cookies = document.cookie.split("; ");
const found = ["host", "parent"].filter((owner) => cookies.includes("session=" + owner));
if (localStorage.getItem("site") === "1") found.push("local");
const open = indexedDB.open("site-db", 1);
open.onupgradeneeded = () => open.result.createObjectStore("items");
open.onsuccess = () => {
  window.held = open.result;
  const read = open.result.transaction("items").objectStore("items").get("site");
  read.onsuccess = () => {
    if (read.result === 1) found.push("database");
    document.title = "state-" + found.join("-");
  };
};
</script>`;

const seed = (parentDomain: string | null) => `new Promise((resolve) => {
  document.cookie = "session=host; path=/; max-age=3600";
  ${parentDomain ? `document.cookie = "session=parent; domain=${parentDomain}; path=/; max-age=3600";` : ""}
  localStorage.setItem("site", "1");
  const write = window.held.transaction("items", "readwrite");
  write.objectStore("items").put(1, "site");
  write.oncomplete = () => resolve(true);
})`;

const BLOCKED_DELETE = `new Promise((resolve) => {
  const open = indexedDB.open("probe-db", 1);
  open.onsuccess = () => {
    window.probe = open.result;
    const removal = indexedDB.deleteDatabase("probe-db");
    removal.onblocked = () => resolve("blocked");
    removal.onsuccess = () => resolve("deleted");
  };
})`;

async function holdTabQueue(browser: BrowserHost, tabId: string, contents: WebContents) {
  const callId = `site-data-${crypto.randomUUID()}`;
  const held = { ended: false };
  const ended = runCauseEffect(
    browser.handleDynamicTool({
      namespace: "openbot_browser",
      tool: "evaluate",
      arguments: { tabId, expression: "new Promise((resolve) => { window.release = resolve; })", awaitPromise: true },
      ownerAgentId: "smoke-bot",
      threadId: "smoke-thread",
      turnId: callId,
      callId,
    }),
  ).then(() => {
    held.ended = true;
  });
  const deadline = Date.now() + WAIT_MS;
  while (!(await contents.executeJavaScript("typeof window.release === 'function'"))) {
    assert(Date.now() < deadline && !held.ended, "The agent script did not start.");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return {
    held,
    release: async () => {
      await contents.executeJavaScript("window.release(1); true");
      await ended;
    },
  };
}

export function answerSiteData(pathname: string, response: ServerResponse): boolean {
  if (pathname !== PATH) return false;
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.end(PAGE);
  return true;
}

async function waitForTitle(contents: WebContents, expected: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (contents.getTitle() !== expected) {
    assert(Date.now() < deadline, `${contents.getURL()} shows ${contents.getTitle()}, not ${expected}.`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export async function runSiteDataScenario(browser: BrowserHost, localOrigin: string): Promise<void> {
  const { port } = new URL(localOrigin);
  const origin = `http://web.site.localhost:${port}`;
  const parentOrigin = `http://site.localhost:${port}`;
  const otherOrigin = `http://other.localhost:${port}`;
  const cases: string[] = [];
  const tabIds: string[] = [];
  const open = async (tabOrigin: string, name: string) => {
    const url = `${tabOrigin}${PATH}?tab=${name}`;
    const tab = await runCauseEffect(browser.open(url, "smoke-thread", "smoke-bot"));
    tabIds.push(tab.id);
    const contents = webContents.getAllWebContents().find((candidate) => candidate.getURL() === url);
    assert(contents, `Browser contents were not created for ${url}.`);
    await waitForTitle(contents, EMPTY);
    return { id: tab.id, contents };
  };
  const reloadedTitle = async (tab: { id: string; contents: WebContents }, expected: string) => {
    await runCauseEffect(browser.reload(tab.id));
    await waitForTitle(tab.contents, expected);
  };

  try {
    const site = await open(origin, "one");
    const sameSite = await open(origin, "two");
    const parentSite = await open(parentOrigin, "three");
    const otherSite = await open(otherOrigin, "four");
    await site.contents.executeJavaScript(seed("site.localhost"));
    await parentSite.contents.executeJavaScript(seed(null));
    await otherSite.contents.executeJavaScript(seed(null));
    await reloadedTitle(site, WITH_PARENT);
    await reloadedTitle(sameSite, WITH_PARENT);
    await reloadedTitle(parentSite, WITH_PARENT);
    await reloadedTitle(otherSite, HOST_ONLY);

    assert.equal(await site.contents.executeJavaScript(BLOCKED_DELETE), "blocked");
    cases.push("a page cannot delete its open database");

    await assert.rejects(runCauseEffect(browser.clearSiteData(site.id, otherOrigin)), /another site/u);
    await reloadedTitle(site, WITH_PARENT);
    cases.push("a tab that moved to another site keeps its data");

    const script = await holdTabQueue(browser, sameSite.id, sameSite.contents);
    await runCauseEffect(browser.clearSiteData(site.id, origin));
    assert(!script.held.ended, "The clear waited for an agent script in another tab of the site.");
    cases.push("the clear does not wait for an agent script in another tab of the site");
    await waitForTitle(site.contents, EMPTY);
    cases.push("cookies of the host and its parent domain, localStorage and an open database are cleared");
    await script.release();
    await waitForTitle(sameSite.contents, EMPTY);
    cases.push("the other tab of the site loads again without the data");
    await reloadedTitle(parentSite, HOST_ONLY);
    cases.push("the parent domain keeps its host-only cookie of the same name and its storage");
    await reloadedTitle(otherSite, HOST_ONLY);
    cases.push("another site keeps its data");

    await mkdir(".openbot-build", { recursive: true });
    await writeFile(".openbot-build/browser-site-data.json", JSON.stringify({ status: "passed", cases }, null, 2));
  } finally {
    for (const tabId of tabIds) await runCauseEffect(browser.close(tabId));
  }
}

export async function runSiteDataRestartScenario(localOrigin: string, root: string): Promise<void> {
  const origin = `http://restart.localhost:${new URL(localOrigin).port}`;
  const downloads = join(root, "downloads");
  const statePath = join(root, "site-data-tabs.json");
  const window = new BrowserWindow({ show: false });
  const contentsOf = (url: string) => webContents.getAllWebContents().find((contents) => contents.getURL() === url);
  const siteUrl = `${origin}${PATH}?tab=saved`;
  const asleepUrl = `${origin}${PATH}?tab=asleep`;
  const saving = new BrowserHost(window, downloads, statePath);
  const saved = await runCauseEffect(saving.open(siteUrl, "smoke-thread", "smoke-bot"));
  await runCauseEffect(saving.open(asleepUrl, "smoke-thread", "smoke-bot"));
  const seeded = contentsOf(siteUrl);
  assert(seeded, "The tab to save was not created.");
  await waitForTitle(seeded, EMPTY);
  await seeded.executeJavaScript(seed(null));
  await runCauseEffect(saving.reload(saved.id));
  await waitForTitle(seeded, HOST_ONLY);
  await runCauseEffect(saving.destroy());

  const restored = new BrowserHost(window, downloads, statePath);
  try {
    await runCauseEffect(restored.restore());
    assert.equal(contentsOf(siteUrl), undefined, "The restored tab loaded before the clear.");
    await runCauseEffect(restored.clearSiteData(saved.id, origin));
    const deadline = Date.now() + WAIT_MS;
    while (contentsOf(siteUrl)?.getTitle() !== EMPTY) {
      assert(Date.now() < deadline, `The restored tab shows ${contentsOf(siteUrl)?.getTitle()}, not ${EMPTY}.`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await runCauseEffect(restored.reload(saved.id));
    assert.equal(contentsOf(asleepUrl), undefined, "The clear loaded another restored tab.");
  } finally {
    await runCauseEffect(restored.destroy());
    window.destroy();
  }
  process.stdout.write("BrowserHost: site data of a restored tab cleared.\n");
}
