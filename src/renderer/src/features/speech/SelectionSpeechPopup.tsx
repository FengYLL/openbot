import {
  SELECTION_POPUP_BUTTON_SIZE,
  SELECTION_POPUP_GROWTH,
  type SelectionPopupAction,
  type SelectionPopupState,
} from "@openbot/contracts/ipc";
import { Button, Settings, Volume2, X } from "@openbot/ui";
import { StopIcon } from "@openbot/ui/features/conversation/ConversationIcons";
import { VoiceWaveform } from "@openbot/ui/features/conversation/VoiceRecordingMorph";
import { createMotion, LIQUID_CLOSE, LIQUID_OPEN, type SpringConfig, stagedCurve } from "@openbot/ui/liquid";
import { useText } from "@openbot/ui/text";
import { clamp } from "@openbot/ui/utils";
import { createSignal, onSettled } from "solid-js";
import { speechPort } from "./speech-port";

const SILENCE: readonly number[] = Array.from({ length: 34 }, () => 0);

const LOADING_DELAY_MS = 500;
const APPEAR: SpringConfig = { stiffness: 420, damping: 40 };
const PLAYER_FADED = 0.28;
const PLAYER_FADE = 0.45;

function playerMotion(popup: HTMLDivElement, onClosed: (id: number) => void) {
  const width = popup.offsetWidth;
  const height = popup.offsetHeight;
  const motion = createMotion(render);
  const open = motion.spring(0, LIQUID_OPEN);
  const shown = motion.spring(0, APPEAR);
  let origin: SelectionPopupState["origin"];
  let closing: { id: number; from: number | null } | undefined;

  function opacity() {
    const appeared = clamp(shown.value, 0, 1);
    if (!closing || closing.from === null) return appeared;
    return appeared * clamp((open.value / closing.from - PLAYER_FADED) / PLAYER_FADE, 0, 1);
  }

  function render() {
    const progress = Math.max(0, open.value);
    const stretch = stagedCurve(progress, 0, 0.12, 1);
    const across = stretch <= 1 ? stretch : 1 + (stretch - 1) * 0.24;
    const up = stagedCurve(progress, 0, 0.7, 1);
    const visible = opacity();
    const x = (origin?.x ?? 0) * (1 - across);
    const y = (origin?.y ?? 0) * (1 - up);
    popup.style.width = `${width + SELECTION_POPUP_GROWTH.width * across}px`;
    popup.style.height = `${height + SELECTION_POPUP_GROWTH.height * up}px`;
    popup.style.transform = `translate(${x}px, ${y}px) scale(${0.92 + visible * 0.08})`;
    popup.style.setProperty("--player-open", String(clamp(progress, 0, 1)));
    popup.style.setProperty("--player-width", String(clamp(across, 0, 1)));
    popup.style.opacity = String(visible);
    if (closing && visible <= 0.02) {
      const { id } = closing;
      closing = undefined;
      open.jump(0);
      shown.jump(0);
      popup.style.opacity = "0";
      onClosed(id);
    }
  }

  function show(next: SelectionPopupState) {
    if (next.closing) {
      const player = open.value > 0.35;
      closing = { id: next.id, from: player ? Math.min(1, open.value) : null };
      open.to(0, undefined, LIQUID_CLOSE);
      if (!player) shown.to(0, undefined, APPEAR);
    } else {
      if (closing) shown.jump(opacity());
      closing = undefined;
      origin = next.origin;
      shown.to(1, undefined, APPEAR);
      if (next.reading) open.to(1, undefined, LIQUID_OPEN);
      else open.to(0, undefined, LIQUID_CLOSE);
    }
    render();
    motion.kick();
  }

  render();
  return { width, show, stop: motion.stop };
}

export function SelectionSpeechPopup() {
  const { t } = useText();
  const port = speechPort().selectionSpeech;
  const [state, setState] = createSignal<SelectionPopupState | null>(null);
  const [levels, setLevels] = createSignal(SILENCE);
  const [loading, setLoading] = createSignal(false);
  const reading = () => state()?.reading === true;
  const label = () => t(reading() ? "chat.actions.stopReading" : "chat.actions.readAloud");
  let popup!: HTMLDivElement;

  onSettled(() => {
    let lastId: number | undefined;
    let pointerInside: boolean | undefined;
    let loadingTimer: ReturnType<typeof setTimeout> | undefined;
    const player = playerMotion(popup, (id) => act("dismiss", id));
    const off = port.onPopup((next) => {
      const level = next.level;
      if (level !== undefined) {
        if (next.id !== lastId) return;
        setLevels((previous) => [...previous.slice(1), level]);
        setLoading(false);
        clearTimeout(loadingTimer);
        loadingTimer = setTimeout(() => setLoading(true), LOADING_DELAY_MS);
        return;
      }
      clearTimeout(loadingTimer);
      if (!next.closing) {
        if (lastId !== next.id) setLevels(SILENCE);
        setLoading(next.reading);
        pointerInside = undefined;
      }
      lastId = next.id;
      setState(next);
      player.show(next);
    });
    const trackPointer = (event: PointerEvent) => {
      const inside = event.target instanceof Node && popup.contains(event.target);
      if (inside === pointerInside) return;
      pointerInside = inside;
      act(inside ? "enter" : "leave");
    };
    const leave = () => {
      if (pointerInside === false) return;
      pointerInside = false;
      act("leave");
    };
    document.addEventListener("pointermove", trackPointer);
    document.documentElement.addEventListener("pointerleave", leave);
    void port.popupReady(player.width).catch(() => undefined);
    return () => {
      off();
      clearTimeout(loadingTimer);
      document.removeEventListener("pointermove", trackPointer);
      document.documentElement.removeEventListener("pointerleave", leave);
      player.stop();
    };
  });

  function act(action: SelectionPopupAction["action"], id = state()?.id) {
    if (id !== undefined) void port.popupAction({ id, action }).catch(() => undefined);
  }

  return (
    <div
      class="selection-speech-popup"
      ref={popup}
      style={{ "--player-button-size": `${SELECTION_POPUP_BUTTON_SIZE}px` }}
      data-reading={reading() ? "true" : "false"}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={label()}
        title={label()}
        onClick={() => act(reading() ? "stop" : "read")}
      >
        <span class="selection-speech-start" aria-hidden="true">
          <Volume2 />
        </span>
        <span class="selection-speech-stop" aria-hidden="true">
          <StopIcon />
        </span>
      </Button>
      <span class="selection-speech-wave" aria-hidden="true" data-loading={loading() ? "" : undefined}>
        <VoiceWaveform class="selection-speech-live" levels={levels()} />
        <VoiceWaveform class="selection-speech-loader" levels={SILENCE} />
      </span>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={t("app.rail.settings")}
        title={t("app.rail.settings")}
        onClick={() => act("settings")}
      >
        <Settings aria-hidden="true" />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={t("common.close")}
        title={t("common.close")}
        onClick={() => act("dismiss")}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
