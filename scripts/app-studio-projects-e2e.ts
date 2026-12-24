import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { GameEngineStatus, StudioShareInput, StudioShareResult } from "@openbot/contracts/game-studio";
import type { AgentEvent, ChatWindowTarget, OpenBotDesktopApi } from "@openbot/contracts/ipc";
import { translateFor } from "@openbot/i18n";
import { chromium, type Page } from "playwright-core";
import { dockStoryOptions, fixtureOption } from "./browser-fixture";

declare global {
  interface Window {
    openbot: OpenBotDesktopApi;
    suggestAfterLastTurn: (text: string) => void;
    sendAgentEvent: (event: AgentEvent) => void;
    setGameTools: (status: GameEngineStatus) => void;
    gameBuilds: string[];
    closeGameWindows: () => void;
    gameWindowCalls: string[];
    sentFiles: { action: "create" | "send"; text: string; files: number }[];
    failNext: "import" | "send" | null;
    shareCalls: StudioShareInput["kind"][];
    nextShare: (result: StudioShareResult) => void;
  }
}

const { storybook, browserExecutable } = dockStoryOptions();
const only = fixtureOption("only");
const out = resolve(import.meta.dirname, "../.openbot-build/app-studio-projects");
const t = translateFor("en");
const report: { passed: boolean; checks: string[] } = { passed: false, checks: [] };
const rocket = t("app.gameStudio.rocket");
const fox = t("app.gameStudio.fox");
const farm = t("app.gameStudio.farm");
const firstDraft = "Give the rocket a purple trail";
const nextIdea = "A new puzzle";
const stories = ["start-with-an-idea", "saved-projects"] as const;

function captureAgentEvents() {
  const listeners = new Set<(event: AgentEvent) => void>();
  let lastTurn: Extract<AgentEvent, { type: "turn-completed" }> | undefined;
  const engineListeners = new Set<(status: GameEngineStatus) => void>();
  let api: OpenBotDesktopApi;
  window.gameBuilds = [];
  window.gameWindowCalls = [];
  window.setGameTools = (status) => {
    for (const listener of engineListeners) listener(status);
  };
  window.sendAgentEvent = (event) => {
    for (const listener of listeners) listener(event);
  };
  Object.defineProperty(window, "openbot", {
    configurable: true,
    get: () => api,
    set: (value: OpenBotDesktopApi) => {
      api = value;
      value.gameStudio.onEngineStatus = (listener) => {
        engineListeners.add(listener);
        return () => {
          engineListeners.delete(listener);
        };
      };
      let targets: ChatWindowTarget[] = [];
      const targetListeners = new Set<(targets: ChatWindowTarget[]) => void>();
      const showTargets = (next: ChatWindowTarget[]) => {
        targets = next;
        for (const listener of targetListeners) listener(next);
      };
      window.closeGameWindows = () => showTargets([]);
      value.gameStudio.listWindows = async () => targets;
      value.gameStudio.onWindowTargets = (listener) => {
        targetListeners.add(listener);
        return () => {
          targetListeners.delete(listener);
        };
      };
      value.gameStudio.openWindow = async (target) => {
        window.gameWindowCalls.push("open");
        showTargets([target]);
      };
      value.gameStudio.closeWindow = async () => {
        window.gameWindowCalls.push("close");
        showTargets([]);
      };
      value.gameStudio.build = async ({ agentId }) => {
        window.gameBuilds.push(agentId);
      };
      const subscribe = value.agent.onEvent;
      value.agent.onEvent = (listener) => {
        listeners.add(listener);
        const stop = subscribe((event) => {
          if (event.type === "turn-completed") lastTurn = event;
          listener(event);
        });
        return () => {
          listeners.delete(listener);
          stop();
        };
      };
    },
  });
  window.suggestAfterLastTurn = (text) => {
    if (!lastTurn) throw new Error("No turn has finished.");
    const { agentId, threadId, turnId } = lastTurn;
    window.sendAgentEvent({ type: "prompt-suggestion", agentId, threadId, turnId, text });
  };
}

function hideGamePage(page: Page) {
  return page.evaluateHandle(() => {
    const api = window.openbot.agent;
    const game = { page: false, listings: 0, turns: 0 };
    api.listWorkspaceDirectory = async () => {
      game.listings += 1;
      const names = game.page ? ["project.godot", "index.html"] : ["project.godot"];
      return {
        name: "Workspace",
        root: ".",
        path: ".",
        parentPath: null,
        truncated: false,
        entries: names.map((name) => ({ kind: "file" as const, name, path: name, size: 10, modifiedAt: 1 })),
      };
    };
    api.onEvent((event) => {
      if (event.type !== "turn-completed") return;
      game.turns += 1;
      game.listings = 0;
    });
    return game;
  });
}

async function checkBuiltPages(page: Page) {
  const studio = page.locator(".studio-page");
  const player = studio.locator(".game-player:visible");
  const apps = studio.getByRole("navigation", { name: t("app.gameStudio.projects"), exact: true });
  const openApp = (name: string) => apps.getByRole("button", { name, exact: true }).click();
  const downloading = (value: number | null) =>
    page.evaluate((next) => window.setGameTools({ downloading: next, building: [], problems: {} }), value);
  const loading = player.getByText(t("app.gameStudio.engineLoading"), { exact: true });
  await page.goto(`${storybook}/iframe.html?id=features-app-studio--saved-projects&viewMode=story`);
  await apps.waitFor({ timeout: 40_000 });
  const game = await hideGamePage(page);
  await openApp(rocket);
  await downloading(0.4);
  await loading.waitFor();
  await downloading(null);
  await player.getByRole("button", { name: t("app.gameStudio.ideaKeepGoing"), exact: true }).click();
  await page.waitForFunction((value) => value.turns > 0 && value.listings > 0, game);
  await game.evaluate((value) => {
    value.page = true;
  });
  await player.getByRole("button", { name: t("app.gameStudio.play"), exact: true }).waitFor();
  report.checks.push("A page that is built after the AI finished its work shows without a click.");

  const server = (name: string) =>
    page.locator(".window-rail").getByRole("button", { name: t("server.menu.open", { name }), exact: true });
  await game.evaluate((value) => {
    value.page = false;
  });
  await downloading(0.4);
  await server("Local").click();
  await page.getByRole("menuitem", { name: /^OpenBot team/ }).click();
  await server("OpenBot team").waitFor();
  const builds = await page.evaluate(() => window.gameBuilds.length);
  await openApp(fox);
  await player.getByText(t("app.gameStudio.idle"), { exact: true }).waitFor();
  assert.equal(await loading.count(), 0);
  assert.equal(await page.evaluate(() => window.gameBuilds.length), builds);
  report.checks.push("The download of the game tools on this computer does not show on a joined server.");
}

