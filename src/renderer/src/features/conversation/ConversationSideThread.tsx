import { canPreviewAttachment, LOCAL_SERVER_ID } from "@openbot/contracts/ipc";
import type { AppTextKey } from "@openbot/i18n";
import { classifyFailure } from "@openbot/telemetry";
import { Input } from "@openbot/ui";
import type { AgentMessage, AgentProfile } from "@openbot/ui/data";
import { CardAgent } from "@openbot/ui/features/conversation/CardAgent";
import { contextUsageView } from "@openbot/ui/features/conversation/ContextUsage";
import { AgentThreadView } from "@openbot/ui/features/conversation/threads/AgentThreadView";
import type { AgentThreadBranchSource } from "@openbot/ui/features/conversation/threads/BranchDivider";
import { TaskAnswerCard } from "@openbot/ui/features/tasks/TaskPanel";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createProjection, createSignal, onSettled, Show, untrack } from "solid-js";
import { useShowAcpNotes } from "../../acp-notes-preference";
import { actionToast } from "../../action-toast";
import { useShowAgentSteps } from "../../agent-steps-preference";
import { toAgentMessages } from "../../app-message-projection";
import { teammateThreadResults, threadAwaitingReplies, withThreadResults } from "../../awaiting-replies";
import { useChatBubbleStyle } from "../../chat-bubble-style-preference";
import { useCompactMessageActions } from "../../compact-message-actions-preference";
import { usePlatform } from "../../platform";
import { deviceQuoteShortcut } from "../../send-shortcut-preference";
import { remoteAgentError } from "../agents/agent-error-text";
import { useRemoteChatContent } from "../servers/remote-chat-content";
import { useThreadVisualReplyCard } from "./ChatVisualReply";
import { answerShownApproval, useCardPaymentApproval } from "./card-payment-approval";
import { shownVisualReply } from "./chat-visual-url";
import { latestVisibleAgentMessageId } from "./conversation-read-state";
import { conversationRuntime } from "./conversation-runtime";
import { useConversationViewScope } from "./conversation-scope";
import type { ConversationThreads, SideThread } from "./conversation-types";
import { useThreadDashboardPageCard } from "./DashboardPageChatCard";
import { splitDroppedItems } from "./dropped-files";
import { useThreadMarketplaceSuggestionCard } from "./MarketplaceSuggestionChatCard";
import { useThreadMcpSignInCard } from "./McpSignInChatCard";
import { useMessageBackdropAction } from "./message-backdrop";
import { useThreadNearPaymentCard } from "./NearPaymentThreadCard";
import { classicThreadRows, naturalThreadRows } from "./narration-rows";
import { nearWalletApi, useNearPaymentApproval } from "./near-payment-approval";
import { createPlacedPages } from "./placed-pages";
import { threadReadingPlaces } from "./reading-places";
import { useThreadSettingLinkCard } from "./SettingLinkChatCard";
import { composerUploadFiles } from "./stores/attachment-upload-store";
import { createThreadQuestionCard } from "./ThreadQuestionCard";
import { linesUntilTrace } from "./turn-step-lines";
import { createTurnSteps } from "./turn-steps";
import { createTurnStreamHold } from "./turn-stream-hold";
import { useTurnTrace } from "./turn-trace";
import { useThreadUsageReadingCard } from "./UsageReadingChatCard";

export interface SideThreadTeammate {
  agent: AgentProfile | undefined;
  threads: ConversationThreads | undefined;
  onOpenChat: () => void;
}

