import { type GameProblem, GODOT_PROJECT_FILE, THREE_GAME_FILE } from "@openbot/contracts/game-studio";
import type { ServerSummary, WorkspaceDirectoryEntry } from "@openbot/contracts/ipc";
import type { AgentMessage } from "@openbot/ui/data";
import {
  type GamePhase,
  GamePlayer,
  type GamePreview,
  type GameScreenAction,
} from "@openbot/ui/features/game-studio/GamePlayer";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, onSettled, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import { createScopeGuard } from "../../scope-lifetime";
import { isChatVisualAppShortcut } from "../conversation/chat-visual-shortcuts";
import { previewPageOwner, releaseFilePreviewPage } from "../conversation/conversation-port";
import { type ConversationRuntime, conversationRuntime } from "../conversation/conversation-runtime";
import { trackedStudioAction } from "./game-studio-analytics";
import { gameSource, previewWebGame } from "./game-studio-port";
import type { GameWindowPort } from "./studio-project-port";

const LISTING_INTERVAL = 3_000;
const LISTINGS_AFTER_TURN = 10;

export function GamePlayPanel(props: {
  projectId: string;
  revision: number;
  previewOpen: boolean;
  downloading: number | null;
  building: boolean;
  problem: GameProblem | undefined;
  active: boolean;
  name: string;
  serverId: string;
  serverKind: ServerSummary["kind"];
  runtime?: ConversationRuntime | undefined;
  messages: readonly AgentMessage[];
  loaded: boolean;
  unreachable?: boolean | undefined;
  onReconnect?: (() => void) | undefined;
  working: boolean;
  started: boolean;
  gameWindow?: GameWindowPort | undefined;
  screenAction?: GameScreenAction | undefined;
  onTesting?: (testing: boolean) => void;
  onGameFound?: (found: boolean) => void;
  onPlaying?: (revision: string) => void;
  playRequested?: { inPage: boolean } | undefined;
  onPlayRequested?: () => void;
  canSend: boolean;
  onAsk: (request: string) => void;
  onBuild: (() => void) | undefined;
}) {
  const { t } = useText();
  const { agentId, serverId, runtime } = untrack(() => ({
    agentId: props.projectId,
    serverId: props.serverId,
    runtime: conversationRuntime(props),
  }));
  const mounted = createScopeGuard();
  const ownPage = previewPageOwner();
  const [entries, setEntries] = createSignal<WorkspaceDirectoryEntry[]>();
  const [readFailed, setReadFailed] = createSignal(false);
  const [reload, setReload] = createSignal(0);
  const [page, setPage] = createSignal<GamePreview>();
  const [opening, setOpening] = createSignal(false);
  const [failure, setFailure] = createSignal<"failed" | "offline">();
  const source = createMemo(() => gameSource(entries() ?? [], props.messages));
  const inWindow = createMemo(() => props.gameWindow?.isOpen(agentId) === true);
  const working = createMemo(() => props.working);
  const shown = createMemo(() => props.active && props.loaded);
  const hasFile = (name: string) => entries()?.some((entry) => entry.name === name) === true;
  const hasProject = createMemo(() => hasFile(GODOT_PROJECT_FILE));
  const isBuilt = createMemo(() => hasProject() || hasFile(THREE_GAME_FILE));
  const preparing = createMemo(() => props.building || (props.downloading !== null && hasProject()));
  const problem = createMemo(() => (props.working || preparing() || !isBuilt() ? undefined : props.problem));
  const refresh = () => setReload((tick) => tick + 1);
  const [before, setBefore] = createSignal<string | null>(null);
  let previewRequest = 0;
  let loadedRevision = 0;
  let laterListings = 0;

  createEffect(
    () => ({ busy: working(), loaded: shown(), tick: reload(), revision: props.revision }),
    ({ busy, loaded, revision }) => {
      if (!loaded) return;
      if (revision !== loadedRevision) stopWeb();
      let stale = false;
      let timer: ReturnType<typeof setTimeout>;
      const read = async () => {
        try {
          const listing = await runtime.agent.listWorkspaceDirectory({ agentId, path: "." }, serverId);
          if (stale) return;
          setEntries(listing.entries);
          setReadFailed(false);
          if (revision !== loadedRevision) {
            loadedRevision = revision;
            const restored = gameSource(listing.entries, props.messages);
            if (props.previewOpen && !inWindow() && restored && !restored.attachment) void play(restored);
          }
        } catch {
          if (!stale) setReadFailed(true);
        }
        if (stale) return;
        laterListings = busy ? LISTINGS_AFTER_TURN : laterListings - 1;
        if (laterListings > 0) timer = setTimeout(read, LISTING_INTERVAL);
      };
      void read();
      return () => {
        stale = true;
        clearTimeout(timer);
      };
    },
  );
  createEffect(
    () => props.building,
    (building) => {
      if (!building) refresh();
    },
    { defer: true },
  );
  createEffect(
    () => props.previewOpen && !inWindow(),
    (shown) => {
      if (!shown) stopWeb();
    },
  );
  createEffect(
    working,
    () => {
      setFailure(undefined);
    },
    { defer: true },
  );
  const watching = createMemo(() => working() && entries() !== undefined);
  createEffect(watching, (value) => {
    setBefore(value ? (untrack(source)?.revision ?? "") : null);
  });
  let buildChecked = false;
  createEffect(
    () => ({ busy: working(), idle: shown() && hasProject() }),
    ({ busy, idle }) => {
      if (buildChecked || !(busy || idle)) return;
      buildChecked = true;
      if (!busy) untrack(() => props.onBuild?.());
    },
  );
  createEffect(
    () => props.active && problem() === "offline",
    (offline) => {
      if (!offline) return;
      const online = () => props.onBuild?.();
      window.addEventListener("online", online);
      return () => window.removeEventListener("online", online);
    },
  );
  const testing = createMemo(() => {
    const revision = source()?.revision;
    return working() && before() !== null && revision !== undefined && revision !== before();
  });
  createEffect(testing, (value) => {
    props.onTesting?.(value);
  });
  const found = createMemo(() => (entries() ? source() !== undefined : undefined));
  createEffect(found, (value) => {
    if (value !== undefined) props.onGameFound?.(value);
  });

  const playingRevision = createMemo(() => page()?.revision);
  createEffect(playingRevision, (value) => {
    if (value !== undefined) props.onPlaying?.(value);
  });

  function stopWeb() {
    previewRequest++;
    ownPage();
    setPage(undefined);
    setFailure(undefined);
    setOpening(false);
  }

  async function play(current = source()): Promise<"broken" | "offline" | undefined> {
    if (!current) {
      if (props.unreachable) props.onReconnect?.();
      refresh();
      return;
    }
    const request = ++previewRequest;
    setOpening(true);
    setFailure(undefined);
    try {
      const preview = await previewWebGame(runtime, agentId, serverId, current);
      if (!mounted() || request !== previewRequest) {
        releaseFilePreviewPage(preview?.owned);
        return;
      }
      if (!preview) {
        setFailure("failed");
        return "broken";
      }
      ownPage(preview.owned);
      setPage(preview);
    } catch {
      if (mounted() && request === previewRequest) setFailure("offline");
      return "offline";
    } finally {
      if (mounted() && request === previewRequest) setOpening(false);
    }
  }

  function playInPage() {
    return source()
      ? trackedStudioAction(
          "play",
          props.serverKind,
          () => play(),
          (problem) => problem,
        )
      : play();
  }

  async function openWindow(gameWindow: GameWindowPort, open = () => gameWindow.open(agentId)) {
    stopWeb();
    try {
      await open();
    } catch {
      actionToast.error(t("app.error.actionFailed"));
    }
  }

  function playNow() {
    const { gameWindow } = props;
    const current = phase();
    if (gameWindow && current === "window") return openWindow(gameWindow);
    if (gameWindow && (current === "ready" || current === "windowUpdated"))
      return openWindow(gameWindow, () =>
        trackedStudioAction("play", props.serverKind, async () => {
          if (current === "windowUpdated") gameWindow.reload(agentId);
          await gameWindow.open(agentId);
        }),
      );
    return playInPage();
  }

  async function playHere() {
    try {
      await props.gameWindow?.close(agentId);
    } catch {
      actionToast.error(t("app.error.actionFailed"));
      return;
    }
    if (mounted()) await playInPage();
  }

  function screenAction(): GameScreenAction | undefined {
    const { gameWindow } = props;
    return gameWindow ? { kind: "window", run: () => void openWindow(gameWindow) } : props.screenAction;
  }

  onSettled(() => {
    const focus = () => {
      if (props.active && !opening() && !page()) refresh();
    };
    window.addEventListener("focus", focus);
    return () => {
      window.removeEventListener("focus", focus);
      ownPage();
    };
  });

  const phase = createMemo<GamePhase>(() => {
    const current = source();
    if (inWindow()) {
      const shown = props.gameWindow?.playing(agentId);
      const updated = !props.working && !!current && shown !== undefined && shown !== current.revision;
      return updated ? "windowUpdated" : "window";
    }
    const playing = page();
    if (!playing && props.downloading !== null && hasProject()) return "making";
    if (props.working || (preparing() && !current)) {
      if (playing) return "playing";
      return failure() ?? (current && props.started ? "ready" : "making");
    }
    const failed = failure();
    if (failed) return failed;
    if (playing) return current && current.revision !== playing.revision ? "updated" : "playing";
    if (current) return "ready";
    if (readFailed() || props.unreachable) return "offline";
    if (problem()) return problem() === "broken" ? "failed" : "blocked";
    return entries() ? "empty" : "loading";
  });
  const appKnown = () => inWindow() || entries() !== undefined || readFailed();
  createEffect(
    () =>
      phase() !== "loading" && appKnown() && props.playRequested
        ? { ...props.playRequested, reached: phase() }
        : undefined,
    (request) => {
      if (!request) return;
      const { reached, inPage } = request;
      props.onPlayRequested?.();
      if (inPage && reached === "ready") void playInPage();
      else if (reached === "ready" || reached === "window" || reached === "windowUpdated") void playNow();
    },
  );
  const canAsk = () => !props.working && props.canSend;
  const ask = (request: string) => {
    if (canAsk()) props.onAsk(request);
  };
  return (
    <GamePlayer
      name={props.name}
      phase={phase()}
      preview={page()}
      downloading={props.downloading}
      pending={opening()}
      problem={problem()}
      canAsk={canAsk()}
      onFix={() =>
        ask(t(source() && problem() === "broken" ? "app.gameStudio.changeBrokenPrompt" : "app.gameStudio.issuePrompt"))
      }
      onKeepGoing={ask}
      onRetryBuild={() => props.onBuild?.()}
      screenAction={screenAction()}
      onPlay={() => void playNow()}
      onPlayHere={() => void playHere()}
      onOpenLink={(url) => void runtime.openUrl(url).catch(() => actionToast.error(t("app.error.actionFailed")))}
      isAppShortcut={isChatVisualAppShortcut}
    />
  );
}
