import {
  chosenSpeechVoice,
  cloudSpeechModel,
  type GlobalShortcutStatus,
  IPC_ENDPOINTS,
  isSpeechLanguage,
  type SelectionPopupAction,
  type SelectionSpeechConfiguration,
  type SelectionSpeechControls,
  type SelectionSpeechKeys,
  type SelectionSpeechLevel,
  type SelectionSpeechPart,
  type SelectionSpeechResult,
  SPEECH_MODEL_ID,
  type SpeechAudio,
  type SpeechKeyProvider,
  type SpeechLanguage,
  VOICE_KEY_PROVIDER_NAMES,
} from "@openbot/contracts/ipc";
import { speechLanguageOf } from "@openbot/contracts/speech-language";
import { sourceText } from "@openbot/i18n/source";
import { redactSecretsKeepingUnscanned } from "@openbot/logging";
import { Effect, Result } from "effect";
import { DesktopShortcut, type DesktopShortcutOptions } from "./desktop-shortcut";
import { type RendererIpcWindow, sendToRenderer } from "./renderer-ipc";
import type { SelectionAnchor, SelectionFailure } from "./selected-text";
import { type SelectionPopupOptions, SelectionSpeechPopup } from "./selection-speech-popup";
import { isTrustedRendererUrl } from "./trusted-renderer";
import type { VoiceSpeechService } from "./voice-speech-service";

type SelectionSpeechNotice =
  | SelectionFailure["reason"]
  | "unsupported"
  | "downloading"
  | "model"
  | "runtime"
  | "failed"
  | { keyOf: SpeechKeyProvider }
  | { message: string };

interface ReaderWindow extends RendererIpcWindow {
  once(event: "closed", listener: () => void): unknown;
  webContents: RendererIpcWindow["webContents"] & {
    on(
      event: "did-start-navigation",
      listener: (details: { isMainFrame: boolean; isSameDocument: boolean }) => void,
    ): unknown;
    on(event: "render-process-gone", listener: () => void): unknown;
  };
}

interface ActiveSelection {
  id: number;
  window: ReaderWindow;
  abort: AbortController;
  started: boolean;
  localModelReady: boolean;
  language: SpeechLanguage | null;
  controls: SelectionSpeechControls;
  failure: SelectionSpeechNotice;
}

interface SelectionSpeechOptions extends DesktopShortcutOptions {
  available: boolean;
  getMainWindow: () => ReaderWindow | null;
  presentMainWindow: () => void;
  read: (expected?: SelectionAnchor) => Effect.Effect<string, SelectionFailure>;
  popup: SelectionPopupOptions | null;
  locale: () => string;
  speech: Pick<
    VoiceSpeechService,
    | "getSettings"
    | "noteSelectionReading"
    | "prepareLocalModel"
    | "savedKeys"
    | "setKeepLoaded"
    | "speakCloud"
    | "speakLocal"
  >;
  notify: (notice: SelectionSpeechNotice) => void;
}

function cloudFailure(cause: unknown, provider: SpeechKeyProvider): SelectionSpeechNotice {
  if (!(cause instanceof Error)) return "failed";
  const rejected = sourceText("error.voice.cloud.keyRejected", { provider: VOICE_KEY_PROVIDER_NAMES[provider] });
  return cause.message === rejected ? { keyOf: provider } : { message: cause.message };
}

export class SelectionSpeech {
  readonly #options: SelectionSpeechOptions;
  readonly #shortcut: DesktopShortcut;
  #shortcutKey: SelectionSpeechConfiguration["shortcut"] = null;
  #shortcutSuspended = false;
  readonly #popup: SelectionSpeechPopup | null;
  #enabled = false;
  readonly #suspended = new Set<"lock" | "sleep">();
  readonly #followed = new WeakSet<ReaderWindow>();
  #active: ActiveSelection | null = null;
  #controls: SelectionSpeechControls | null = null;
  #nextId = 0;
  #destroyed = false;

  constructor(options: SelectionSpeechOptions) {
    this.#options = options;
    this.#popup = options.popup ? new SelectionSpeechPopup(options.popup) : null;
    this.#shortcut = new DesktopShortcut(options, () => this.#toggle());
  }

  #currentControls(): SelectionSpeechControls {
    if (this.#controls) return this.#controls;
    const { speed, voice, elevenLabsVoice, xaiVoice } = this.#options.speech.getSettings();
    return { modelId: SPEECH_MODEL_ID, speed, voice, elevenLabsVoice, xaiVoice };
  }

