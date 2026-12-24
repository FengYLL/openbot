import { isKnownAgentProvider } from "@openbot/contracts/agent-providers";
import type { GameProblem, StudioHistoryResult, StudioVersion } from "@openbot/contracts/game-studio";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { toast } from "@openbot/ui";
import { StudioHistory } from "@openbot/ui/features/game-studio/StudioHistory";
import { StudioProjectView } from "@openbot/ui/features/game-studio/StudioProjectView";
import { useText } from "@openbot/ui/text";
import { type ComponentProps, createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";
import { useShowAcpNotes } from "../../acp-notes-preference";
import { actionToast } from "../../action-toast";
import { createScopeGuard } from "../../scope-lifetime";
import { deviceSendShortcut } from "../../send-shortcut-preference";
import { isChatVisualAppShortcut } from "../conversation/chat-visual-shortcuts";
import { conversationRuntime } from "../conversation/conversation-runtime";
import { naturalThreadRows } from "../conversation/narration-rows";
import { createTurnStreamHold } from "../conversation/turn-stream-hold";
import { trackUsageLimitShown } from "../conversation/usage-limit-ask";
import { GamePlayPanel } from "./GamePlayPanel";
import type { StudioScreenProps } from "./GameStudioScreen";
import { restoreProblem, trackedStudioAction } from "./game-studio-analytics";
import { desktopVersionPreview } from "./game-studio-port";
import { createStudioMessages } from "./studio-messages";
import type { StudioModelChoice, StudioProject } from "./studio-project-port";
import { createStudioSpeed } from "./studio-speed";
import { createStudioVoice } from "./studio-voice";

export function AppStudioProject(
  props: StudioScreenProps & {
    id: string;
    active: boolean;
    previewOpen: boolean;
    downloading: number | null;
    building: boolean;
    problem: GameProblem | undefined;
    historyOpen: boolean;
    onCloseHistory: () => void;
    hasGame: boolean | undefined;
    onGameFound: (found: boolean) => void;
  },
) {
  const { t, errorMessage } = useText();
  const { id, draft, port, runtime } = untrack(() => ({
    id: props.id,
    draft: props.draft,
    port: props.port,
    runtime: conversationRuntime(props),
  }));
  const mounted = createScopeGuard();
  const project = createMemo<StudioProject | undefined>(
    (previous) => props.projects.find((item) => item.id === id) ?? previous,
  );
  const title = () => project()?.name ?? t("app.gameStudio.myGame");
  const [focusRequest, setFocusRequest] = createSignal(0);
  const [changing, setChanging] = createSignal(false);
  const [restoring, setRestoring] = createSignal(false);
  const [revision, setRevision] = createSignal(0);
  const [testing, setTesting] = createSignal(false);
  const focus = () => setFocusRequest((value) => value + 1);
  const stageOpen = () => props.previewOpen || props.historyOpen;
  const closeHistory = () => {
    props.onCloseHistory();
    focus();
  };
  const text = () => draft.state.drafts[id] ?? "";
  const files = draft.files.controls(id, runtime.agent);
  const change = (value: string) => draft.changeProjectDraft(id, value);
  const messages = createStudioMessages(id, port, () => props.active && props.ready);
  const step = () => {
    if (testing() && messages.helpers().length === 0) return "testing";
    return messages.started() ? "changing" : "making";
  };
  const beingWritten = createTurnStreamHold(() => messages.page()?.activeTurnId);
  const showAcpNotes = useShowAcpNotes();
  const chat = createMemo(() =>
    naturalThreadRows(messages.messages(), project()?.provider, beingWritten, showAcpNotes()),
  );
  const limit = createMemo(() => (messages.queued() ? port.limit(id) : undefined));
  trackUsageLimitShown(() => {
    const ask = limit()?.ask;
    return ask && { agentId: id, ask };
  });
  const making = () => messages.working() && !limit();
  const unavailable = () => !props.active || !props.ready || !messages.page() || changing();
  const projectBusy = () => unavailable() || messages.working() || !!messages.prompt() || !!messages.approval();
  const busy = () => restoring() || projectBusy();
  const cannotWrite = () => unavailable() || restoring() || messages.sending();
  const voice = createStudioVoice(
    draft.serverId ?? "",
    untrack(() => props.runtime),
    {
      seatKey: id,
      draft: text,
      setDraft: change,
      send: (value) => void send(value),
      focus,
    },
    cannotWrite,
    () => props.active,
  );
  const canSend = () => !busy() && (!voice || voice.phase === "idle");

  const toastId = `studio-restore-${draft.serverId}-${id}`;
  onCleanup(() => toast.dismiss(toastId));
  createEffect(
    () => props.active && !props.historyOpen,
    (visible) => {
      if (!visible) toast.dismiss(toastId);
    },
  );
  async function restore(target: StudioVersion, current: string, undoTo?: StudioVersion): Promise<StudioHistoryResult> {
    if (!mounted()) return { kind: "unavailable" };
    if (!canSend()) {
      if (!undoTo) actionToast.warning(t("app.gameStudio.busyVersion"));
      return { kind: "busy" };
    }
    setRestoring(true);
    try {
      const result = await trackedStudioAction(
        "restore_version",
        props.server?.kind,
        () => port.history({ kind: "restore", agentId: id, version: target.id, current }),
        restoreProblem,
      ).catch(() => ({ kind: "unavailable" as const }));
      if (!mounted()) return result;
      if (result.kind === "restored") {
        setRevision((value) => value + 1);
        port.gameWindow?.reload(id);
        closeHistory();
        const title = t("app.gameStudio.restored", { number: target.number });
        if (!undoTo) actionToast.success(title);
        else
          actionToast.success(title, {
            id: toastId,
            duration: 9000,
            action: { label: t("menu.undo"), onClick: () => void restore(undoTo, result.version) },
          });
      } else if (!undoTo) {
        actionToast.error(
          result.kind === "busy"
            ? t("app.gameStudio.busyVersion")
            : result.kind === "changed"
              ? t("app.gameStudio.changedVersion")
              : t("app.gameStudio.restoreFailed"),
        );
      }
      return result;
    } finally {
      if (mounted()) setRestoring(false);
    }
  }

  async function send(value: string) {
    const attached = [...files.attached];
    if (cannotWrite() || draft.files.adding(id) || (!value.trim() && !attached.length)) return;
    if (value.trim().length > INPUT_LIMITS.messageText) {
      actionToast.error(t("error.agent.messageTooLong"));
      return;
    }
    change("");
    const sent = await messages.send(value.trim(), attached);
    if (sent) {
      draft.files.clear(
        id,
        attached.map((file) => file.id),
      );
    } else {
      const typed = text();
      change(typed.trim() ? `${value}\n${typed}` : value);
    }
    if (mounted() && props.active) focus();
  }
  async function ask(request: string) {
    if (busy()) return;
    await messages.send(request);
    if (mounted() && props.active) focus();
  }
  function build() {
    void port.build?.(id).catch(() => undefined);
  }
  async function changeModel(choice: StudioModelChoice) {
    if (!canSend()) return;
    setChanging(true);
    try {
      await port.changeModel(id, choice);
    } catch (error) {
      if (mounted()) actionToast.error(errorMessage(error, t("app.error.actionFailed")));
    } finally {
      if (mounted()) setChanging(false);
    }
  }
  const speed = createStudioSpeed(id, port, () => {
    const current = project();
    return props.active && props.ready && current ? `${current.provider}/${current.model}` : undefined;
  });
  function changeSpeed(fastMode: boolean, ultrafast: boolean) {
    if (canSend()) void speed.change(fastMode, ultrafast);
  }
  const picker = createMemo<ComponentProps<typeof StudioProjectView>["modelPicker"]>(() => {
    const current = project();
    const saved = speed.settings();
    if (!current || !isKnownAgentProvider(current.provider)) return;
    const { provider, model } = current;
    return {
      provider,
      value: model,
      modelOptions: props.models,
      agentStatus: props.status,
      customProviders: props.customProviders,
      reasoningEffort: current.reasoningEffort,
      onReasoningEffortChange: (reasoningEffort) => void changeModel({ provider, model, reasoningEffort }),
      fastMode: saved?.fastMode === true,
      ultrafast: saved?.ultrafast === true,
      onFastModeChange: saved ? changeSpeed : undefined,
      onChange: (model, provider, _account, reasoningEffort) =>
        void changeModel({ provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }),
    };
  });
  const buildAction = () => (props.ready && port.build ? build : undefined);
  const openLink = (url: string) => {
    void runtime.openUrl(url).catch(() => actionToast.error(t("app.error.actionFailed")));
  };
  async function respond(action: () => Promise<boolean>) {
    try {
      const handled = await action();
      if (handled) await messages.refresh();
      else if (mounted()) actionToast.error(t("app.error.actionFailed"));
      return handled;
    } catch (error) {
      if (mounted()) actionToast.error(errorMessage(error, t("app.error.actionFailed")));
      return false;
    }
  }
  return (
    <StudioProjectView
      id={id}
      name={title()}
      active={props.active}
      previewOpen={stageOpen()}
      chatSize={draft.state.chatSizes[id]}
      onResizeChat={(dimension, pixels) => draft.resizeChat(id, dimension, pixels)}
      messages={chat()}
      loaded={!!messages.page()}
      hasGame={props.hasGame}
      starter={draft.state.starters[id]}
      failed={messages.failed()}
      hasOlder={!!messages.page()?.pageInfo.olderCursor}
      loadingOlder={messages.loadingOlder()}
      unsaved={messages.unsaved()}
      files={files}
      sending={messages.sending()}
      attachmentMedia={props.runtime?.attachmentMedia}
      working={messages.working()}
      helpers={messages.helpers()}
      limit={limit()}
      step={step()}
      canStop={messages.canStop()}
      disabled={unavailable() || restoring()}
      draft={text()}
      suggestion={messages.suggestion()}
      focusRequest={focusRequest()}
      modelPicker={picker()}
      sendShortcut={deviceSendShortcut()}
      voice={voice}
      approval={messages.approval()}
      prompt={messages.prompt()}
      media={port.media}
      onApprove={(request, decision) => respond(() => port.approve(request, decision))}
      onAnswer={(request, answers) => respond(() => port.answer(request, answers))}
      onSend={() => void send(text())}
      onChange={change}
      onIdea={(idea) => void ask(idea)}
      onStop={() => void messages.stop()}
      onOpenLink={openLink}
      onRetry={() => void messages.refresh()}
      onOlder={messages.older}
      historyOpen={props.historyOpen}
      history={
        <Show when={props.historyOpen}>
          <StudioHistory
            agentId={id}
            messages={messages.messages()}
            busy={projectBusy() || (!!voice && voice.phase !== "idle")}
            restoring={restoring()}
            onRead={port.history}
            preparePreview={props.runtime ? undefined : desktopVersionPreview}
            onRestore={(target, current) => restore(target, current.id, current)}
            onClose={closeHistory}
            isAppShortcut={isChatVisualAppShortcut}
          />
        </Show>
      }
      player={
        <Show when={props.server}>
          {(server) => (
            <GamePlayPanel
              projectId={id}
              revision={revision()}
              previewOpen={stageOpen()}
              downloading={props.downloading}
              building={props.building}
              problem={props.problem}
              active={props.active}
              name={title()}
              serverId={server().id}
              serverKind={server().kind}
              gameWindow={port.gameWindow}
              runtime={props.runtime}
              messages={messages.messages()}
              loaded={!!messages.page()}
              working={making()}
              started={messages.started()}
              onTesting={setTesting}
              onGameFound={props.onGameFound}
              playRequested={props.active && draft.state.play?.id === id ? draft.state.play : undefined}
              onPlayRequested={draft.finishPlayRequest}
              canSend={canSend()}
              onAsk={(request) => void ask(request)}
              onBuild={buildAction()}
            />
          )}
        </Show>
      }
    />
  );
}