async function checkProblems(page: Page) {
  const studio = page.locator(".studio-page");
  const player = studio.locator(".game-player:visible");
  const button = (name: string) => player.getByRole("button", { name, exact: true });
  const agentId = "project-1";
  const idle: GameEngineStatus = { downloading: null, building: [], problems: {} };
  const tools = (status: Partial<GameEngineStatus>) =>
    page.evaluate((next) => window.setGameTools(next), { ...idle, ...status });
  const builds = (count: number) => page.waitForFunction((total) => window.gameBuilds.length === total, count);
  await page.goto(`${storybook}/iframe.html?id=features-app-studio--saved-projects&viewMode=story`);
  const savedApps = studio.getByRole("navigation", { name: t("app.gameStudio.projects"), exact: true });
  await savedApps.waitFor({ timeout: 40_000 });
  const game = await hideGamePage(page);
  await savedApps.getByRole("button", { name: rocket, exact: true }).click();
  await player.getByText(t("app.gameStudio.idle"), { exact: true }).waitFor();
  await builds(1);
  await button(t("app.gameStudio.ideaKeepGoing")).waitFor();
  report.checks.push("A game with no page is built when it opens. Keep making my game is there when nothing happens.");
  await tools({ downloading: 0.4 });
  await player.getByText(t("app.gameStudio.engineLoading"), { exact: true }).waitFor();
  await tools({ problems: { [agentId]: "offline" } });
  await player.getByText(t("app.gameStudio.toolsOffline"), { exact: true }).waitFor();
  await page.screenshot({ path: resolve(out, "problem-offline.png") });
  await button(t("common.retry")).click();
  await builds(2);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await builds(3);
  await tools({ problems: { [agentId]: "space" } });
  await player.getByText(t("app.gameStudio.computerFull"), { exact: true }).waitFor();
  await button(t("common.retry")).click();
  await builds(4);
  await tools({ problems: { [agentId]: "broken" } });
  await player.getByText(t("app.gameStudio.gameBroken"), { exact: true }).waitFor();
  await button(t("app.gameStudio.issue")).waitFor();
  report.checks.push("No internet, a full computer and a broken game each show plain words and one button.");
  await game.evaluate((value) => {
    value.page = true;
    window.dispatchEvent(new Event("focus"));
  });
  await player.getByText(t("app.gameStudio.changeBroken"), { exact: true }).waitFor();
  await button(t("app.gameStudio.play")).waitFor();
  await page.screenshot({ path: resolve(out, "problem-change.png") });
  await page.setViewportSize({ width: 380, height: 620 });
  assert.ok(await player.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
  await page.screenshot({ path: resolve(out, "problem-change-narrow.png") });
  await page.setViewportSize({ width: 1140, height: 760 });
  await button(t("app.gameStudio.issue")).click();
  const log = studio.getByRole("log");
  await log.getByText(t("app.gameStudio.changeBrokenPrompt"), { exact: true }).waitFor();
  await log.locator(".studio-message").nth(2).waitFor();
  await tools({});
  await player.getByText(t("app.gameStudio.changeBroken"), { exact: true }).waitFor({ state: "detached" });
  report.checks.push("A change that does not work keeps the version before it and offers Fix it.");
  const resetsAt = Math.floor(Date.now() / 1_000) + 3_600;
  await page.evaluate(
    async ({ id, resetsAt }) => {
      const api = window.openbot.agent;
      const read = api.readConversationPage;
      api.readConversationPage = async (input, serverId) => {
        const value = await read(input, serverId);
        if (value.agentId !== id) return value;
        return {
          ...value,
          revision: value.revision + 1_000,
          messages: [
            ...value.messages,
            {
              id: "held-request",
              author: "user",
              text: "Add a comet",
              status: "completed",
              createdAt: new Date().toISOString(),
              delivery: { id: "held-delivery", status: "queued", position: 1 },
            },
          ],
        };
      };
      window.sendAgentEvent({
        type: "runtime-snapshot",
        snapshot: {
          agents: [],
          activeTurns: [],
          work: [],
          latestMessages: [],
          attentionComplete: true,
          pendingPrompts: [],
          pendingApprovals: [],
          pendingBrowserTakeovers: [],
          failedTurns: [],
          usageLimits: [{ agentId: id, resetsAt }],
        },
      });
      window.dispatchEvent(new Event("focus"));
    },
    { id: agentId, resetsAt },
  );
  await log.getByText("Add a comet", { exact: true }).waitFor();
  await button(t("app.gameStudio.play")).waitFor();
  assert.equal(await log.getByText(t("app.gameStudio.working"), { exact: true }).count(), 0);
  await page.screenshot({ path: resolve(out, "limit.png") });
  const card = log.getByRole("button");
  const wait = log.getByText(t("app.gameStudio.limitReset", { reset: "" }).trim());
  await wait.or(card.first()).first().waitFor();
  report.checks.push("When the AI reaches its limit, the chat says so in place of the working message.");
  const ask = (requestId: string, question: string) =>
    page.evaluate(
      async ({ id, request, text }) => {
        const { threadId } = await window.openbot.agent.readConversationPage({ agentId: id });
        if (!threadId) throw new Error("The app has no conversation.");
        window.sendAgentEvent({
          type: "prompt",
          agentId: id,
          threadId,
          turnId: "question-turn",
          requestId: request,
          questions: [{ id: "color", header: "Color", question: text, isSecret: false, options: null }],
        });
      },
      { id: agentId, request: requestId, text: question },
    );
  const answer = log.getByRole("textbox");
  await ask("question-1", "What color is the comet?");
  await answer.fill("Bright green");
  await ask("question-1", "What color is the comet and its tail?");
  await log.getByText("What color is the comet and its tail?", { exact: true }).waitFor();
  assert.equal(await answer.inputValue(), "Bright green");
  await ask("question-2", "What color is the sky?");
  await log.getByText("What color is the sky?", { exact: true }).waitFor();
  assert.equal(await answer.inputValue(), "");
  report.checks.push("A typed answer stays when the same question arrives again. A new question starts empty.");
  await page.goto(`${storybook}/iframe.html?id=features-app-studio--helpers-at-work&viewMode=story`);
  const row = (name: string) =>
    studio
      .getByRole("navigation", { name: t("app.gameStudio.projects"), exact: true })
      .getByRole("listitem")
      .filter({ hasText: name });
  await row("Rocket Timer").locator('[data-kind="working"]').waitFor({ timeout: 40_000 });
  await row("Rocket Timer").locator(".studio-working-dots i").first().waitFor();
  await row("Fox Jump").locator(".studio-row-open").click();
  await row("Fox Jump").locator('[aria-current="page"]').waitFor();
  assert.ok(await row("Rocket Timer").getByText(t("app.gameStudio.working"), { exact: true }).isVisible());
  assert.equal(await studio.locator(".studio-side [data-kind]").count(), 1);
  report.checks.push("The list shows which app the AI works on, also while a different app is open.");
}

async function checkFiles(page: Page) {
  const studio = page.locator(".studio-page");
  const editor = studio.locator('[contenteditable="true"]:visible');
  const prompt = studio.locator(".studio-prompt:visible");
  const chips = prompt.locator(".composer-attachment");
  const log = studio.locator(".studio-log:visible");
  const sent = studio.locator('.studio-message[data-align="end"]:visible');
  const send = prompt.getByRole("button", { name: t("agent.dock.send"), exact: true });
  const chooser = prompt.locator('input[type="file"]');
  const remove = (name: string) =>
    prompt.getByRole("button", { name: t("composer.attachment.remove", { name }), exact: true });
  await page.setContent('<body style="margin:0;background:#8fd3ff;font-size:120px;line-height:200px">🦊</body>');
  const picture = {
    name: "fox drawing.png",
    mimeType: "image/png",
    buffer: await page.screenshot({ clip: { x: 0, y: 0, width: 240, height: 200 } }),
  };
  const sound = { name: "jump.wav", mimeType: "audio/wav", buffer: Buffer.alloc(2048) };
  const give = (event: "paste" | "drop", file: typeof picture) =>
    editor.evaluate(
      (target, { event, name, mimeType, bytes }) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)], name, { type: mimeType }));
        const init = { bubbles: true, cancelable: true };
        if (event === "paste") {
          target.dispatchEvent(new ClipboardEvent("paste", { ...init, clipboardData: data }));
          return;
        }
        const zone = target.closest(".studio-body, .studio-discussion");
        if (!zone) throw new Error("There is no drop area.");
        zone.dispatchEvent(new DragEvent("dragover", { ...init, dataTransfer: data }));
        zone.dispatchEvent(new DragEvent("drop", { ...init, dataTransfer: data }));
      },
      { event, name: file.name, mimeType: file.mimeType, bytes: [...file.buffer] },
    );
  const count = async (total: number) => {
    if (total) await chips.nth(total - 1).waitFor();
    await chips.nth(total).waitFor({ state: "detached" });
    await prompt.locator('[data-upload="uploading"]').waitFor({ state: "detached" });
  };

  await page.goto(`${storybook}/iframe.html?id=features-app-studio--saved-projects&viewMode=story`);
  await studio
    .getByRole("navigation", { name: t("app.gameStudio.projects"), exact: true })
    .waitFor({ timeout: 40_000 });
  await page.evaluate(() => {
    const { agent } = window.openbot;
    const { createAgent, sendMessage, importAttachmentData } = agent;
    window.sentFiles = [];
    window.failNext = null;
    const fails = (action: "import" | "send") => {
      if (window.failNext !== action) return;
      window.failNext = null;
      throw new Error(`The test stopped this ${action}.`);
    };
    agent.createAgent = async (input, serverId) => {
      window.sentFiles.push({
        action: "create",
        text: input.initialMessage ?? "",
        files: input.attachmentDraftIds?.length ?? 0,
      });
      return createAgent(input, serverId);
    };
    agent.sendMessage = async (input, serverId) => {
      fails("send");
      window.sentFiles.push({ action: "send", text: input.text, files: input.attachmentDraftIds?.length ?? 0 });
      return sendMessage(input, serverId);
    };
    agent.importAttachmentData = async (data, serverId) => {
      fails("import");
      return importAttachmentData(data, serverId);
    };
  });
  const lastSent = () => page.evaluate(() => window.sentFiles.at(-1));

  await prompt.getByRole("button", { name: t("app.gameStudio.addFiles"), exact: true }).waitFor();
  assert.ok(await send.isDisabled());
  await chooser.setInputFiles([picture, sound]);
  await count(2);
  await page.screenshot({ path: resolve(out, "files-start.png") });
  await remove(sound.name).click();
  await count(1);
  await give("paste", sound);
  await count(2);
  await give("drop", { ...sound, name: "music.wav" });
  await count(3);
  await studio
    .getByRole("navigation", { name: t("app.gameStudio.projects"), exact: true })
    .getByRole("button", { name: fox, exact: true })
    .click();
  await log.waitFor();
  await count(0);
  await studio
    .getByRole("button", { name: t("app.gameStudio.newProject"), exact: true })
    .first()
    .click();
  await count(3);
  report.checks.push("The button, paste and drop add files. Files stay with their game when another game opens.");
  await page.setViewportSize({ width: 380, height: 720 });
  await page.screenshot({ path: resolve(out, "files-start-380.png") });
  await page.setViewportSize({ width: 1140, height: 760 });
  await send.click();
  await sent.locator("img").first().waitFor();
  const created = await page.evaluate(() => window.sentFiles.filter(({ action }) => action === "create"));
  assert.deepEqual(created, [{ action: "create", text: t("app.gameStudio.fileIdea"), files: 3 }]);
  assert.equal(await sent.count(), 1);
  assert.equal(await sent.locator(".composer-attachment").count(), 3);
  await count(0);
  report.checks.push("Files without words start a game. The first message shows the picture and the sounds.");

  await page.evaluate(() => {
    window.failNext = "import";
  });
  await give("drop", picture);
  await page.getByText("The test stopped this import.", { exact: true }).first().waitFor();
  await count(0);
  await give("paste", picture);
  await count(1);
  await page.evaluate(() => {
    window.failNext = "send";
  });
  await editor.fill("Use this fox");
  await editor.press("Enter");
  await page.getByText("The test stopped this send.", { exact: true }).first().waitFor();
  await count(1);
  assert.equal((await editor.innerText()).trim(), "Use this fox");
  await page.screenshot({ path: resolve(out, "files-failed.png") });
  await editor.press("Enter");
  await sent.nth(1).locator("img").waitFor();
  assert.deepEqual(await lastSent(), { action: "send", text: "Use this fox", files: 1 });
  await count(0);
  report.checks.push("A failed message keeps its text and its files. The next try sends them once.");
  await give("paste", sound);
  await count(1);
  await send.click();
  await sent.nth(2).locator(".composer-attachment").waitFor();
  assert.deepEqual(await lastSent(), { action: "send", text: "", files: 1 });
  assert.equal(await sent.count(), 3);
  await page.screenshot({ path: resolve(out, "files-project.png") });
  report.checks.push("In a project, a file without words sends.");

  const folder = resolve(out, "my art");
  await mkdir(resolve(folder, "sounds"), { recursive: true });
  await writeFile(resolve(folder, picture.name), picture.buffer);
  await writeFile(resolve(folder, "sounds", sound.name), sound.buffer);
  await writeFile(resolve(folder, ".hidden"), "x");
  await page.evaluate(() => {
    const { agent } = window.openbot;
    const name = "index.html";
    const bytes = new TextEncoder().encode("<!doctype html><h1>Game</h1>");
    agent.listWorkspaceDirectory = async () => ({
      name: "Workspace",
      root: ".",
      path: ".",
      parentPath: null,
      truncated: false,
      entries: [{ kind: "file", name, path: name, size: bytes.length, modifiedAt: 1 }],
    });
    agent.previewWorkspaceFile = async () => ({
      name,
      size: bytes.length,
      mimeType: "text/html",
      previewKind: "text",
      bytes,
    });
  });
  await studio
    .getByRole("button", { name: t("app.gameStudio.newProject"), exact: true })
    .first()
    .click();
  await studio
    .getByRole("navigation", { name: t("app.gameStudio.projects"), exact: true })
    .getByRole("button", { name: fox, exact: true })
    .click();
  await studio.getByRole("button", { name: t("app.gameStudio.playHere"), exact: true }).click();
  const game = await studio.locator(".studio-stage:visible iframe").boundingBox();
  assert.ok(game);
  const mouse = await page.context().newCDPSession(page);
  const data = { items: [], files: [folder], dragOperationsMask: 1 };
  const over = { x: game.x + game.width / 2, y: game.y + game.height / 2, data };
  await mouse.send("Input.dispatchDragEvent", { ...over, type: "dragEnter", x: 60, y: 10 });
  await mouse.send("Input.dispatchDragEvent", { ...over, type: "dragOver", x: 60, y: 10 });
  await studio.locator(".studio-project[data-file-drag]:visible").waitFor();
  await mouse.send("Input.dispatchDragEvent", { ...over, type: "dragOver" });
  await mouse.send("Input.dispatchDragEvent", { ...over, type: "dragOver", x: over.x + 5 });
  await prompt.and(page.locator("[data-dropping]")).waitFor();
  await page.screenshot({ path: resolve(out, "files-over-game.png") });
  await mouse.send("Input.dispatchDragEvent", { ...over, type: "drop" });
  await count(2);
  await remove(picture.name).waitFor();
  await remove(sound.name).waitFor();
  await prompt.and(page.locator("[data-dropping]")).waitFor({ state: "detached" });
  await studio.locator(".studio-project[data-file-drag]").first().waitFor({ state: "detached" });
  report.checks.push("A folder dropped on the running game adds its files to the next message.");
}