  keys(): SelectionSpeechKeys {
    return this.#options.speech.savedKeys();
  }

  configure(config: SelectionSpeechConfiguration | null): GlobalShortcutStatus {
    if (this.#destroyed || !this.#options.available) return "unavailable";
    if (!config) {
      this.#enabled = false;
      this.#shortcutKey = null;
      this.#options.speech.setKeepLoaded(false);
      this.#popup?.disable();
      this.stop();
      return this.#shortcut.configure(null);
    }
    const window = this.#options.getMainWindow();
    if (!window || window.isDestroyed()) return "unavailable";
    this.#controls = config.controls;
    this.#options.speech.setKeepLoaded(config.keepLoaded && !cloudSpeechModel(this.#currentControls().modelId));
    if (this.#active) this.#changeControls(this.#active, this.#currentControls());
    if (!this.#followed.has(window)) {
      this.#followed.add(window);
      const reset = () => {
        const main = this.#options.getMainWindow();
        if (!main || main === window) this.configure(null);
      };
      window.webContents.on("did-start-navigation", (details) => {
        if (details.isMainFrame && !details.isSameDocument) reset();
      });
      window.webContents.on("render-process-gone", reset);
      window.once("closed", reset);
    }
    this.#enabled = true;
    if (!this.#suspended.size) this.#popup?.enable();
    const status = this.#shortcut.configure(this.#shortcutSuspended ? null : config.shortcut);
    if (status !== "taken") this.#shortcutKey = config.shortcut;
    return status;
  }

  setShortcutSuspended(suspended: boolean): void {
    if (this.#destroyed || this.#shortcutSuspended === suspended) return;
    this.#shortcutSuspended = suspended;
    this.#shortcut.configure(suspended ? null : this.#shortcutKey);
  }

  get popupRendererId(): number | undefined {
    return this.#popup?.rendererId;
  }

  popupReady(width: number): void {
    this.#popup?.ready(width);
  }

  popupAction(input: SelectionPopupAction): void {
    const anchor = this.#popup?.action(input);
    if (!anchor) return;
    if (input.action === "settings") {
      const window = this.#options.getMainWindow();
      if (
        window &&
        !window.isDestroyed() &&
        isTrustedRendererUrl(window.webContents.getURL()) &&
        sendToRenderer(window, IPC_ENDPOINTS.selectionSpeech.openSettings)
      )
        this.#options.presentMainWindow();
      return;
    }
    if (input.action === "stop") this.stop();
    else if (input.action === "read") {
      this.stop();
      this.#toggle(anchor);
    }
  }

  #changeControls(active: ActiveSelection, controls: SelectionSpeechControls): void {
    const newModel = active.controls.modelId !== controls.modelId;
    const newSound = newModel || chosenSpeechVoice(active.controls) !== chosenSpeechVoice(controls);
    if (!newSound && active.controls.speed === controls.speed) return;
    active.controls = controls;
    if (!active.started) return;
    if (newSound) {
      active.abort.abort();
      active.id = ++this.#nextId;
      active.abort = new AbortController();
    }
    if (!sendToRenderer(active.window, IPC_ENDPOINTS.selectionSpeech.controls, { id: active.id, ...controls }))
      this.stop();
  }

  publishLevel({ id, level }: SelectionSpeechLevel): boolean {
    return this.#active?.id === id && this.#active.started && this.#popup?.publishLevel(level) === true;
  }

  suspend(reason: "lock" | "sleep"): void {
    this.#suspended.add(reason);
    this.#popup?.disable();
    this.stop();
  }

  resume(reason: "lock" | "sleep"): void {
    this.#suspended.delete(reason);
    if (this.#enabled && !this.#suspended.size) this.#popup?.enable();
  }

  readonly #prepareModel = Effect.fn("SelectionSpeech.prepareModel")(function* (
    this: SelectionSpeech,
    request: ActiveSelection,
  ) {
    while (true) {
      const { modelId } = request.controls;
      const cloud = cloudSpeechModel(modelId);
      if (cloud) {
        if (!this.keys()[cloud.provider]) return yield* Effect.fail({ keyOf: cloud.provider });
        return;
      }
      if (request.language === null) return yield* Effect.fail("unsupported" as const);
      if (request.localModelReady) return;
      const status = yield* this.#options.speech
        .prepareLocalModel(() => this.#options.notify("downloading"))
        .pipe(Effect.catch(() => Effect.succeed("model" as const)));
      request.localModelReady = status === "ready";
      if (request.controls.modelId !== modelId) continue;
      if (status !== "ready") return yield* Effect.fail(status);
      return;
    }
  }).bind(this);

  readonly #prepare = Effect.fn("SelectionSpeech.prepare")(function* (
    this: SelectionSpeech,
    request: ActiveSelection,
    expected?: SelectionAnchor,
  ) {
    const text = yield* this.#options.read(expected).pipe(Effect.mapError((error) => error.reason));
    const locale = this.#options.locale();
    request.language = speechLanguageOf(text, isSpeechLanguage(locale) ? locale : "en");
    yield* this.#prepareModel(request);
    return text;
  }).bind(this);

  #toggle(expected?: SelectionAnchor): void {
    if (this.#active) {
      this.stop();
      return;
    }
    const window = this.#options.getMainWindow();
    if (
      !this.#enabled ||
      this.#suspended.size ||
      this.#destroyed ||
      !window ||
      window.isDestroyed() ||
      !isTrustedRendererUrl(window.webContents.getURL())
    )
      return;
    const request: ActiveSelection = {
      id: ++this.#nextId,
      window,
      abort: new AbortController(),
      started: false,
      localModelReady: false,
      language: null,
      controls: this.#currentControls(),
      failure: "failed",
    };
    this.#active = request;
    if (!cloudSpeechModel(request.controls.modelId)) this.#options.speech.noteSelectionReading();
    this.#popup?.reading();
    void Effect.runPromise(Effect.result(this.#prepare(request, expected)), { signal: request.abort.signal }).then(
      (result) => {
        if (this.#active !== request) return;
        if (Result.isFailure(result)) {
          this.finish({ id: request.id, outcome: "finished" });
          this.#options.notify(result.failure);
          return;
        }
        request.started = true;
        if (
          this.#options.getMainWindow() !== window ||
          window.isDestroyed() ||
          !isTrustedRendererUrl(window.webContents.getURL()) ||
          !sendToRenderer(window, IPC_ENDPOINTS.selectionSpeech.reading, {
            id: request.id,
            text: result.success,
            language: request.language,
            ...request.controls,
          })
        )
          this.finish({ id: request.id, outcome: "finished" });
      },
      () => this.finish({ id: request.id, outcome: "failed" }),
    );
  }

  async speak({ id, text }: SelectionSpeechPart): Promise<SpeechAudio | null> {
    const request = this.#active;
    if (!request?.started || request.id !== id) return null;
    const { signal } = request.abort;
    const audio = await Effect.runPromise(Effect.result(this.#synthesize(request, text)), { signal }).catch(() => null);
    if (signal.aborted) return null;
    if (audio && Result.isSuccess(audio)) return audio.success;
    if (audio) request.failure = audio.failure;
    throw new Error(sourceText("error.voice.speech.failed"));
  }

  readonly #synthesize = Effect.fn("SelectionSpeech.synthesize")(function* (
    this: SelectionSpeech,
    request: ActiveSelection,
    text: string,
  ) {
    yield* this.#prepareModel(request);
    const { language, controls } = request;
    const { speech } = this.#options;
    const model = cloudSpeechModel(controls.modelId);
    if (model) {
      const { elevenLabsVoice, xaiVoice } = controls;
      return yield* speech
        .speakCloud({ model, text: redactSecretsKeepingUnscanned(text), language, elevenLabsVoice, xaiVoice })
        .pipe(Effect.mapError((error) => cloudFailure(error.cause, model.provider)));
    }
    if (language === null) return yield* Effect.fail("unsupported" as const);
    return yield* speech
      .speakLocal({ text, language, voice: controls.voice, selectionSpeed: controls.speed })
      .pipe(Effect.mapError(() => "failed" as const));
  }).bind(this);

  finish({ id, outcome }: SelectionSpeechResult): void {
    if (this.#active?.id !== id) return;
    const { abort, failure } = this.#active;
    abort.abort();
    this.#active = null;
    this.#popup?.finished();
    if (outcome !== "finished") this.#options.notify(failure);
  }

  stop(): void {
    const active = this.#active;
    if (!active) return;
    this.finish({ id: active.id, outcome: "finished" });
    sendToRenderer(active.window, IPC_ENDPOINTS.selectionSpeech.reading, null);
  }

  destroy(): void {
    this.#destroyed = true;
    this.#enabled = false;
    this.#options.speech.setKeepLoaded(false);
    this.#popup?.disable();
    this.stop();
    this.#shortcut.destroy();
  }
}
