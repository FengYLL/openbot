import { Toaster } from "@openbot/ui";
import { installPointerFocusGuard } from "@openbot/ui/pointer-focus";
import { render } from "@solidjs/web";
import "katex/contrib/copy-tex";
import "./selection-copy";
import { App } from "./App";
import { startActionSounds } from "./action-sounds";
import { syncAppearance } from "./appearance-choice";
import "./dev-worktree";
import { GameWindow } from "./features/game-studio/GameWindow";
import { createRemoteChatContent, RemoteChatContentProvider } from "./features/servers/remote-chat-content";
import { WindowBackdropBubbles } from "./features/window/backdrop-bubbles";
import {
  readChatWindowTarget,
  readDashboardWindowTarget,
  readEmailWindowTarget,
  readGameWindowTarget,
} from "./features/window/chat-window";
import { I18nProvider } from "./i18n-context";
import { syncWindowButtonsScale } from "./interface-size";
import { syncLogoColor } from "./logo-color";
import { startRendererTiming } from "./renderer-timing";
import "./styles.css";

const root = document.getElementById("root");

if (!root) {
  throw new Error("Renderer root element was not found.");
}

performance.mark("openbot:renderer-start");
if (__OPENBOT_PERF_PROBES__) {
  const { installRendererPerfProbes } = await import("./perf-probes");
  installRendererPerfProbes();
}
installPointerFocusGuard();
syncAppearance({ windowGlass: true });
syncLogoColor();
syncWindowButtonsScale();
startActionSounds();
startRendererTiming();

const gameWindow = readGameWindowTarget(window.location.search);

render(
  () => (
    <RemoteChatContentProvider value={createRemoteChatContent(window.openbot.hostAdmin)}>
      {gameWindow ? (
        <I18nProvider waitForLanguage>
          <GameWindow target={gameWindow} />
          <Toaster />
        </I18nProvider>
      ) : (
        <WindowBackdropBubbles>
          <App
            chatWindow={readChatWindowTarget(window.location.search)}
            emailWindow={readEmailWindowTarget(window.location.search)}
            dashboardWindow={readDashboardWindowTarget(window.location.search)}
          />
        </WindowBackdropBubbles>
      )}
    </RemoteChatContentProvider>
  ),
  root,
);
