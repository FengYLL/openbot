import type { AppTextKey } from "@openbot/i18n";
import { AudioLines, Button, Hand, LabelTooltip, LabelTooltipTrigger, Mic, MicOff, SlidingTabs, X } from "@openbot/ui";
import type { AgentProfile } from "@openbot/ui/data";
import { AgentAvatar } from "@openbot/ui/features/agents/AgentAvatar";
import { StopIcon } from "@openbot/ui/features/conversation/ConversationIcons";
import { VoiceWaveform } from "@openbot/ui/features/conversation/VoiceRecordingMorph";
import {
  createMotion,
  GooFilter,
  LIQUID_CLOSE,
  LIQUID_OPEN,
  LIQUID_PAD,
  SLIDE_END,
  SNAPPY,
  SOFT,
  stagedCurve,
} from "@openbot/ui/liquid";
import { useText } from "@openbot/ui/text";
import { clamp, mix } from "@openbot/ui/utils";
import type { JSX } from "@solidjs/web";
import { createEffect, createUniqueId, For, onSettled, Show, untrack } from "solid-js";
import { TalkKeyCaps } from "./TalkKeyCaps";
import {
  completesTalkKey,
  isTalkKeyPart,
  type TalkKeyBinding,
  talkKeyAria,
  talkKeyPresses,
  talkKeyTypes,
} from "./talk-key";

export type VoicePhase = "starting" | "listening" | "thinking" | "speaking" | "offline" | "ended";

const TALK_OPTIONS = [
  { value: "open", label: "conversation.voice.talkMode.open", Icon: AudioLines },
  { value: "push", label: "conversation.voice.talkMode.push", Icon: Hand },
] as const;

export type VoiceTalkMode = (typeof TALK_OPTIONS)[number]["value"];

interface TalkModeControl {
  talkMode: VoiceTalkMode;
  onTalkModeChange(mode: VoiceTalkMode): void;
}

interface TalkInput {
  talkKey: TalkKeyBinding;
  talking: boolean;
  onTalkStart(): void;
  onTalkEnd(): void;
}

function TalkModePicker(props: TalkModeControl) {
  const { t } = useText();
  function select(value: string) {
    const option = TALK_OPTIONS.find((entry) => entry.value === value);
    if (option) props.onTalkModeChange(option.value);
  }
  return (
    <SlidingTabs.Root onChange={select} value={props.talkMode}>
      <SlidingTabs.List aria-label={t("conversation.voice.talkMode")} class="voice-pill-modes">
        <For each={TALK_OPTIONS}>
          {(entry) => (
            <LabelTooltip content={t(entry.label)} class="voice-pill-tooltip">
              <LabelTooltipTrigger as="div" class="voice-pill-mode-hint">
                <SlidingTabs.Trigger aria-label={t(entry.label)} class="voice-pill-mode" value={entry.value}>
                  <entry.Icon aria-hidden="true" />
                </SlidingTabs.Trigger>
              </LabelTooltipTrigger>
            </LabelTooltip>
          )}
        </For>
      </SlidingTabs.List>
    </SlidingTabs.Root>
  );
}

function typingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.matches("input, textarea, select");
}

const PHASE_LABELS: Record<VoicePhase, AppTextKey> = {
  starting: "conversation.voice.phase.starting",
  listening: "conversation.voice.phase.listening",
  thinking: "conversation.voice.phase.thinking",
  speaking: "conversation.voice.phase.speaking",
  offline: "conversation.voice.phase.offline",
  ended: "conversation.voice.phase.ended",
};

const PILL_LEVELS = 12;
const FRAME_GAP = 2;
const ROOT = 8;

export interface VoicePillProps extends TalkModeControl, TalkInput {
  agent: AgentProfile;
  phase: VoicePhase;
  muted: boolean;
  levels: readonly number[];
  error: string | null;
  onOpenVoiceSettings?: (() => void) | undefined;
  downloadProgress?: number | null | undefined;
  onToggleMute: () => void;
  onTalkCancel: () => void;
  onTalkLost?: (() => void) | undefined;
  onInterrupt: () => void;
  onEnd: () => void;
  speed?: number | undefined;
  onCycleSpeed?: (() => void) | undefined;
  open?: boolean | undefined;
  onClosed?: (() => void) | undefined;
}

