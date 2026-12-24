import { randomUUID } from "node:crypto";
import { CHAT_VISUAL_NO_DNS_PREFETCH, chatVisualDocument, withoutResourceHints } from "@openbot/contracts/chat-visual";
import { THREE_GAME_FILE } from "@openbot/contracts/game-studio";
import { redactText } from "@openbot/logging";
import { Effect, Option, Schema, Semaphore } from "effect";
import { BrowserWindow, type Session, session, type WebContents } from "electron";
import {
  type GameInput,
  type GameObservation,
  GamePlaytestFailed,
  type WebPlaytest,
  type WebPlaytestResult,
} from "../backend/agent/game-playtest";
import { namedKey, printableKeyCode, SHIFT_MODIFIER } from "../backend/browser-cdp-input";
import type { GameEngine } from "./game-engine";
import { GAME_ENGINE_ORIGIN, GAME_ENGINE_SCHEME, gameEngineResponse } from "./game-engine-protocol";
import { gamePageSource } from "./game-page";
import { usesX11Windows } from "./linux-wayland-output";
import { webGraphicsReturnSoon } from "./mac-gpu-recovery";
import { isThreeGamePage } from "./three-game-builder";

const POLICY = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "script-src 'unsafe-inline' data: blob:",
  "style-src 'unsafe-inline'",
  "font-src data: blob:",
  "img-src data: blob:",
  "media-src data: blob:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

const ENGINE_POLICY = POLICY.replace("data: blob:", `data: blob: 'wasm-unsafe-eval' ${GAME_ENGINE_SCHEME}:`).concat(
  `; connect-src data: blob: ${GAME_ENGINE_SCHEME}:`,
);
const NO_NETWORK = {
  mode: "fixed_servers",
  proxyRules: "http://127.0.0.1:9",
  proxyBypassRules: "<-loopback>",
} as const;
const ENGINE_BANNER = /^(?:Godot Engine v|OpenGL API |WebGL |Build configuration: |IndexedDB not available)/u;
const BROWSER_NOTICE =
  /^(?:%cElectron Security Warning|The ScriptProcessorNode is deprecated|Failed to assign PWA callback)/u;
const ENGINE_STATE = `new Promise(resolve => {
  const page = document.documentElement;
  const check = () => page.dataset.game && resolve(page.dataset.game);
  new MutationObserver(check).observe(page, { attributes: true });
  check();
})`;

const DOCUMENT_OPTIONS = { standalone: true, head: CHAT_VISUAL_NO_DNS_PREFETCH };
const PREAMBLE_LINES = chatVisualDocument("", DOCUMENT_OPTIONS).split("\n").length - 1;

const OBSERVE = `new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve({
  text: (document.body?.innerText ?? "").slice(0, 2000),
  canvases: Array.from(document.querySelectorAll("canvas")).slice(0, 4).map(el => (el.getAttribute("aria-label") ?? "").slice(0, 600))
}))))`;
const decodeObservation = Schema.decodeUnknownOption(
  Schema.Struct({
    text: Schema.String,
    canvases: Schema.Array(Schema.String),
  }),
);

const GRAPHICS_RETURN_SOON =
  "The 3D graphics of this computer stopped a moment ago. The game did not cause this. They return by themselves about 2 minutes after the last stop. Wait 2 minutes, then run this test again. Do not change the game for this, and do not ask the person to restart OpenBot.";

const GAME_PART = /^[\w./ -]{1,200}\.js$/u;

const failure = (reason: string) => new GamePlaytestFailed({ reason });

