import type { GameProblem } from "@openbot/contracts/game-studio";
import { AppWindow, Button, IconButton, Maximize2, Minimize2, Play, Progress, RotateCcw } from "@openbot/ui";
import { Dynamic, Portal } from "@solidjs/web";
import { Show, useContext } from "solid-js";
import controller from "../../assets/game-studio/controller.webp";
import { useText } from "../../text";
import { ChatVisual } from "../conversation/ChatVisual";
import { GameActionsSlot } from "./game-actions-slot";
import { UNFINISHED_IDEA } from "./starters";

export type GamePhase =
  | "loading"
  | "empty"
  | "making"
  | "ready"
  | "failed"
  | "blocked"
  | "offline"
  | "playing"
  | "updated"
  | "window"
  | "windowUpdated";

export interface GamePreview {
  revision: string;
  src?: string;
  html?: string;
}

export interface GameScreenAction {
  kind: keyof typeof SCREEN_ACTIONS;
  run: () => void;
}

const SCREEN_ACTIONS = {
  window: { label: "conversation.sidePanel.openWindow", icon: AppWindow },
  fullScreen: { label: "chat.visual.fullScreen", icon: Maximize2 },
  exitFullScreen: { label: "chat.visual.exitFullScreen", icon: Minimize2 },
} as const;

const COVER_TEXT = {
  loading: "common.loading",
  empty: "app.gameStudio.idle",
  making: "app.gameStudio.idle",
  failed: "app.gameStudio.webFailed",
  offline: "app.gameStudio.webFailed",
  window: "app.gameStudio.inWindow",
  windowUpdated: "app.gameStudio.inWindow",
} as const;

const PROBLEM_TEXT = {
  offline: "app.gameStudio.toolsOffline",
  space: "app.gameStudio.computerFull",
  broken: "app.gameStudio.gameBroken",
} as const satisfies Record<GameProblem, string>;