export function VoicePill(props: VoicePillProps) {
  const { t, format } = useText();
  const speed = () => format.number(props.speed ?? 1);
  const openMic = () => props.talkMode === "open";
  const visible = () => props.open !== false;
  const downloadProgress = () => (props.phase === "starting" ? (props.downloadProgress ?? null) : null);
  const downloading = () => downloadProgress() !== null;
  const unavailable = () => props.phase === "offline" || props.phase === "starting";
  const mutedInOpenMode = () => openMic() && props.muted;
  const resting = () => unavailable() || mutedInOpenMode() || props.phase === "ended";
  const mood = (): "waiting" | "working" => (resting() ? "waiting" : "working");
  function status() {
    if (props.phase === "listening") {
      if (mutedInOpenMode()) return t("conversation.voice.phase.muted");
      if (!openMic() && !props.talking) return t("conversation.voice.talkMode.push");
    }
    return t(PHASE_LABELS[props.phase]);
  }
  function waveform(mode: VoiceTalkMode) {
    if (props.talkMode !== mode) return null;
    const micOpen = props.phase === "listening" || (mode === "open" && props.phase === "thinking");
    const hearing = !props.muted && micOpen;
    if (!hearing && props.phase !== "speaking") return null;
    return props.levels.slice(-PILL_LEVELS);
  }
  const openLevels = () => waveform("open") ?? [];
  const filterId = `voice-pill-goo-${createUniqueId()}`;
  const downloadLabelId = `voice-pill-download-${createUniqueId()}`;
  let dock!: HTMLDivElement;
  let body!: HTMLDivElement;
  let neck!: HTMLDivElement;
  let shape!: HTMLDivElement;
  let face!: HTMLElement;
  let talkPad: HTMLButtonElement | null = null;
  function bindPad(button: HTMLButtonElement) {
    talkPad = button;
  }
  let slot!: HTMLDivElement;
  let wave!: HTMLDivElement;
  let padFace!: HTMLSpanElement;
  let waveWidth = 0;
  let padWidth = 0;
  let shownTalk = Number.NaN;
  let ready = false;
  let depth = 0;
  let gap = 0;

  const motion = createMotion(() => render());
  const open = motion.spring(0, LIQUID_OPEN);
  const closing = motion.spring(0, SOFT);
  const length = motion.spring(0, SNAPPY);
  const talk = motion.spring(untrack(openMic) ? 0 : 1, SNAPPY);

  function measure() {
    depth = face.offsetHeight;
    gap = face.offsetTop;
    return face.offsetWidth;
  }

  function applyTalk() {
    shownTalk = talk.value;
    slot.style.width = `${Math.max(0, mix(waveWidth, padWidth, talk.value))}px`;
    face.style.setProperty("--voice-pill-push", `${talk.value}`);
  }

  function measureTalk() {
    waveWidth = wave.offsetWidth;
    padWidth = padFace.offsetWidth;
    applyTalk();
  }

  function place(element: HTMLElement, left: number, top: number, width: number, height: number, radius: string) {
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
    element.style.width = `${width}px`;
    element.style.height = `${height}px`;
    element.style.borderRadius = radius;
  }

  function render() {
    if (talk.value !== shownTalk) {
      applyTalk();
      length.jump(measure());
    }
    const progress = Math.max(0, open.value);
    const mode = clamp(closing.value, 0, 1);
    const center = dock.clientWidth / 2;
    const top = stagedCurve(progress, -depth, 0, gap);
    const middle = mix(Math.min(length.value, depth * 1.6), depth, mode);
    const width = Math.max(0, stagedCurve(progress, depth * 0.5, middle, length.value));
    const round = `${Math.min(width, depth) / 2}px`;
    const left = center - width / 2;
    place(body, left, LIQUID_PAD + top, width, depth, round);
    place(shape, left, top, width, depth, round);
    const away = clamp((progress - SLIDE_END) / (1 - SLIDE_END), 0, 1);
    const neckWidth = Math.min(width, depth) * 0.6 * (1 - away);
    const reach = Math.max(0, (top + depth / 2) * (1 - away));
    place(
      neck,
      center - neckWidth / 2,
      LIQUID_PAD - ROOT,
      neckWidth,
      ROOT + reach,
      `0 0 ${neckWidth / 2}px ${neckWidth / 2}px`,
    );
    body.style.opacity = progress > 0.001 ? `${1 - clamp((away - 0.9) / 0.1, 0, 1)}` : "0";
    neck.style.opacity = progress > 0.001 ? "1" : "0";
    shape.style.opacity = `${clamp((away - 0.6) / 0.25, 0, 1)}`;
    dock.style.setProperty("--voice-pill-open", `${clamp(progress, 0, 1)}`);
    dock.style.setProperty("--voice-pill-drop", `${top - gap}px`);
    const reveal = clamp((progress - 0.86) / 0.14, 0, 1);
    face.style.opacity = `${reveal}`;
    face.style.transform = `translateY(${top - gap}px) scale(${0.96 + 0.04 * reveal})`;
  }

  createEffect(visible, (shown) => {
    if (shown) {
      if (open.value < 0.02) closing.jump(0);
      else closing.to(0);
      open.to(1, undefined, LIQUID_OPEN);
    } else {
      if (open.value > 0.98) closing.jump(1);
      else closing.to(1);
      open.to(0, () => untrack(() => props.onClosed)?.(), LIQUID_CLOSE);
    }
    if (ready) motion.kick();
  });

  createEffect(
    () => !openMic() || downloading(),
    (wide) => {
      talk.to(wide ? 1 : 0);
      if (ready) motion.kick();
    },
  );

  onSettled(() => {
    measureTalk();
    length.jump(measure());
    ready = true;
    motion.kick();
    const observer = new ResizeObserver(() => {
      measureTalk();
      length.to(measure());
      motion.kick();
    });
    observer.observe(face);
    observer.observe(padFace);
    observer.observe(dock);
    let holding = false;
    const keyTalks = (event: KeyboardEvent) => {
      if (!visible() || openMic()) return false;
      const key = props.talkKey.key;
      if (!completesTalkKey(event, key)) return false;
      const target = event.target;
      if (talkKeyTypes(key) && typingTarget(target)) return false;
      if (!talkKeyPresses(key) || !(target instanceof Element)) return true;
      return !target.closest("button, a") || talkPad?.contains(target) === true;
    };
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    window.addEventListener(
      "keydown",
      (event) => {
        if (holding) {
          if (isTalkKeyPart(event.code, props.talkKey.key)) {
            if (props.talkKey.key.code !== null) event.preventDefault();
            return;
          }
          holding = false;
          props.onTalkCancel();
          return;
        }
        if (event.repeat || !keyTalks(event)) return;
        if (props.talkKey.key.code !== null) event.preventDefault();
        holding = true;
        props.onTalkStart();
      },
      options,
    );
    window.addEventListener(
      "keyup",
      (event) => {
        if (!holding || !isTalkKeyPart(event.code, props.talkKey.key)) return;
        if (props.talkKey.key.code !== null) event.preventDefault();
        holding = false;
        props.onTalkEnd();
      },
      options,
    );
    const release = (lost?: () => void) => {
      if (!holding) return props.onTalkEnd();
      holding = false;
      (lost ?? props.onTalkCancel)();
    };
    const blur = () => release(props.onTalkLost);
    window.addEventListener("blur", blur, options);
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState === "hidden") blur();
      },
      options,
    );
    return () => {
      observer.disconnect();
      motion.stop();
      listeners.abort();
      release();
    };
  });

  return (
    <div class="voice-pill-dock" data-closing={visible() ? undefined : ""} ref={dock}>
      <div class="voice-pill-blur" aria-hidden="true">
        <div />
        <div />
        <div />
        <div />
        <div />
      </div>
      <GooFilter id={filterId} class="voice-pill-filter" />
      <div
        class="voice-pill-liquid"
        aria-hidden="true"
        style={{
          top: `${-LIQUID_PAD}px`,
          height: `${LIQUID_PAD * 4}px`,
          filter: `url(#${filterId})`,
          "clip-path": `inset(${LIQUID_PAD}px 0 0)`,
        }}
      >
        <div class="voice-pill-frame" style={{ height: `${LIQUID_PAD - FRAME_GAP}px` }} />
        <div class="voice-pill-neck" ref={neck} />
        <div class="voice-pill-body" ref={body} />
      </div>
      <div class="voice-pill-shape" aria-hidden="true" ref={shape} />
      <section
        class="voice-pill"
        aria-label={t("conversation.voice.label", { name: props.agent.name })}
        data-phase={props.phase}
        data-muted={mutedInOpenMode() ? "" : undefined}
        inert={visible() ? undefined : true}
        ref={face}
      >
        <AgentAvatar agent={props.agent} mood={mood()} motion="idle" workingFaces class="voice-pill-avatar" />
        <span class="voice-pill-phase sr-only" aria-live="polite">
          {status()}
        </span>
        <div class="voice-pill-talk-slot" data-downloading={downloading() ? "" : undefined} ref={slot}>
          <div class="voice-pill-wave" inert={openMic() ? undefined : true} ref={wave}>
            <VoiceWaveform class="voice-pill-waveform" levels={openLevels()} />
          </div>
          <HoldToTalk
            buttonRef={bindPad}
            faceRef={(element) => {
              padFace = element;
            }}
            inactive={openMic()}
            disabled={unavailable()}
            levels={waveform("push")}
            talkKey={props.talkKey}
            talking={props.talking}
            onTalkStart={props.onTalkStart}
            onTalkEnd={props.onTalkEnd}
          />
          <Show when={downloading()}>
            <div
              class="voice-pill-download"
              role="progressbar"
              aria-labelledby={downloadLabelId}
              aria-valuemin="0"
              aria-valuemax="100"
              aria-valuenow={downloadProgress() ?? 0}
              style={{ "--voice-pill-download": String((downloadProgress() ?? 0) / 100) }}
            >
              <span class="voice-pill-download-fill" aria-hidden="true" />
              <span class="voice-pill-download-label" id={downloadLabelId}>
                {t("conversation.voice.downloading", { progress: downloadProgress() ?? 0 })}
              </span>
            </div>
          </Show>
        </div>
        <TalkModePicker talkMode={props.talkMode} onTalkModeChange={props.onTalkModeChange} />
        <Show when={props.onCycleSpeed}>
          {(cycleSpeed) => (
            <PillAction
              text={t("chat.voice.speed")}
              label={t("chat.voice.speedLabel", { speed: speed() })}
              class="voice-pill-speed"
              onClick={() => cycleSpeed()()}
            >
              {t("chat.voice.speedValue", { speed: speed() })}
            </PillAction>
          )}
        </Show>
        <div class="voice-pill-mute" inert={openMic() ? undefined : true}>
          <PillAction onClick={props.onToggleMute} pressed={props.muted} text={t("conversation.voice.mute")}>
            <Show when={!props.muted} fallback={<MicOff aria-hidden="true" />}>
              <Mic aria-hidden="true" />
            </Show>
          </PillAction>
        </div>
        <PillAction
          text={t("conversation.voice.interrupt")}
          disabled={props.phase !== "speaking" && props.phase !== "thinking"}
          onClick={() => props.onInterrupt()}
        >
          <StopIcon />
        </PillAction>
        <PillAction text={t("conversation.voice.end")} onClick={() => props.onEnd()}>
          <X aria-hidden="true" />
        </PillAction>
      </section>
      <Show when={props.error}>
        {(error) => (
          <p class="voice-pill-error" role="alert">
            {error()}
            <Show when={props.onOpenVoiceSettings}>
              {(openVoiceSettings) => (
                <Button
                  type="button"
                  variant="link"
                  class="voice-pill-error-action"
                  onClick={() => openVoiceSettings()()}
                >
                  {t("conversation.voice.openSettings")}
                </Button>
              )}
            </Show>
          </p>
        )}
      </Show>
    </div>
  );
}