function keyInput(name: string, shift: boolean) {
  if (name === "Space") return { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " };
  if (name.length !== 1) return { key: name, code: name === "Shift" ? "ShiftLeft" : name, ...namedKey(name) };
  const code = /^\d$/u.test(name) ? `Digit${name}` : `Key${name.toUpperCase()}`;
  const key = shift ? name.toUpperCase() : name.toLowerCase();
  return { key, code, windowsVirtualKeyCode: printableKeyCode(key, code), text: key };
}

type GameCommand =
  | [
      method: "Input.dispatchKeyEvent",
      params: Omit<ReturnType<typeof keyInput>, "text"> & {
        type: "rawKeyDown" | "char" | "keyUp";
        modifiers: number;
        text?: string;
      },
    ]
  | [
      method: "Input.dispatchMouseEvent",
      params: {
        type: "mouseMoved" | "mousePressed" | "mouseReleased";
        x: number;
        y: number;
        button?: "left";
        buttons?: number;
        clickCount?: number;
      },
    ]
  | [method: "Emulation.setFocusEmulationEnabled", params: { enabled: true }];

const command = (contents: WebContents, ...[method, params]: GameCommand) =>
  Effect.tryPromise({
    try: () => contents.debugger.sendCommand(method, params),
    catch: () => failure("The game stopped responding to test input."),
  });

const perform = Effect.fn("GameStudio.perform")(function* (contents: WebContents, step: GameInput) {
  if (step.action === "wait") return yield* Effect.sleep(step.ms);
  if (step.action === "press") {
    const keys = [...new Set([...(step.withKey ? [step.withKey] : []), step.key])];
    const shifted = keys.includes("Shift");
    if (shifted) keys.sort((a, b) => Number(b === "Shift") - Number(a === "Shift"));
    const modifiers = shifted ? SHIFT_MODIFIER : 0;
    for (const name of keys) {
      const { text, ...fields } = keyInput(name, shifted);
      yield* command(contents, "Input.dispatchKeyEvent", { type: "rawKeyDown", ...fields, modifiers });
      if (text) yield* command(contents, "Input.dispatchKeyEvent", { type: "char", ...fields, modifiers, text });
    }
    yield* Effect.sleep(step.ms ?? 80);
    for (const name of keys.reverse()) {
      const { text: _text, ...fields } = keyInput(name, shifted);
      yield* command(contents, "Input.dispatchKeyEvent", {
        type: "keyUp",
        ...fields,
        modifiers: name === "Shift" ? 0 : modifiers,
      });
    }
    return;
  }
  const point = { x: step.x, y: step.y };
  yield* command(contents, "Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  if (step.action === "move") return;
  const left = { button: "left", clickCount: 1 } as const;
  yield* command(contents, "Input.dispatchMouseEvent", { type: "mousePressed", ...point, ...left, buttons: 1 });
  if (step.action === "drag") {
    const moves = Math.min(60, Math.ceil(step.ms / 25));
    for (let i = 1; i <= moves; i++) {
      yield* Effect.sleep(step.ms / moves);
      point.x = Math.round(step.x + ((step.toX - step.x) * i) / moves);
      point.y = Math.round(step.y + ((step.toY - step.y) * i) / moves);
      yield* command(contents, "Input.dispatchMouseEvent", {
        type: "mouseMoved",
        ...point,
        button: "left",
        buttons: 1,
      });
    }
  } else yield* Effect.sleep(step.ms ?? 80);
  yield* command(contents, "Input.dispatchMouseEvent", { type: "mouseReleased", ...point, ...left, buttons: 0 });
});

const startEngine = Effect.fn("GameStudio.startEngine")(function* (contents: WebContents, issues: string[]) {
  const state = yield* Effect.tryPromise({
    try: () => contents.executeJavaScriptInIsolatedWorld(1018, [{ code: ENGINE_STATE }]),
    catch: () => failure("The game engine did not start."),
  });
  if (state !== "running") {
    const reasons = webGraphicsReturnSoon() ? [GRAPHICS_RETURN_SOON, ...issues] : issues;
    return yield* failure(`The game engine did not start the game. ${reasons.join("\n")}`.trim().slice(0, 2000));
  }
  yield* Effect.sleep(500);
});

const observe = (contents: WebContents, output: string[]) =>
  Effect.tryPromise({
    try: async (): Promise<GameObservation> => {
      const decoded = decodeObservation(await contents.executeJavaScriptInIsolatedWorld(1018, [{ code: OBSERVE }]));
      if (Option.isNone(decoded)) throw new Error();
      return { text: decoded.value.text, canvases: [...decoded.value.canvases], output: output.splice(0) };
    },
    catch: () => failure("The game did not draw a frame."),
  });

const screenshot = (contents: WebContents, { width, height }: WebPlaytest) =>
  Effect.tryPromise({
    try: async () => {
      const image = await contents.capturePage();
      if (image.isEmpty()) throw new Error();
      return `data:image/jpeg;base64,${image.resize({ width, height, quality: "good" }).toJPEG(86).toString("base64")}`;
    },
    catch: () => failure("The game screen could not be captured."),
  });

function errorSource(at: { sourceId: string; lineNumber: number }, url: string, pageFile: string | undefined) {
  if (!pageFile) return "";
  if (GAME_PART.test(at.sourceId)) return ` in ${at.sourceId}:${at.lineNumber}`;
  const line = at.lineNumber - PREAMBLE_LINES;
  return at.sourceId === url && line > 0 ? ` in ${pageFile}:${line}` : "";
}

const testWindow = Effect.fn("GameStudio.testWindow")(function* (
  window: BrowserWindow,
  url: string,
  { pageFile, engine }: { pageFile: string | undefined; engine: boolean },
  test: WebPlaytest,
): Effect.fn.Return<WebPlaytestResult, GamePlaytestFailed> {
  const contents = window.webContents;
  const issues: string[] = [];
  const output: string[] = [];
  let stepNumber = 0;
  contents.setAudioMuted(true);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-redirect", (event) => event.preventDefault());
  contents.on("console-message", (event) => {
    if (event.level === "info" && output.length < 20 && event.message.trim() && !ENGINE_BANNER.test(event.message))
      output.push(redactText(event.message).slice(0, 300));
    if (
      issues.length >= 12 ||
      (event.level !== "warning" && event.level !== "error") ||
      BROWSER_NOTICE.test(event.message)
    )
      return;
    const message = redactText(event.message).slice(0, 600);
    const source = errorSource(event, url, pageFile);
    const action = stepNumber ? `step ${stepNumber}` : "startup";
    const entry = `${event.level} at ${action}${source}: ${message}`;
    if (!issues.includes(entry)) issues.push(entry);
  });
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  yield* Effect.tryPromise({
    try: async () => {
      await contents.session.setProxy(NO_NETWORK);
      await contents.loadURL(url);
      contents.debugger.attach("1.3");
    },
    catch: () => failure("The game could not start in the private test window."),
  });
  yield* command(contents, "Emulation.setFocusEmulationEnabled", { enabled: true });
  if (engine) yield* startEngine(contents, issues);
  const observations = [yield* observe(contents, output)];
  const frames = [yield* screenshot(contents, test)];
  for (const step of test.steps) {
    stepNumber++;
    yield* perform(contents, step);
    observations.push(yield* observe(contents, output));
  }
  if (test.steps.length) frames.push(yield* screenshot(contents, test));
  const graphicsStopped = webGraphicsReturnSoon() && issues.some((issue) => issue.includes("WebGL"));
  return { frames, observations, issues: graphicsStopped ? [GRAPHICS_RETURN_SOON, ...issues] : [...issues] };
});

export class GameWebTest {
  readonly #lock = Semaphore.makeUnsafe(1);
  #session: Session | undefined;
  #page: { url: string; html: string; engine: boolean } | undefined;

  constructor(private readonly engine?: GameEngine) {}

  #privateSession() {
    if (this.#session) return this.#session;
    const isolated = session.fromPartition("openbot-game-test", { cache: false });
    isolated.protocol.handle("openbot-visual", (request) => {
      if (!this.#page || request.url !== this.#page.url) return new Response(null, { status: 404 });
      return new Response(this.#page.html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": this.#page.engine ? ENGINE_POLICY : POLICY,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    });
    const { engine } = this;
    if (engine)
      isolated.protocol.handle(GAME_ENGINE_SCHEME, (request) => gameEngineResponse(engine, "webTest", request.url));
    isolated.webRequest.onBeforeRequest((request, done) => {
      const local = request.url === this.#page?.url && request.resourceType === "mainFrame";
      const engineFile = this.#page?.engine && request.url.startsWith(`${GAME_ENGINE_ORIGIN}/`);
      done({
        cancel: !local && !engineFile && !request.url.startsWith("data:") && !request.url.startsWith("blob:"),
      });
    });
    isolated.setPermissionRequestHandler((_contents, _permission, done) => done(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.on("will-download", (event) => event.preventDefault());
    this.#session = isolated;
    return isolated;
  }

  readonly run = Effect.fn("GameStudio.webTest")(function* (this: GameWebTest, test: WebPlaytest) {
    const engine = !!this.engine && !!gamePageSource(test.html);
    if (engine && this.engine)
      yield* this.engine.prepare().pipe(Effect.mapError(() => failure("OpenBot could not get the game engine.")));
    const three = isThreeGamePage(test.html);
    const seconds = engine || three ? 45 : 20;
    return yield* this.#lock.withPermit(
      Effect.acquireUseRelease(
        Effect.try({
          try: () => {
            const url = `openbot-visual://game-test/${randomUUID()}`;
            const source = withoutResourceHints(test.html);
            const html = chatVisualDocument(source, DOCUMENT_OPTIONS);
            const window = new BrowserWindow({
              show: false,
              focusable: false,
              skipTaskbar: true,
              width: test.width,
              height: test.height,
              useContentSize: true,
              enableLargerThanScreen: true,
              webPreferences: {
                session: this.#privateSession(),
                sandbox: true,
                contextIsolation: true,
                nodeIntegration: false,
                disableDialogs: true,
                backgroundThrottling: false,
                offscreen: process.platform === "linux" && !usesX11Windows(),
              },
            });
            this.#page = { html, url, engine };
            const pageFile = three ? THREE_GAME_FILE : "index.html";
            return { window, url, pageFile: source === test.html && !engine ? pageFile : undefined };
          },
          catch: () => failure("OpenBot could not create a private test window."),
        }),
        ({ window, url, pageFile }) =>
          testWindow(window, url, { pageFile, engine }, test).pipe(
            Effect.timeoutOrElse({
              duration: `${seconds} seconds`,
              orElse: () =>
                Effect.fail(
                  failure(
                    `The game did not finish testing in ${seconds} seconds. Check for an input loop or slow frame.`,
                  ),
                ),
            }),
          ),
        ({ window }) =>
          Effect.sync(() => {
            this.#page = undefined;
            if (!window.isDestroyed()) window.destroy();
          }),
      ),
    );
  }).bind(this);
}