export function GamePlayer(props: {
  name: string;
  phase: GamePhase;
  preview: GamePreview | undefined;
  pending: boolean;
  downloading?: number | null | undefined;
  problem?: GameProblem | undefined;
  canAsk: boolean;
  onFix: () => void;
  onKeepGoing: (request: string) => void;
  onRetryBuild: () => void;
  screenAction?: GameScreenAction | undefined;
  onPlay: () => void;
  onPlayHere: () => void;
  onOpenLink: (url: string) => void;
  isAppShortcut: (event: KeyboardEvent) => boolean;
}) {
  const { t } = useText();
  const actionsSlot = useContext(GameActionsSlot);
  let enterFullscreen: (() => void) | undefined;
  const screenAction = (): GameScreenAction =>
    props.screenAction ?? { kind: "fullScreen", run: () => enterFullscreen?.() };
  const inWindow = () => props.phase === "window" || props.phase === "windowUpdated";
  const canPlayHere = () => inWindow() || (props.phase === "ready" && props.screenAction?.kind === "window");
  const running = () => (props.phase === "playing" || props.phase === "updated" ? props.preview : undefined);
  const downloading = () => (props.phase === "making" ? (props.downloading ?? undefined) : undefined);
  const coverText = () => {
    const { phase, problem } = props;
    if (downloading() !== undefined) return t("app.gameStudio.engineLoading");
    if (phase === "ready" || phase === "playing" || phase === "updated") return undefined;
    if (phase === "blocked" || (phase === "failed" && problem)) return t(PROBLEM_TEXT[problem ?? "offline"]);
    return t(COVER_TEXT[phase]);
  };
  const Repair = () => (
    <Show
      when={props.problem ? props.problem === "broken" : props.phase === "failed"}
      fallback={
        <Button type="button" variant="secondary" onClick={props.onRetryBuild}>
          {t("common.retry")}
        </Button>
      }
    >
      <Button type="button" variant="secondary" disabled={!props.canAsk} onClick={props.onFix}>
        {t("app.gameStudio.issue")}
      </Button>
    </Show>
  );
  const Notice = () => (
    <Show when={props.phase === "ready" || props.phase === "playing" || inWindow() ? props.problem : undefined}>
      {(problem) => (
        <div class="game-player-notice">
          <p>{t(problem() === "broken" ? "app.gameStudio.changeBroken" : PROBLEM_TEXT[problem()])}</p>
          <Repair />
        </div>
      )}
    </Show>
  );
  return (
    <section class="game-player" aria-label={t("app.rail.gameStudio")} data-phase={props.phase}>
      <Show
        when={running()}
        keyed
        fallback={
          <div class="studio-cover">
            <img src={controller} alt="" draggable={false} />
            <div class="studio-cover-status" role="status">
              <Show when={coverText()}>{(text) => <p>{text()}</p>}</Show>
              <Show when={props.phase === "making"}>
                <Show when={downloading() !== undefined}>
                  <Progress
                    class="studio-cover-progress"
                    aria-label={t("app.gameStudio.engineLoading")}
                    minValue={0}
                    maxValue={1}
                    value={downloading() ?? 0}
                  />
                </Show>
                <p class="studio-cover-note">
                  {t(downloading() === undefined ? "app.gameStudio.patience" : "app.gameStudio.engineOnce")}
                </p>
              </Show>
              <Show when={props.phase === "ready"}>
                <Button
                  type="button"
                  size="lg"
                  class="game-player-play"
                  disabled={props.pending}
                  onClick={props.onPlay}
                >
                  <Play aria-hidden="true" />
                  {t("app.gameStudio.play")}
                </Button>
              </Show>
              <Show when={inWindow()}>
                <Button type="button" onClick={props.onPlay}>
                  {t(props.phase === "window" ? "app.gameStudio.showPreview" : "app.gameStudio.playNew")}
                </Button>
              </Show>
              <Show when={canPlayHere()}>
                <Button type="button" variant="ghost" disabled={props.pending} onClick={props.onPlayHere}>
                  {t("app.gameStudio.playHere")}
                </Button>
              </Show>
              <Show when={props.phase === "failed" || props.phase === "blocked"}>
                <Repair />
              </Show>
              <Show when={props.phase === "empty" && props.canAsk}>
                <Button type="button" class="studio-cover-later" onClick={() => props.onKeepGoing(t(UNFINISHED_IDEA))}>
                  {t(UNFINISHED_IDEA)}
                </Button>
              </Show>
              <Notice />
              <Show when={props.phase === "offline"}>
                <Button type="button" disabled={props.pending} onClick={props.onPlay}>
                  {t("common.retry")}
                </Button>
              </Show>
            </div>
          </div>
        }
      >
        {(preview) => (
          <div class="game-player-stage">
            <ChatVisual
              title={props.name}
              fill
              standalone
              fullscreenRef={(enter) => (enterFullscreen = enter)}
              focusOnLoad={() => document.activeElement === document.body}
              remoteContent
              html={preview.html}
              src={preview.src}
              onOpenLink={props.onOpenLink}
              isAppShortcut={props.isAppShortcut}
            />
            <Show when={actionsSlot()} keyed>
              {(slot) => (
                <Portal mount={slot}>
                  <Show when={props.phase === "playing"}>
                    <IconButton
                      type="button"
                      variant="ghost"
                      label={t("app.gameStudio.restart")}
                      disabled={props.pending}
                      onClick={props.onPlay}
                    >
                      <RotateCcw aria-hidden="true" />
                    </IconButton>
                  </Show>
                  <IconButton
                    type="button"
                    variant="ghost"
                    label={t(SCREEN_ACTIONS[screenAction().kind].label)}
                    data-cuelume-open=""
                    onClick={() => screenAction().run()}
                  >
                    <Dynamic component={SCREEN_ACTIONS[screenAction().kind].icon} aria-hidden="true" />
                  </IconButton>
                </Portal>
              )}
            </Show>
          </div>
        )}
      </Show>
      <div class="game-player-update" role="status">
        <Show when={props.phase === "updated"}>
          <Button type="button" class="game-player-play" disabled={props.pending} onClick={props.onPlay}>
            <Play aria-hidden="true" />
            {t("app.gameStudio.playNew")}
          </Button>
        </Show>
        <Show when={running()}>
          <Notice />
        </Show>
      </div>
    </section>
  );
}