async function checkShare(page: Page) {
  const studio = page.locator(".studio-page");
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  const link = dialog.getByRole("textbox", { name: t("app.gameStudio.shareLink"), exact: true });
  const day = 24 * 60 * 60 * 1_000;
  const shared = (days: number, current = true): StudioShareResult => ({
    kind: "shared",
    url: "https://fox-jump-7k3m.openbot.site/",
    expiresAt: Date.now() + days * day,
    current,
  });
  const answer = (result: StudioShareResult) => page.evaluate((next) => window.nextShare(next), result);
  const calls = (count: number) =>
    page
      .waitForFunction((total) => window.shareCalls.length === total, count)
      .then(() => page.evaluate(() => window.shareCalls.at(-1)));
  const open = async () => {
    await studio.getByRole("button", { name: t("settings.profile.share.action"), exact: true }).click();
    await dialog.waitFor();
  };
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(`${storybook}/iframe.html?id=features-app-studio--saved-projects&viewMode=story`);
  const savedApps = studio.getByRole("navigation", { name: t("app.gameStudio.projects"), exact: true });
  await savedApps.waitFor({ timeout: 40_000 });
  await page.evaluate(() => {
    const waiting: ((result: StudioShareResult) => void)[] = [];
    window.shareCalls = [];
    window.nextShare = (result) => waiting.shift()?.(result);
    window.openbot.gameStudio.share = ({ kind }) =>
      new Promise((done) => {
        waiting.push(done);
        window.shareCalls.push(kind);
      });
  });
  const shareButton = studio.getByRole("button", { name: t("settings.profile.share.action"), exact: true });
  const menuShare = page.getByRole("menuitem", { name: t("app.gameStudio.share"), exact: true });
  const openMenu = () => studio.getByRole("button", { name: t("chat.actions.more"), exact: true }).click();
  await savedApps.getByRole("button", { name: fox, exact: true }).click();
  await studio.getByText(t("app.gameStudio.idle"), { exact: true }).waitFor();
  assert.equal(await shareButton.count(), 0);
  await openMenu();
  await menuShare.waitFor();
  await page.keyboard.press("Escape");
  await savedApps.getByRole("button", { name: rocket, exact: true }).click();
  await shareButton.waitFor();
  await openMenu();
  await page.getByRole("menuitem", { name: t("common.rename"), exact: true }).waitFor();
  assert.equal(await menuShare.count(), 0);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 380, height: 620 });
  assert.ok(await shareButton.evaluate((el) => el.getBoundingClientRect().right <= innerWidth));
  await page.screenshot({ path: resolve(out, "share-button-narrow.png") });
  await page.setViewportSize({ width: 1140, height: 760 });
  report.checks.push(
    "A finished game has one Share button, also in a narrow window. A game that is not made yet has none.",
  );
  await open();
  assert.equal(await calls(1), "status");
  await answer({ kind: "private" });
  await dialog.getByText(t("app.gameStudio.shareIntro"), { exact: true }).waitFor();
  await button(t("app.gameStudio.shareMake")).click();
  assert.equal(await calls(2), "share");
  await dialog.getByText(t("app.gameStudio.shareMaking"), { exact: true }).waitFor();
  await page.screenshot({ path: resolve(out, "share-making.png") });
  await answer({ kind: "refused", problem: "limit" });
  await dialog.getByText(t("app.gameStudio.shareLimit"), { exact: true }).waitFor();
  await page.screenshot({ path: resolve(out, "share-limit.png") });
  await button(t("app.gameStudio.shareMake")).click();
  assert.equal(await calls(3), "share");
  await dialog.getByText(t("app.gameStudio.shareLimit"), { exact: true }).waitFor({ state: "detached" });
  await answer(shared(30));
  await link.waitFor();
  assert.equal(await link.inputValue(), "https://fox-jump-7k3m.openbot.site/");
  await button(t("billing.referral.link.copy")).click();
  await page.waitForFunction(async () => (await navigator.clipboard.readText()).includes("fox-jump-7k3m"));
  await button(t("common.done")).click();
  await dialog.waitFor({ state: "detached" });
  report.checks.push(
    "A game gets a link that can be copied. A refused link says why in plain words and can be retried.",
  );

  await open();
  assert.equal(await calls(4), "status");
  await answer(shared(20, false));
  await dialog.getByText(t("app.gameStudio.shareOld"), { exact: true }).waitFor();
  await page.setViewportSize({ width: 380, height: 620 });
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.screenshot({ path: resolve(out, "share-old-narrow.png") });
  await page.setViewportSize({ width: 1140, height: 760 });
  await button(t("app.gameStudio.shareUpdate")).click();
  assert.equal(await calls(5), "share");
  await answer(shared(3));
  await button(t("app.gameStudio.shareUpdate")).waitFor();
  assert.equal(await dialog.getByText(t("app.gameStudio.shareOld"), { exact: true }).count(), 0);
  await page.screenshot({ path: resolve(out, "share-ending.png") });
  await button(t("app.gameStudio.shareUpdate")).click();
  assert.equal(await calls(6), "share");
  await answer(shared(30));
  await button(t("app.gameStudio.shareStop")).click();
  assert.equal(await calls(7), "stop");
  await answer({ kind: "private" });
  await button(t("app.gameStudio.shareMake")).waitFor();
  assert.equal(await link.count(), 0);
  await button(t("common.cancel")).click();
  await dialog.waitFor({ state: "detached" });
  report.checks.push("A changed game, and a link that ends soon, offer Update. Stop sharing removes the link.");
}

