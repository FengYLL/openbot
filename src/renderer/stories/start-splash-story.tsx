import { Button } from "@openbot/ui";
import { AppLoadingScreen } from "@openbot/ui/features/account/AppLoadingScreen";
import type { LayersLook } from "@openbot/ui/features/account/layers-looks";
import type { AppWindowView, WindowDrawing } from "@openbot/ui/features/account/window-drawing";
import { createStore, onSettled, Show, untrack } from "solid-js";
import {
  drawWindowPictures,
  readAppWindow,
  readRememberedWindow,
  showsPage,
  showsSheet,
  withoutSources,
} from "../src/features/window/startup-window-reader";
import { PrototypeApp } from "./prototype-support";

export interface StartSplashArgs {
  look: LayersLook;
  start: "later" | "first";
  readyAfterMs: number;
}

const SETTLE_MS = 1200;

function nextFrame(): Promise<void> {
  return new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
}

function wait(duration: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, duration));
}

function showsWholeWindow(): boolean {
  if (document.querySelector(".app-loading")) return false;
  const onePane = window.matchMedia("(max-width: 720px)").matches;
  const agents = showsSheet("agent");
  const composer = showsSheet("composer");
  return showsPage() && (onePane ? agents || composer : agents && composer);
}

async function rememberWindow(): Promise<WindowDrawing | null> {
  const found = readRememberedWindow();
  if (!found) return null;
  await drawWindowPictures(found);
  return { width: found.width, height: found.height, sheets: withoutSources(found) };
}

export function StartSplashStory(props: StartSplashArgs) {
  const [state, setState] = createStore<{
    run: number;
    ready: boolean;
    playing: boolean;
    drawing: WindowDrawing | null;
  }>({ run: 0, ready: false, playing: false, drawing: null });
  let gone = false;
  let readyTimer: number | undefined;

  function play(): void {
    window.clearTimeout(readyTimer);
    setState((draft) => {
      draft.run += 1;
      draft.ready = false;
      draft.playing = true;
    });
    readyTimer = window.setTimeout(() => {
      setState((draft) => {
        draft.ready = true;
      });
    }, props.readyAfterMs);
  }

  async function prepare(): Promise<void> {
    while (!gone && !showsWholeWindow()) await nextFrame();
    await wait(SETTLE_MS);
    const drawing = gone ? null : await rememberWindow();
    if (gone) return;
    setState((draft) => {
      draft.drawing = drawing;
    });
    play();
  }

  function appWindow(): AppWindowView {
    return {
      drawing: props.start === "first" ? null : state.drawing,
      nextLook: () => untrack(() => props.look),
      shows: showsSheet,
      showsPage,
      read: readAppWindow,
      drawPictures: drawWindowPictures,
    };
  }

  onSettled(() => {
    void prepare();
    return () => {
      gone = true;
      window.clearTimeout(readyTimer);
    };
  });

  return (
    <div class="relative h-screen">
      <PrototypeApp />
      <Show when={state.playing && state.run} keyed>
        <AppLoadingScreen
          scene="layers"
          title="Loading OpenBot"
          appWindow={appWindow()}
          ready={state.ready}
          onExited={() =>
            setState((draft) => {
              draft.playing = false;
            })
          }
        />
      </Show>
      <Show when={state.run > 0 && !state.playing}>
        <div class="absolute top-14 left-1/2 -translate-x-1/2">
          <Button size="sm" onClick={play}>
            Replay
          </Button>
        </div>
      </Show>
    </div>
  );
}