export function ConversationSideThread(props: {
  threadId: string;
  teammate?: SideThreadTeammate | undefined;
  resizer: JSX.Element;
}) {
  const {
    props: view,
    openExternalMessageUrl,
    openFileFromThread,
    previewAttachment,
    attachmentAction,
    attachmentDownloads,
    imageCopies,
    openThreadFile,
    installedSkills,
    installedSkillsLoadFailed,
    mcpServers,
    taggableBrowserTabs,
    taggableThreads,
    openTaggedReference,
    threadComposer,
    threadUploads,
    threadUploadFailed,
    removeUpload,
    retryUpload,
    threadQueue,
    threadVoice,
    threadVoiceCall,
    besideFocusRequest,
    movePanelThreadToChat,
    copyMessage,
    copiedMessageId,
    branchThread,
    messagePins,
    changeMarkerActions,
    openWaitingAgent,
    shownSubagentId,
    toggleSubagentPanel,
    typedPromptAnswersOf,
  } = useConversationViewScope();
  const remoteChatContent = useRemoteChatContent();
  const backdropAction = useMessageBackdropAction(conversationRuntime(view));
  const agent = () => (props.teammate ? props.teammate.agent : (view.agent ?? thread()?.agent));
  const threads = () => (props.teammate ? props.teammate.threads : view.threads);
  const forOwnThread = <Value,>(value: () => Value): Value | undefined => (props.teammate ? undefined : value());
  const panelId = untrack(() => (props.teammate ? "teammate-thread-panel" : "side-thread-panel"));
  const threadBackgroundWorkSince = (taskId: string | undefined) =>
    props.teammate || taskId === undefined ? undefined : view.backgroundWorkSince?.(taskId);
  const { t, errorMessage } = useText();
  const { card: nearPaymentCard } = useNearPaymentApproval(() => nearWalletApi(view.server, view.runtime));
  const { card: cardPaymentCard } = useCardPaymentApproval(
    () => view.server,
    () => view.runtime,
  );
  const readingPlaces = createMemo(() => threadReadingPlaces(view.server?.id ?? LOCAL_SERVER_ID));
  const failureToast = (fallback: AppTextKey) => ({
    onError: (error: unknown) => {
      actionToast.error(errorMessage(error, t(fallback)), {
        report: { operation: "turn", source: "action", cause_code: classifyFailure(error) },
      });
    },
  });
  const thread = (): SideThread | undefined => threads()?.side.thread(props.threadId);
  const item = () =>
    (props.teammate ? threads()?.header.threads : threads()?.side.tabs)?.find((tab) => tab.id === props.threadId);
  const awaiting = createMemo(() => threadAwaitingReplies(thread()?.task, view.agents, view.agentWaits, view.queue));
  const threadResults = createMemo(() => {
    const leadId = view.agent?.id;
    return props.teammate && leadId ? teammateThreadResults(props.threadId, leadId, view.messages, view.queue) : [];
  });
  const openedResult = (message: AgentMessage): AgentMessage => {
    const marker = message.actionMarker;
    if (marker?.kind !== "agent-message" || marker.direction !== "outgoing") return message;
    return { ...message, actionMarker: { ...marker, expanded: true } };
  };
  const convertedMessages = createMemo(() => {
    const rows = thread()?.channel?.rows;
    if (rows) return rows.filter((message) => message.questionPrompt?.resolution !== null);
    const messages = thread()?.conversation?.messages.filter((message) => message.questionPrompt?.resolution !== null);
    if (!messages) return [];
    const results = threadResults();
    if (results.length === 0) return toAgentMessages(messages, agent()?.id);
    const unloaded = {
      older: thread()?.olderMessages !== undefined,
      newer: thread()?.newerMessages !== undefined,
    };
    return toAgentMessages(withThreadResults(messages, results, unloaded), agent()?.id).map(openedResult);
  });
  const messages = createProjection<AgentMessage[]>(() => convertedMessages(), [], { key: "id" });
  const streamHeld = createTurnStreamHold(() => thread()?.task.activeTurnId);
  const showAcpNotes = useShowAcpNotes();
  const shownMessages = createMemo(() =>
    view.responseStyle === "natural"
      ? naturalThreadRows(messages, agent()?.provider, streamHeld, showAcpNotes())
      : classicThreadRows(messages, agent()?.provider),
  );
  const placedPages = createPlacedPages(
    shownMessages,
    untrack(() => conversationRuntime(view).visualPage),
  );
  const stepLines = createMemo(() => linesUntilTrace(view.turnStepLines, messages, thread()?.task.activeTurnId));
  const turnSteps = createTurnSteps({
    messages: () => messages,
    lines: stepLines,
    pagePlaced: (messageId) => placedPages().replyByPage.has(messageId),
    drawnAsPage: (message) => shownVisualReply(message, conversationRuntime(view).visualPage) !== null,
    activeTurnId: () => thread()?.task.activeTurnId,
    shownRows: shownMessages,
  });
  const turnTrace = useTurnTrace({
    turnSteps,
    agentName: () => agent()?.name,
    agents: () => view.agents,
  });
  const showAgentSteps = useShowAgentSteps();
  const compactMessageActions = useCompactMessageActions();
  const bubbleStyle = useChatBubbleStyle();
  const { appFocused } = usePlatform();
  createEffect(
    () => ({
      messageId: !appFocused() ? null : thread()?.channel ? messages.at(-1)?.id : latestVisibleAgentMessageId(messages),
      read: thread()?.onRead,
    }),
    ({ messageId, read }) => {
      if (messageId && read) read(messageId);
    },
  );
  const fromThread = (open: () => void) => openFileFromThread(props.threadId, open);
  const draftKey = () => threadComposer.sideDraftKey(props.threadId);
  const shownAt = untrack(besideFocusRequest).nonce;
  const focusRequest = () => {
    const request = besideFocusRequest();
    return request.draftKey === draftKey() && request.nonce > shownAt ? request.nonce : undefined;
  };
  const rowImages = () => {
    const key = draftKey();
    return key ? threadComposer.rowImages(key) : [];
  };
  const draft = () => {
    const key = draftKey();
    return key ? threadComposer.draft(key) : undefined;
  };
  function attachFiles(files: File[]): void {
    if (!files.length) return;
    const end = (draft()?.text ?? "").length;
    void threadComposer.pasteFiles(files, { start: end, end }, draftKey());
  }
  const [panel, setPanel] = createSignal<HTMLElement>();
  const [picker, setPicker] = createSignal<HTMLInputElement>();
  const openPicker = () => {
    const input = picker();
    if (!input) return;
    input.value = "";
    input.click();
  };
  onSettled(() => {
    const conversation = panel()?.closest<HTMLElement>(".conversation-panel");
    if (!conversation) return;
    const takeDrop = (event: DragEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(`#${panelId}, ${SIDE_DROP_TARGETS}`)) return;
      const rect = panel()?.getBoundingClientRect();
      if (!rect || event.clientX < rect.left || event.clientX > rect.right) return;
      if (event.clientY < rect.top || event.clientY > rect.bottom) return;
      const { files, folderNames } = splitDroppedItems(event.dataTransfer);
      if (!files.length) return;
      event.preventDefault();
      event.stopPropagation();
      if (folderNames.length > 0)
        actionToast.warning(t("composer.error.folderNotAttached", { name: folderNames.join(", ") }));
      attachFiles(files);
    };
    conversation.addEventListener("drop", takeDrop, { capture: true });
    return () => conversation.removeEventListener("drop", takeDrop, { capture: true });
  });
  function sendSide(side: SideThread, text: string): Promise<boolean> {
    const key = draftKey();
    if (!key) return Promise.resolve(false);
    return threadQueue.editOf(side.task.id)
      ? threadComposer.afterUploads(key, () => threadQueue.save(key))
      : threadComposer.send(side, text, key);
  }
  const queueTeammate = () => {
    const shownAgent = props.teammate?.agent;
    const shownThreads = props.teammate?.threads;
    return shownAgent && shownThreads ? { agent: shownAgent, threads: shownThreads } : undefined;
  };
  const waitsForAnswer = () => {
    const status = item()?.status;
    return status?.kind === "waiting" && status.reason !== "approval";
  };
  const openInChat = () => {
    if (props.teammate) props.teammate.onOpenChat();
    else movePanelThreadToChat(props.threadId);
  };
  const answerCard = () =>
    waitsForAnswer() ? (
      <CardAgent agent={agent()}>
        <TaskAnswerCard agentName={agent()?.name ?? ""} onAnswer={openInChat} />
      </CardAgent>
    ) : undefined;
  const mcpSignInCard = useThreadMcpSignInCard((body) => thread()?.onSend(body, [], null) ?? Promise.resolve(false));
  const marketplaceCard = useThreadMarketplaceSuggestionCard();
  const settingLinkCard = useThreadSettingLinkCard();
  const usageReadingCard = useThreadUsageReadingCard();
  const dashboardPageCard = useThreadDashboardPageCard();
  const paymentRecordCard = useThreadNearPaymentCard();
  const visualReplyCard = useThreadVisualReplyCard(draftKey, undefined, () => props.threadId);
  const questionCard = createThreadQuestionCard({
    agents: () => view.agents,
    threads: () => threads(),
    onSelectAgent: (agentId) => view.onSelectAgent(agentId),
    onOpenLink: (url) => void openExternalMessageUrl(url, { fromThread: true }),
    typedAnswers: typedPromptAnswersOf,
  });
  const branch = () => {
    if (props.teammate || !threads()?.onBranch) return undefined;
    return (messageId: string) => void branchThread(props.threadId, messageId);
  };
  const threadPins = (taskId: string) => {
    if (props.teammate || !messagePins.available()) return undefined;
    return {
      isPinned: (messageId: string) => messagePins.isPinned(taskId, messageId),
      onToggle: (messageId: string, pinned: boolean) => messagePins.set(taskId, messageId, pinned),
    };
  };
  const deleteMessage = () => {
    const remove = threads()?.onDeleteMessage;
    const taskId = thread()?.task.id;
    if (!remove || !taskId) return undefined;
    return (messageId: string) => remove(taskId, messageId);
  };
  const canDeleteMessage = () => {
    const allowed = view.canDeleteMessage;
    return allowed && ((message: AgentMessage) => allowed(message, agent()?.id));
  };
  const reply = () => {
    if (!threads()?.acceptsReplies) return undefined;
    return (message: AgentMessage) => threadComposer.setReply(draftKey(), message.id);
  };
  const replyTo = () => {
    const id = threads()?.acceptsReplies ? draft()?.replyToMessageId : null;
    return id ? messages.find((message) => message.id === id) : undefined;
  };
  const selectionActions = (side: SideThread) => ({
    onSend: (messageId: string, body: string) => {
      const stored = side.conversation?.messages.some((message) => message.id === messageId);
      return side.onSend(body, [], stored && threads()?.acceptsReplies ? messageId : null);
    },
    quoteShortcut: deviceQuoteShortcut(view.platform),
  });
  const branchSource = (side: SideThread, agentName: string): AgentThreadBranchSource | undefined => {
    const source = forOwnThread(() => threads()?.branchSource(side.task));
    if (!source) return undefined;
    return {
      throughMessageId: source.throughMessageId,
      label: source.deleted ? null : (source.title ?? agentName),
      onOpen: source.onOpen,
    };
  };
  const channelChat = (side: SideThread) => {
    const { channel } = side;
    if (!channel) return undefined;
    return {
      name: channel.name,
      member: (message: AgentMessage) =>
        message.author === "you" && !channel.ownMessage(message) ? message.senderMember : undefined,
    };
  };
  const shown = () => {
    const shownAgent = agent();
    const current = thread();
    return shownAgent && current ? { agent: shownAgent, thread: current } : undefined;
  };
  return (
    <aside
      ref={setPanel}
      id={panelId}
      class="browser-panel side-thread-panel"
      aria-label={t("conversation.threads.view.label", { title: item()?.title ?? thread()?.task.title ?? "" })}
    >
      {props.resizer}
      <Input
        ref={setPicker}
        type="file"
        multiple
        hidden
        tabindex={-1}
        onChange={(event) => attachFiles(Array.from(event.currentTarget.files ?? []))}
      />
      <Show when={shown()}>
        {(current) => (
          <AgentThreadView
            readOnly={threads()?.readOnly}
            routineTasks={threads()?.tasks}
            loadThreadMessage={threads()?.loadThreadMessage}
            task={current().thread.task}
            readingPlaces={readingPlaces()}
            failureText={view.server && view.server.kind !== "local" ? remoteAgentError : undefined}
            limit={threads()?.limit ?? 1}
            agent={current().agent}
            channel={channelChat(current().thread)}
            agents={view.agents}
            messages={shownMessages()}
            placedPages={placedPages()}
            skills={forOwnThread(installedSkills)}
            skillsLoadFailed={forOwnThread(installedSkillsLoadFailed)}
            mcpServers={mcpServers()}
            browserTabs={forOwnThread(taggableBrowserTabs)}
            threads={forOwnThread(taggableThreads)}
            onOpenTag={openTaggedReference}
            draft={draft()?.text ?? ""}
            draftAttachments={draft()?.attachments}
            rowAttachments={rowImages()}
            pendingImages={threadComposer.pendingImages(draftKey())}
            uploads={composerUploadFiles(threadUploads(draftKey()))}
            uploadFailed={threadUploadFailed(draftKey())}
            onRemoveUpload={removeUpload}
            onRetryUpload={retryUpload}
            onRemoveAttachment={(attachment) => threadComposer.removeAttachment(draftKey(), attachment.id)}
            onPasteFiles={(files, selection, text) => threadComposer.pasteFiles(files, selection, draftKey(), text)}
            onDraftChange={(text) => threadComposer.setText(draftKey(), text)}
            onOpenDraftAttachment={(attachment) =>
              fromThread(() =>
                canPreviewAttachment(attachment)
                  ? void previewAttachment(attachment)
                  : attachmentAction(attachment, "open"),
              )
            }
            onAttachFiles={threads()?.acceptsFiles ? openPicker : undefined}
            voice={threadVoice(draftKey())}
            voiceCall={forOwnThread(() => threadVoiceCall(props.threadId))}
            focusRequest={focusRequest()}
            mediaSource={view.runtime?.attachmentMedia}
            imageCopies={imageCopies()}
            downloads={attachmentDownloads}
            onSend={(text) => sendSide(current().thread, text)}
            onStop={() => current().thread.onStop()}
            onOpenLink={(url) => void openExternalMessageUrl(url, { fromThread: true })}
            mailLinks
            onOpenFile={(kind, agentId, path, asWritten, cutPath) =>
              fromThread(() => openThreadFile(kind, agentId, path, asWritten, cutPath))
            }
            onSelectAgent={view.onSelectAgent}
            onOpenWaitingAgent={openWaitingAgent}
            onOpenWaitingChannel={view.onOpenChannel}
            changeMarkerActions={forOwnThread(() => changeMarkerActions)}
            onPreview={(attachment) => fromThread(() => void previewAttachment(attachment))}
            onAttachmentAction={(attachment, action) => fromThread(() => attachmentAction(attachment, action))}
            remoteContent={remoteChatContent.enabled(view.server?.id ?? LOCAL_SERVER_ID)}
            backdropAction={backdropAction}
            approval={current().thread.approval}
            media={view.mediaApproval}
            onRespondApproval={(decision) =>
              current().thread.onRespondApproval(decision, failureToast("prompt.approval.answerFailed"))
            }
            approvalCard={(approval) => {
              const accept = () =>
                answerShownApproval(approval, current().thread.approval, () =>
                  current().thread.onRespondApproval("accept", failureToast("prompt.approval.answerFailed")),
                );
              const decline = () =>
                current().thread.onRespondApproval("decline", failureToast("prompt.approval.answerFailed"));
              return nearPaymentCard(approval, accept, decline) ?? cardPaymentCard(approval, accept, decline);
            }}
            context={contextUsageView(current().thread.contextState)}
            onCompactContext={current().thread.onCompactContext}
            waitsForAnswer={waitsForAnswer()}
            attention={answerCard()}
            messageCard={(message, quote) =>
              visualReplyCard(message, quote) ??
              mcpSignInCard(message) ??
              marketplaceCard(message) ??
              forOwnThread(() => settingLinkCard(message)) ??
              usageReadingCard(message) ??
              dashboardPageCard(message) ??
              paymentRecordCard(message) ??
              questionCard(message)
            }
            olderMessages={current().thread.olderMessages}
            newerMessages={current().thread.newerMessages}
            focusMessage={current().thread.focusMessage}
            stepsAbove={turnSteps.stepsAbove}
            factsAbove={turnSteps.factsAbove}
            traceAbove={turnTrace}
            activeSteps={turnSteps.activeSteps()}
            latestStepInChat={turnSteps.latestStepInChat()}
            backgroundWorkSince={threadBackgroundWorkSince(current().thread.task?.id)}
            stepsOpenByDefault={showAgentSteps()}
            onCopyMessage={(message) => void copyMessage(message)}
            copiedMessageId={copiedMessageId()}
            compactMessageActions={compactMessageActions()}
            bubbleStyle={bubbleStyle()}
            responseStyle={view.responseStyle}
            onBranch={branch()}
            onDeleteMessage={deleteMessage()}
            messagePins={threadPins(current().thread.task.id)}
            canDeleteMessage={canDeleteMessage()}
            branchSource={branchSource(current().thread, current().agent.name)}
            onReply={reply()}
            replyTo={replyTo()}
            onCancelReply={() => threadComposer.setReply(draftKey(), null)}
            queue={threadQueue.view(current().thread.task, draftKey(), queueTeammate())}
            awaiting={awaiting()}
            selectionActions={selectionActions(current().thread)}
            subagents={forOwnThread(() => ({ selectedId: shownSubagentId(), onOpen: toggleSubagentPanel }))}
          />
        )}
      </Show>
    </aside>
  );
}

const SIDE_DROP_TARGETS = ".attachment-drop-overlay, .agent-folders-chat-drop";