async function checkStudio(page: Page, story: (typeof stories)[number]) {
  const studio = page.locator(".studio-page");
  const button = (name: string) => studio.getByRole("button", { name, exact: true });
  const rail = (name: string) => page.locator(".window-rail").getByRole("button", { name, exact: true });
  const list = studio.getByRole("navigation", { name: t("app.gameStudio.projects"), exact: true });
  const app = (name: string) => list.locator(".studio-row-open").filter({ has: page.getByText(name, { exact: true }) });
  const heading = studio.getByRole("heading", { name: t("app.rail.gameStudio"), exact: true });
  const selectedApp = list.locator('[aria-current="page"]');
  const pageName = studio.locator(".studio-page-name");
  const appNames = () => list.locator(".studio-rows .studio-row-name").allInnerTexts();
  const hideList = button(t("app.gameStudio.hideList"));
  const showList = button(t("app.gameStudio.showList"));
  const current = studio.locator(".studio-panel:not([hidden])");
  const editor = studio.locator(".composer-editor-surface:visible");
  const log = studio.getByRole("log");
  const send = button(t("agent.dock.send"));
  const newProject = button(t("app.gameStudio.newProject"));
  const gameMenu = button(t("chat.actions.more"));
  const menuItem = (name: string) => page.getByRole("menuitem", { name, exact: true });
  const openHistory = async () => {
    await gameMenu.click();
    await menuItem(t("app.gameStudio.history")).click();
  };
  const hidePreview = button(t("app.gameStudio.hidePreview"));
  const showPreview = button(t("app.gameStudio.showPreview"));
  const discussion = current.locator(".studio-discussion");
  const stage = current.locator(".studio-stage");
  const divider = studio.getByRole("separator", { name: t("app.gameStudio.resizeChat") });
  const settled = () =>
    page.waitForFunction(() =>
      document
        .getAnimations()
        .filter((item) => item.timeline === document.timeline)
        .every((item) => item.playState !== "running" || item.effect?.getTiming().iterations === Infinity),
    );
  async function checkHistory() {
    const history = studio.getByRole("region", { name: t("app.gameStudio.history"), exact: true });
    const version = (number: number) =>
      history.getByRole("button", { name: new RegExp(`${t("app.gameStudio.version", { number })}\\b`) });
    const restore = history.getByRole("button", { name: t("app.gameStudio.restore", { number: 1 }), exact: true });
    const earlier = studio.locator(".studio-version-stage").frameLocator("iframe");
    const running = stage.frameLocator("iframe");
    const example = await page.evaluateHandle(() => {
      const { gameStudio } = window.openbot;
      const read = gameStudio.history;
      let mode: "edit" | "empty" | "missing" | "readOnly" | "busy" | "changed" | "fail" = "edit";
      gameStudio.history = async (input, serverId) => {
        if (input.kind === "restore" && mode === "changed") return { kind: "changed" };
        if (input.kind === "restore" && mode !== "edit") return { kind: "unavailable" };
        if (input.kind === "preview" && mode === "missing" && Number(input.version) === 1) return { kind: "empty" };
        const value = await read(input, serverId);
        if (value.kind !== "versions") return value;
        return {
          ...value,
          items: mode === "empty" ? [] : value.items,
          canRestore: mode !== "readOnly",
          busy: mode === "busy",
        };
      };
      return (value: typeof mode) => {
        mode = value;
      };
    });
    const close = history.getByRole("button", { name: t("common.back"), exact: true });
    if (await hidePreview.isVisible()) await hidePreview.click();
    await example.evaluate((fn) => fn("empty"));
    await openHistory();
    await history.getByText(t("app.gameStudio.noVersions")).waitFor();
    await close.click();
    await example.evaluate((fn) => fn("missing"));
    await openHistory();
    await version(1).click();
    await studio.getByText(t("app.gameStudio.emptyVersion")).waitFor();
    assert.equal(await restore.count(), 0);
    await close.click();
    report.checks.push("A version with no game files has a clear message and no restore button.");
    await example.evaluate((fn) => fn("readOnly"));
    await openHistory();
    await version(1).click();
    await earlier.getByText("0 / 3", { exact: true }).waitFor();
    assert.equal(await restore.count(), 0);
    await page.keyboard.press("Escape");
    await history.waitFor({ state: "detached" });
    await showPreview.click();
    await button(t("app.gameStudio.playHere")).click();
    await running.locator("#star").click();
    await example.evaluate((fn) => fn("busy"));
    await openHistory();
    await history.getByText(t("app.gameStudio.busyVersion")).waitFor();
    await example.evaluate((fn) => fn("edit"));
    await history.getByRole("button", { name: t("common.retry") }).click();
    await history.getByText(t("app.gameStudio.busyVersion")).waitFor({ state: "hidden" });
    await version(2).getByText(t("app.gameStudio.current")).waitFor();
    await version(2).getByText(t("app.gameStudio.rocketHomework")).waitFor();
    await version(1).click();
    await earlier.getByText("0 / 3", { exact: true }).waitFor();
    await earlier.locator("#star").click();
    assert.equal(await earlier.locator("#score").innerText(), "1 / 3");
    await page.screenshot({ path: resolve(out, "history.png") });
    await page.setViewportSize({ width: 380, height: 620 });
    const restoreButton = await restore.elementHandle();
    await page.waitForFunction((el) => {
      const rect = el?.getBoundingClientRect();
      return rect && rect.x >= 0 && rect.y >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
    }, restoreButton);
    assert.ok(await history.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
    await page.screenshot({ path: resolve(out, "history-narrow.png") });
    await close.click();
    await page.setViewportSize({ width: 1440, height: 760 });
    assert.equal(await running.locator("#score").innerText(), "1 / 5");
    assert.equal(await editor.innerText(), firstDraft);
    report.checks.push(
      "History opens with the preview closed. It supports empty, busy, read-only and narrow views. Trying another version keeps the running game and draft.",
    );
    await example.evaluate((fn) => fn("changed"));
    await openHistory();
    await version(1).click();
    await restore.click();
    await history.getByText(t("app.gameStudio.changedVersion")).waitFor();
    await version(2).and(history.locator('[aria-pressed="true"]')).waitFor();
    await version(1).click();
    await example.evaluate((fn) => fn("fail"));
    await restore.click();
    await history.getByText(t("app.gameStudio.restoreFailed")).waitFor();
    await example.evaluate((fn) => fn("edit"));
    await restore.click();
    await history.waitFor({ state: "detached" });
    await running.getByText("0 / 3", { exact: true }).waitFor();
    await page.getByRole("button", { name: t("menu.undo"), exact: true }).click();
    await running.getByText("0 / 5", { exact: true }).waitFor();
    assert.equal(await editor.innerText(), firstDraft);
    await openHistory();
    await version(4)
      .getByText(t("app.gameStudio.restored", { number: 2 }))
      .waitFor();
    await version(3)
      .getByText(t("app.gameStudio.restored", { number: 1 }))
      .waitFor();
    await close.click();
    await example.dispose();
    report.checks.push(
      "A stale version reloads. A failed restore can be retried. Restore and Undo reload the game, keep the draft and appear in History.",
    );
  }

  async function dragDivider(dx: number, dy: number) {
    const rect = await divider.boundingBox();
    assert.ok(rect);
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 6 });
    await page.mouse.up();
  }
  async function checkVoice() {
    const input = studio.locator(".studio-prompt .composer:visible");
    const recording = studio.locator(".studio-prompt[data-recording]");
    const bounds = await input.boundingBox();
    assert.ok(bounds);
    await studio.locator(".dictation-button:visible").click();
    await recording.waitFor();
    assert.deepEqual(await input.boundingBox(), bounds);
    await page.keyboard.press("Escape");
    await recording.waitFor({ state: "detached" });
    assert.deepEqual(await input.boundingBox(), bounds);
  }
  const openProject = async (name: string) => {
    await app(name).click({ timeout: 40_000 });
    await app(name).and(selectedApp).waitFor();
    assert.equal(await pageName.innerText(), name);
  };
  const switchProject = async (name: string) => {
    await openProject(name);
    await studio
      .getByRole("region", { name, exact: true })
      .getByRole("log")
      .locator(".studio-message")
      .first()
      .waitFor();
  };
  const starters = studio.locator(".studio-starters");
  const suggestion = studio.locator(".composer-editor-suggestion-text:visible");
  async function checkSuggestion() {
    const idea = await suggestion.innerText();
    await editor.focus();
    await editor.press("Tab");
    assert.equal(await editor.innerText(), idea);
    await editor.fill("");
    await suggestion.getByText(idea, { exact: true }).waitFor();
    await editor.press("Escape");
    await suggestion.waitFor({ state: "detached" });
    await editor.fill(idea);
    return idea;
  }
  async function openStarter(name: string) {
    await starters.getByRole("button", { name, exact: true }).click();
    await log.getByText(t("app.gameStudio.starterReady"), { exact: true }).waitFor();
    assert.equal(await pageName.innerText(), name);
    assert.equal(await current.locator(".game-player").count(), 1);
    await stage.locator("iframe").waitFor();
  }
  await page.goto(`${storybook}/iframe.html?id=features-app-studio--${story}&viewMode=story`);
  if (story === "saved-projects") return checkSavedProjects();
  await heading.waitFor({ timeout: 40_000 });
  assert.ok(await heading.evaluate((el) => el.clientWidth <= 1 && getComputedStyle(el).clipPath !== "none"));
  await studio.locator(".provider-model-trigger").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await checkVoice();
  await checkSuggestion();
  await editor.fill("");
  report.checks.push("Tab uses the idea in the empty input box. Escape hides it.");
  assert.equal(await hidePreview.count(), 0);
  const gameFile = await page.evaluateHandle(() => {
    const api = window.openbot.agent;
    const name = "index.html";
    let modifiedAt = 1;
    let mode: "good" | "broken" | "offline" = "good";
    const bytes = new TextEncoder().encode(
      '<!doctype html><button id="points">0</button><script>let n=0;points.onclick=()=>points.textContent=String(++n)</script>',
    );
    api.listWorkspaceDirectory = async () => ({
      name: "Workspace",
      root: ".",
      path: ".",
      parentPath: null,
      truncated: false,
      entries: [{ kind: "file", name, path: name, size: bytes.length, modifiedAt }],
    });
    api.previewWorkspaceFile = async () => {
      if (mode === "offline") throw new Error("Offline");
      return {
        name,
        size: bytes.length,
        mimeType: mode === "good" ? "text/html" : "text/plain",
        previewKind: "text",
        bytes,
      };
    };
    return (next: typeof mode | "changed") => {
      if (next === "changed") modifiedAt++;
      else mode = next;
    };
  });
  await openStarter(rocket);
  await button(t("app.gameStudio.rocketPlanet")).waitFor();
  await button(t("app.gameStudio.rocketHomework")).click();
  await log.getByText(t("app.gameStudio.rocketHomework"), { exact: true }).waitFor();
  await log.locator(".studio-message").nth(1).waitFor();
  await editor.fill(firstDraft);
  await checkVoice();
  assert.equal(await editor.innerText(), firstDraft);
  report.checks.push("Recording and cancel keep both input boxes in place and preserve the draft.");
  const left = await discussion.boundingBox();
  const right = await stage.boundingBox();
  assert.ok(left && right && left.x + left.width <= right.x + 1);
  const score = stage.frameLocator("iframe").locator("#points");
  await score.click();
  assert.equal(await score.innerText(), "1");
  await button(t("app.gameStudio.restart")).click();
  await score.getByText("0", { exact: true }).waitFor();
  await score.click();
  report.checks.push(
    "One picture opens a finished app that runs at once. Its ideas change it. Restart starts it again.",
  );
  const openWindow = button(t("conversation.sidePanel.openWindow"));
  const playHere = button(t("app.gameStudio.playHere"));
  assert.deepEqual(await stage.locator("iframe").boundingBox(), right);
  assert.equal(await stage.getByRole("button").count(), 0);
  assert.equal(await button(t("chat.visual.fullScreen")).count(), 0);
  await page.screenshot({ path: resolve(out, "playing.png") });
  await openWindow.click();
  await stage.getByText(t("app.gameStudio.inWindow"), { exact: true }).waitFor();
  assert.equal(await stage.locator("iframe").count(), 0);
  assert.equal(await openWindow.count(), 0);
  await page.screenshot({ path: resolve(out, "in-window.png") });
  await playHere.click();
  await score.getByText("0", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.gameWindowCalls.slice(-2)), ["open", "close"]);
  await openWindow.click();
  await playHere.waitFor();
  await page.evaluate(() => window.closeGameWindows());
  await button(t("app.gameStudio.play")).click();
  await stage.getByText(t("app.gameStudio.inWindow"), { exact: true }).waitFor();
  await playHere.click();
  await score.click();
  assert.equal(await score.innerText(), "1");
  assert.deepEqual(await stage.locator("iframe").boundingBox(), right);
  report.checks.push(
    "The game fills the whole preview. Its buttons are in the top row. It moves to its own window and back, and runs in one place only.",
  );
  const squeezed = await stage.locator(".game-player-stage").evaluate((el) => {
    const frame = el.querySelector("iframe");
    el.style.cssText = "position: absolute; width: 0; height: 0; min-height: 0";
    const size = [frame?.clientWidth ?? 0, frame?.clientHeight ?? 0];
    el.removeAttribute("style");
    return size;
  });
  assert.deepEqual(squeezed, [240, 100]);
  await page.setViewportSize({ width: 380, height: 420 });
  await studio.locator('.studio-resizer[aria-orientation="horizontal"]').waitFor();
  await page.setViewportSize({ width: 1440, height: 760 });
  await studio.locator('.studio-resizer[aria-orientation="vertical"]').waitFor();
  assert.deepEqual(await stage.locator("iframe").boundingBox(), right);
  assert.equal(await score.innerText(), "1");
  report.checks.push("The game keeps a safe size and its score while the window changes from wide to narrow and back.");
  assert.equal(await divider.getAttribute("aria-orientation"), "vertical");
  await dragDivider(120, 0);
  const resized = await discussion.boundingBox();
  assert.ok(resized && resized.width === left.width + 120);
  assert.equal((await stage.boundingBox())?.width, right.width - 120);
  assert.equal(await score.innerText(), "1");
  assert.equal(await editor.innerText(), firstDraft);
  await divider.press("ArrowLeft");
  assert.equal((await discussion.boundingBox())?.width, resized.width - 12);
  await divider.press("ArrowRight");
  assert.equal((await discussion.boundingBox())?.width, resized.width);
  await page.screenshot({ path: resolve(out, "resized.png") });
  report.checks.push("Dragging and arrow keys resize both panes without restarting play or changing the draft.");
  await hidePreview.click();
  await showPreview.waitFor();
  assert.equal(await stage.isVisible(), false);
  assert.equal(await showPreview.getAttribute("aria-expanded"), "false");
  assert.equal(await divider.count(), 0);
  assert.equal(await editor.innerText(), firstDraft);
  const expanded = await discussion.boundingBox();
  assert.ok(expanded && expanded.width > left.width);
  await showPreview.press("Enter");
  await hidePreview.waitFor();
  assert.equal(await hidePreview.getAttribute("aria-expanded"), "true");
  assert.equal((await discussion.boundingBox())?.width, resized.width);
  await button(t("app.gameStudio.play")).waitFor();
  assert.equal(await stage.locator("iframe").count(), 0);
  await hidePreview.press("Space");
  await showPreview.waitFor();
  report.checks.push("Chat is on the left. Hide game stops the game and keeps the draft.");
  await newProject.click();
  await editor.fill(nextIdea);
  assert.deepEqual(await appNames(), [rocket]);
  await app(rocket).click();
  assert.equal(await editor.innerText(), firstDraft);
  await newProject.click();
  assert.equal(await editor.innerText(), nextIdea);
  await openStarter(fox);
  assert.ok(await stage.isVisible());
  assert.equal((await discussion.boundingBox())?.width, left.width);
  const unread = await page.evaluateHandle(async (name) => {
    const api = window.openbot.agent;
    const project = (await api.listAgents()).find((item) => item.name === name);
    if (!project) throw new Error("Missing project");
    const agentId = project.id;
    const last = (await api.readConversation(agentId)).messages.at(-1);
    if (!last) throw new Error("Missing message");
    await api.markConversationUnread({ agentId, fromMessageId: last.id });
    return async () => (await api.readConversation(agentId)).readState?.unreadCount;
  }, rocket);
  const followUp = "Give the fox a kite";
  await editor.fill(followUp);
  await score.click();
  assert.equal(await score.innerText(), "1");
  await current.locator(".dictation-button").click();
  await current.locator(".studio-prompt[data-recording]").waitFor();
  assert.equal(await unread.evaluate((read) => read()), 1);
  await app(rocket).locator('[data-kind="unread"]').waitFor();
  await switchProject(rocket);
  await app(rocket).locator('[data-kind="unread"]').waitFor({ state: "detached" });
  await page.waitForFunction(async (read) => (await read()) === 0, unread);
  await unread.dispose();
  report.checks.push("A reply in an app that is not open shows a dot in the list until the user opens that app.");
  await studio.locator(".studio-prompt[data-recording]").waitFor({ state: "detached" });
  assert.deepEqual(await appNames(), [fox, rocket]);
  assert.ok(await showPreview.isVisible());
  assert.equal(await stage.isVisible(), false);
  await showPreview.click();
  await divider.waitFor();
  await button(t("app.gameStudio.play")).waitFor();
  assert.equal((await discussion.boundingBox())?.width, resized.width);
  await divider.press("Home");
  assert.equal((await discussion.boundingBox())?.width, Number(await divider.getAttribute("aria-valuemin")));
  await divider.press("End");
  assert.equal((await discussion.boundingBox())?.width, Number(await divider.getAttribute("aria-valuemax")));
  await divider.dblclick();
  assert.equal((await discussion.boundingBox())?.width, left.width);
  report.checks.push("Each project remembers its split and preview setting. Double-click restores the default size.");
  assert.equal(await editor.innerText(), firstDraft);
  assert.ok(!(await log.innerText()).includes(followUp));
  await app(fox).press("Enter");
  await app(fox).and(selectedApp).waitFor();
  assert.equal(await score.innerText(), "1");
  assert.equal(await editor.innerText(), followUp);
  report.checks.push("Each app keeps its own game and draft. A change to another app cancels dictation.");
  await gameFile.evaluate((change) => change("changed"));
  await send.click();
  await log.getByText(followUp, { exact: true }).waitFor();
  await log.locator(".studio-message").nth(1).waitFor();
  report.checks.push("Each project keeps its own history and draft.");
  await button(t("app.gameStudio.playNew")).waitFor();
  assert.equal(await score.innerText(), "1");
  assert.equal(await button(t("app.gameStudio.restart")).count(), 0);
  await settled();
  await page.screenshot({ path: resolve(out, "new-version.png") });
  await gameFile.evaluate((change) => change("offline"));
  await button(t("app.gameStudio.playNew")).click();
  await stage.getByText(t("app.gameStudio.webFailed"), { exact: true }).waitFor();
  await gameFile.evaluate((change) => change("good"));
  await button(t("common.retry")).click();
  await score.getByText("0", { exact: true }).waitFor();
  await gameFile.evaluate((change) => change("broken"));
  await button(t("app.gameStudio.restart")).click();
  await button(t("app.gameStudio.issue")).waitFor();
  await page.screenshot({ path: resolve(out, "failed.png") });
  await gameFile.evaluate((change) => change("good"));
  await button(t("app.gameStudio.issue")).click();
  await log.getByText(t("app.gameStudio.issuePrompt"), { exact: true }).waitFor();
  await log.locator(".studio-message").nth(3).waitFor();
  await score.waitFor();
  assert.equal(await button(t("app.gameStudio.issue")).count(), 0);
  report.checks.push(
    "A new version waits until the person selects it. Try again reloads a game, and Fix it asks for a repair.",
  );
  await rail(t("app.rail.agents")).click();
  await studio.waitFor({ state: "hidden" });
  await page.locator(".conversation-panel:not(.window-page)").waitFor();
  const ordinary = await page.locator("body").innerText();
  for (const text of [rocket, fox, firstDraft, followUp]) assert.ok(!ordinary.includes(text));
  assert.equal(await page.locator(".game-player").count(), 0);
  await rail(t("app.rail.gameStudio")).click();
  await log.getByText(followUp, { exact: true }).waitFor();
  await switchProject(rocket);
  assert.equal(await editor.innerText(), firstDraft);
  assert.ok(!(await log.innerText()).includes(followUp));
  report.checks.push("Agents excludes projects. App Studio returns to the selected project.");
  const delayed = await page.evaluateHandle(() => {
    const api = window.openbot.agent;
    const create = api.createAgent.bind(api);
    const gate = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    api.createAgent = async (...args) => {
      api.createAgent = create;
      await gate.promise;
      try {
        return await create(...args);
      } finally {
        finished.resolve();
      }
    };
    return async () => {
      gate.resolve();
      await finished.promise;
    };
  });
  await newProject.click();
  assert.equal(await editor.innerText(), nextIdea);
  await editor.fill("");
  await button(t("app.gameStudio.farm")).click();
  await rail(t("app.rail.agents")).click();
  await studio.waitFor({ state: "hidden" });
  await delayed.evaluate((release) => release());
  await delayed.dispose();
  assert.equal(await studio.count(), 0);
  assert.ok(!(await page.locator("body").innerText()).includes(t("app.gameStudio.farm")));
  await rail(t("app.rail.gameStudio")).click();
  await log.getByText(t("app.gameStudio.starterReady"), { exact: true }).waitFor();
  assert.equal(await pageName.innerText(), farm);
  report.checks.push("A late response selects the new project.");
  assert.deepEqual(await appNames(), [farm, fox, rocket]);
  await score.click();
  await switchProject(rocket);
  assert.equal(await editor.innerText(), firstDraft);
  await app(farm).click();
  assert.equal(await score.innerText(), "1");
  await settled();
  await page.screenshot({ path: resolve(out, "list.png") });
  report.checks.push("The list shows the newest app first. A game keeps its score while another app is open.");
  const beside = await discussion.boundingBox();
  await hideList.click();
  await list.waitFor({ state: "detached" });
  const alone = await discussion.boundingBox();
  assert.ok(beside && alone && alone.x < beside.x);
  assert.equal(await score.innerText(), "1");
  await newProject.click();
  await studio.locator(".studio-start").waitFor();
  await showList.click();
  await app(farm).click();
  assert.deepEqual(await discussion.boundingBox(), beside);
  assert.equal(await score.innerText(), "1");
  report.checks.push("The list hides and shows again. The game continues, and New app stays at the top.");
  const resizeErrors = await page.evaluateHandle(() => {
    const errors: string[] = [];
    window.addEventListener("error", (event) => {
      if (event.message.includes("ResizeObserver")) errors.push(event.message);
    });
    return errors;
  });
  await dragDivider(80, 0);
  const wide = await discussion.boundingBox();
  assert.ok(wide && wide.width === left.width + 80);
  await hidePreview.click();
  await page.setViewportSize({ width: 380, height: 620 });
  await showPreview.click();
  await button(t("app.gameStudio.playHere")).click();
  await score.click();
  await studio.locator('.studio-resizer[aria-orientation="horizontal"]').waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  assert.ok(await studio.evaluate((el) => el.clientWidth === el.scrollWidth));
  assert.equal(await list.count(), 0);
  await showList.click();
  await list.waitFor();
  assert.equal(await current.count(), 0);
  assert.equal(await pageName.innerText(), t("app.gameStudio.projects"));
  for (const direction of ["rtl", "ltr"]) {
    await page.evaluate((dir) => {
      document.documentElement.dir = dir;
    }, direction);
    for (const name of [farm, fox, rocket]) {
      const row = await app(name).boundingBox();
      assert.ok(row && row.width > 200 && row.x >= 0 && row.x + row.width <= 380);
    }
  }
  await settled();
  await page.screenshot({ path: resolve(out, "narrow-list.png") });
  await app(farm).click();
  await list.waitFor({ state: "detached" });
  assert.equal(await score.innerText(), "1");
  report.checks.push("A narrow window shows the list or the app. A selection opens the app, and the game continues.");
  const top = await stage.boundingBox();
  const bottom = await discussion.boundingBox();
  assert.ok(top && bottom && top.y + top.height <= bottom.y + 1);
  await dragDivider(0, -20);
  assert.equal((await discussion.boundingBox())?.height, bottom.height + 20);
  assert.equal((await stage.boundingBox())?.height, top.height - 20);
  await divider.press("ArrowDown");
  assert.equal((await discussion.boundingBox())?.height, bottom.height + 8);
  await hidePreview.click();
  await showPreview.waitFor();
  const taller = await discussion.boundingBox();
  assert.ok(taller && taller.height > bottom.height);
  await showPreview.click();
  await stage.waitFor();
  assert.equal((await discussion.boundingBox())?.height, bottom.height + 8);
  assert.equal(await openWindow.count(), 0);
  await button(t("app.gameStudio.playHere")).click();
  await score.waitFor();
  await page.screenshot({ path: resolve(out, "narrow-playing.png") });
  const restart = button(t("app.gameStudio.restart"));
  for (const control of [restart, openWindow, gameMenu, newProject, hidePreview, editor, send]) {
    const rect = await control.boundingBox();
    assert.ok(
      rect && rect.width > 0 && rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 380 && rect.y + rect.height <= 620,
    );
  }
  await page.screenshot({ path: resolve(out, "narrow.png") });
  await page.setViewportSize({ width: 380, height: 450 });
  await divider.press("Home");
  await log.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  assert.ok(await log.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop <= 1));
  await log.evaluate(
    (el) =>
      new Promise<void>((done) => {
        el.scrollTop = 0;
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      }),
  );
  await dragDivider(0, -20);
  assert.equal(await log.evaluate((el) => el.scrollTop), 0);
  await page.setViewportSize({ width: 1440, height: 760 });
  await studio.locator('.studio-resizer[aria-orientation="vertical"]').waitFor();
  assert.equal((await discussion.boundingBox())?.width, wide.width);
  assert.deepEqual(await resizeErrors.jsonValue(), []);
  await resizeErrors.dispose();
  await list.waitFor();
  await page.setViewportSize({ width: 1100, height: 760 });
  await settled();
  assert.equal(await divider.getAttribute("aria-orientation"), "vertical");
  report.checks.push("A small window still shows the list, the chat and the app side by side.");
  report.checks.push("A 380 px window supports vertical resizing and keeps its split separate from wide windows.");

  async function checkSavedProjects() {
    await openProject(rocket);
    await editor.fill(firstDraft);
    await checkHistory();
    await openProject(fox);
    await openProject(farm);
    await newProject.click();
    await editor.fill(nextIdea);
    await app(rocket).click();
    await editor.fill(firstDraft);
    const order = [fox, rocket, farm];
    assert.deepEqual(await appNames(), order);
    await hideList.click();
    await page.reload();
    await showList.waitFor({ timeout: 40_000 });
    assert.equal(await list.count(), 0);
    assert.equal(await pageName.innerText(), rocket);
    await showList.click();
    await app(rocket).and(selectedApp).waitFor();
    assert.deepEqual(await appNames(), order);
    assert.equal((await editor.innerText()).trim(), "");
    await page.screenshot({ path: resolve(out, "restored.png") });
    report.checks.push("A reload opens the same app again and keeps the list hidden. The input is empty.");

    const serverMenu = (name: string) => rail(t("server.menu.open", { name }));
    async function chooseServer(from: string, to: string) {
      await serverMenu(from).click();
      await page.getByRole("menuitem", { name: new RegExp(`^${to}`) }).click();
      await serverMenu(to).waitFor();
    }
    async function switchServer(from: string, to: string) {
      await chooseServer(from, to);
      await list.waitFor({ timeout: 40_000 });
    }
    await switchServer("Local", "OpenBot team");
    assert.equal(await gameMenu.count(), 0);
    await openProject(fox);
    await gameMenu.click();
    await menuItem(t("common.rename")).waitFor();
    await menuItem(t("app.gameStudio.history")).waitFor();
    await page.keyboard.press("Escape");
    await menuItem(t("common.rename")).waitFor({ state: "detached" });
    report.checks.push("A joined server with App Studio shows its games and their History.");
    const nameInput = page.getByRole("textbox", { name: t("app.gameStudio.gameName"), exact: true });
    const deletion = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    const joinedName = "Team Fox";
    await app(fox).click({ button: "right" });
    await page.getByRole("menuitem", { name: t("common.rename"), exact: true }).click();
    await nameInput.fill(joinedName);
    await nameInput.press("Enter");
    await app(joinedName).and(selectedApp).waitFor();
    await app(joinedName).click({ button: "right" });
    await page.getByRole("menuitem", { name: t("common.delete"), exact: true }).click();
    await deletion.getByRole("button", { name: t("common.delete"), exact: true }).click();
    await deletion.waitFor({ state: "detached" });
    await studio.locator(".studio-start").waitFor();
    assert.equal(await app(joinedName).count(), 0);
    report.checks.push("Rename and delete work on a joined server.");
    await chooseServer("OpenBot team", "Research server");
    await page.locator(".studio-page").waitFor({ state: "detached" });
    assert.equal(await rail(t("app.rail.gameStudio")).count(), 0);
    report.checks.push("A joined server that does not offer App Studio shows no App Studio button and no page.");
    await chooseServer("Research server", "Local");
    await rail(t("app.rail.gameStudio")).click();
    await app(rocket).and(selectedApp).waitFor();
    assert.deepEqual(await appNames(), [rocket, farm]);
    report.checks.push("Servers with the same project IDs keep separate lists and selections.");

    await newProject.click();
    assert.equal((await editor.innerText()).trim(), "");
    await openStarter(t("app.gameStudio.race"));
    assert.equal((await appNames())[0], t("app.gameStudio.race"));
    await page.reload();
    await studio.locator(".studio-start").waitFor({ timeout: 40_000 });
    await app(rocket).waitFor();
    assert.deepEqual(await appNames(), order);
    assert.equal(await gameMenu.count(), 0);
    await settled();
    await page.screenshot({ path: resolve(out, "my-apps.png") });
    report.checks.push("If the selected app is missing after a reload, the start page opens beside the list.");

    await openProject(farm);
    await stage.getByText(t("app.gameStudio.idle"), { exact: true }).waitFor();
    assert.equal(await button(t("app.gameStudio.play")).count(), 0);
    report.checks.push("A game with no page yet has a clear message and no Play button.");

    await openProject(rocket);
    const messageCount = await log.locator(".studio-message").count();
    await button(t("app.gameStudio.ideaLevel")).click();
    await log.getByText(t("app.gameStudio.ideaLevel"), { exact: true }).waitFor();
    await log
      .locator(".studio-message")
      .nth(messageCount + 1)
      .waitFor();
    await button(t("app.gameStudio.ideaSound")).waitFor();
    assert.equal(await button(t("app.gameStudio.ideaLevel")).count(), 0);
    assert.equal((await editor.innerText()).trim(), "");
    report.checks.push("One click sends an idea. An idea that was sent does not show again.");

    const change = await checkSuggestion();
    assert.equal(await button(change).count(), 0);
    const changeCount = await log.locator(".studio-message").count();
    await editor.press("Enter");
    await log.getByText(change, { exact: true }).waitFor();
    await log
      .locator(".studio-message")
      .nth(changeCount + 1)
      .waitFor();
    await suggestion.waitFor();
    assert.notEqual(await suggestion.innerText(), change);
    report.checks.push("In a project, Tab and Enter send the idea in the input box. The next idea is different.");

    const tailored = "Add a comet storm";
    await app(fox).click();
    await page.evaluate((text) => window.suggestAfterLastTurn(text), tailored);
    await app(rocket).click();
    await suggestion.getByText(tailored, { exact: true }).waitFor();
    report.checks.push("An idea for one game that arrives while another app is open still shows later.");

    const comet = "Comet Run";
    await app(rocket).click({ button: "right" });
    await page.getByRole("menuitem", { name: t("common.rename"), exact: true }).click();
    await nameInput.fill(comet);
    await settled();
    await page.screenshot({ path: resolve(out, "rename.png") });
    await nameInput.press("Enter");
    await app(comet).and(selectedApp).waitFor();
    await nameInput.waitFor({ state: "detached" });
    await gameMenu.click();
    await menuItem(t("common.delete")).waitFor();
    await settled();
    await page.screenshot({ path: resolve(out, "game-menu.png") });
    await menuItem(t("common.delete")).click();
    await deletion.getByText(t("app.gameStudio.deleteWarning")).waitFor();
    await settled();
    await page.screenshot({ path: resolve(out, "delete.png") });
    await deletion.getByRole("button", { name: t("common.cancel"), exact: true }).click();
    await deletion.waitFor({ state: "detached" });
    assert.ok((await appNames()).includes(comet));
    await app(comet).hover();
    await button(t("files.action.moreActions", { name: comet })).click();
    await menuItem(t("common.delete")).waitFor();
    await settled();
    await page.screenshot({ path: resolve(out, "row-menu.png") });
    await menuItem(t("common.delete")).click();
    await deletion.getByRole("button", { name: t("common.delete"), exact: true }).click();
    await deletion.waitFor({ state: "detached" });
    await studio.locator(".studio-start").waitFor();
    assert.deepEqual(await appNames(), [fox, farm]);
    report.checks.push("Rename and delete work from the list and the app menu. Cancel keeps the project.");
  }
}