interface HoldToTalkProps extends TalkInput {
  buttonRef(element: HTMLButtonElement): void;
  faceRef(element: HTMLSpanElement): void;
  inactive: boolean;
  disabled: boolean;
  levels: readonly number[] | null;
}

function HoldToTalk(props: HoldToTalkProps) {
  const { t } = useText();
  const label = () => t("conversation.voice.holdToTalk");
  const pressed = (): "true" | "false" => (props.talking ? "true" : "false");
  const inert = () => props.inactive || undefined;
  function capture(event: PointerEvent & { currentTarget: HTMLButtonElement }) {
    if (event.button === 0) {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      props.onTalkStart();
    }
  }
  function pressEnter(event: KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      if (!event.repeat) props.onTalkStart();
    }
  }
  function releaseEnter(event: KeyboardEvent) {
    if (event.key === "Enter") release();
  }
  function release() {
    props.onTalkEnd();
  }
  return (
    <Button
      class="voice-pill-talk"
      type="button"
      size="sm"
      variant="ghost"
      ref={props.buttonRef}
      inert={inert()}
      disabled={props.disabled}
      aria-label={label()}
      aria-keyshortcuts={talkKeyAria(props.talkKey.key)}
      aria-pressed={pressed()}
      onPointerDown={capture}
      onLostPointerCapture={release}
      onPointerUp={release}
      onPointerCancel={release}
      onBlur={release}
      onKeyDown={pressEnter}
      onKeyUp={releaseEnter}
      onContextMenu={(event: MouseEvent) => event.preventDefault()}
    >
      <span class="voice-pill-talk-face" ref={props.faceRef}>
        <span class="voice-pill-talk-row">
          <Mic aria-hidden="true" />
          <span class="voice-pill-talk-hint">{label()}</span>
          <TalkKeyCaps binding={props.talkKey} class="voice-pill-talk-key" />
        </span>
        <Show when={props.levels}>{(levels) => <VoiceWaveform levels={levels()} class="voice-pill-waveform" />}</Show>
      </span>
    </Button>
  );
}

function PillAction(props: {
  text: string;
  label?: string;
  pressed?: boolean;
  disabled?: boolean;
  class?: string;
  onClick: () => void;
  children: JSX.Element;
}) {
  return (
    <LabelTooltip content={props.text} class="voice-pill-tooltip" disabled={props.disabled ?? false}>
      <LabelTooltipTrigger
        as={Button}
        variant="ghost"
        size="icon-sm"
        type="button"
        class={props.class ? `voice-pill-button ${props.class}` : "voice-pill-button"}
        aria-label={props.label ?? props.text}
        aria-pressed={props.pressed === undefined ? undefined : props.pressed ? "true" : "false"}
        disabled={props.disabled}
        onClick={() => props.onClick()}
      >
        {props.children}
      </LabelTooltipTrigger>
    </LabelTooltip>
  );
}