await mkdir(out, { recursive: true });
const browser = await chromium.launch({
  ...(browserExecutable ? { executablePath: resolve(browserExecutable) } : { channel: "chrome" }),
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
});
async function check(story: (typeof stories)[number] | "problems" | "builds" | "files" | "share") {
  const page = await browser.newPage({ viewport: { width: 1440, height: 760 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(10_000);
  page.setDefaultNavigationTimeout(40_000);
  await page.addInitScript(captureAgentEvents);
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  try {
    if (story === "problems") await checkProblems(page);
    else if (story === "builds") await checkBuiltPages(page);
    else if (story === "files") await checkFiles(page);
    else if (story === "share") await checkShare(page);
    else await checkStudio(page, story);
    assert.deepEqual(errors, []);
  } catch (error) {
    await page.screenshot({ path: resolve(out, `failure-${story}.png`) }).catch(() => undefined);
    await writeFile(
      resolve(out, `failure-layout-${story}.json`),
      JSON.stringify(
        await page.evaluate(() =>
          [
            ...document.querySelectorAll(
              ".studio-side,.studio-row-open[aria-current],.studio-panel:not([hidden]),[role=dialog]",
            ),
          ].map((el) => ({ class: el.className, rect: el.getBoundingClientRect().toJSON(), scroll: el.scrollLeft })),
        ),
        null,
        2,
      ),
    );
    if (errors.length) throw new AggregateError([error, ...errors], "App Studio failed.");
    throw error;
  }
}
async function warmStorybook() {
  const page = await browser.newPage();
  page.setDefaultTimeout(90_000);
  await page.goto(`${storybook}/iframe.html?id=features-app-studio--saved-projects&viewMode=story`, {
    waitUntil: "commit",
  });
  await page.locator(".studio-page").waitFor();
  await page.close();
}
try {
  await warmStorybook();
  const parts = [...stories, "problems" as const, "builds" as const, "files" as const, "share" as const].filter(
    (part) => !only || part === only,
  );
  assert.ok(parts.length, `Unknown part: ${only}`);
  const results = await Promise.allSettled(parts.map(check));
  const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
  if (failures.length) throw new AggregateError(failures, "App Studio failed.");
  report.passed = true;
} finally {
  await browser.close();
  await writeFile(resolve(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
}
process.stdout.write(`App Studio project checks passed. Report in ${out}\n`);
