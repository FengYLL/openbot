import type { AttachmentSummary, ConversationPage, ConversationSubagent } from "@openbot/contracts/ipc";
import { withWholePromptText } from "@openbot/team-client/runtime-attention";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import { findPromptMessage, toAgentMessages } from "../../app-message-projection";
import { suggestionForLatestTurn } from "../conversation/prompt-suggestions";
import { sameFiles } from "./game-studio-draft";
import type { StudioProjectPort } from "./studio-project-port";

interface StudioRequest {
  text: string;
  files: readonly AttachmentSummary[];
}

interface PendingRequest extends StudioRequest {
  before: ReadonlySet<string>;
}

export type StudioMessagesPort = Pick<
  StudioProjectPort,
  "read" | "markRead" | "send" | "stop" | "subscribe" | "prompt" | "approval" | "suggestion"
>;

const isRunning = (helper: ConversationSubagent) => helper.status === "running";

export function createStudioMessages(id: string, port: StudioMessagesPort, online: () => boolean) {
  const { t, errorMessage } = useText();
  const [page, setPage] = createSignal<ConversationPage>();
  const [failed, setFailed] = createSignal(false);
  const [loadingOlder, setLoadingOlder] = createSignal(false);
  const [pending, setPending] = createSignal<PendingRequest>();
  const [sending, setSending] = createSignal(false);
  const [stopping, setStopping] = createSignal(false);
  const messages = createMemo(() => toAgentMessages(page()?.messages ?? [], id));
  const activeTurn = () => page()?.activeTurnId;
  const started = createMemo(() =>
    messages().some(
      (message) =>
        message.author === "agent" && message.kind !== "error" && !!message.turnId && message.turnId !== activeTurn(),
    ),
  );
  const requests = createMemo(() =>
    (page()?.messages ?? []).filter((message) => message.author === "user" && !message.routine),
  );
  const waiting = createMemo(() => requests().filter((message) => message.delivery?.status === "queued"));
  const queued = () => !activeTurn() && waiting().length > 0;
  const starting = createMemo(() => requests().some((message) => message.delivery?.status === "starting"));
  const helping = createMemo(() => messages().filter((message) => message.subagents?.some(isRunning)));
  const helpers = createMemo(() => helping().flatMap((message) => message.subagents ?? []));
  const stoppableTurn = () => activeTurn() ?? helping().at(-1)?.turnId;
  const working = () => sending() || stopping() || !!stoppableTurn() || queued() || starting();
  const thread = () => page()?.threadId ?? null;
  const prompt = createMemo(() => {
    const request = port.prompt(id, thread());
    if (!request) return;
    const saved = findPromptMessage(page()?.messages, request);
    return withWholePromptText(request, saved?.questionPrompt?.questions);
  });
  const approval = createMemo(() => port.approval(id, thread()));
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let read: Promise<void> | undefined;
  let dirty = false;
  let lastRead: string | undefined;
  let retry: { text: string; fileIds: string[]; operation: string } | undefined;

  function apply(next: ConversationPage) {
    if (disposed || !online() || next.agentId !== id) return;
    const current = page();
    if (current && current.threadId === next.threadId && next.revision < current.revision) return;
    setFailed(false);
    if (current && current.threadId === next.threadId && next.pageInfo.hasOlder) {
      const start = current.messages.findIndex((item) => item.id === next.messages[0]?.id);
      if (start > 0)
        next = {
          ...next,
          messages: [...current.messages.slice(0, start), ...next.messages],
          pageInfo: current.pageInfo,
        };
    }
    setPage(next);
    const latest = next.messages.at(-1);
    if (
      latest?.id &&
      !next.activeTurnId &&
      latest.id !== lastRead &&
      document.visibilityState === "visible" &&
      next.readState?.unreadCount
    ) {
      lastRead = latest.id;
      void port.markRead(id, latest.id).catch(() => {
        if (lastRead === latest.id) lastRead = undefined;
      });
    }
  }

  async function refresh() {
    if (disposed || !untrack(online)) return;
    if (read) {
      dirty = true;
      return read;
    }
    read = (async () => {
      do {
        dirty = false;
        try {
          const next = await port.read(id);
          if (next.agentId !== id) throw new Error(t("webClient.error.otherConversation"));
          apply(next);
        } catch {
          if (!disposed) setFailed(true);
        }
      } while (dirty && !disposed && online());
    })();
    try {
      await read;
    } finally {
      read = undefined;
    }
  }

  function schedule(delay: number) {
    if (timer !== undefined) {
      if (delay) return;
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = undefined;
      void refresh();
    }, delay);
  }
  onCleanup(() => {
    disposed = true;
  });
  createEffect(online, (ready) => {
    if (!ready) return;
    const unsubscribe = port.subscribe(
      (event) => {
        switch (event.type) {
          case "conversation-page":
            if (event.page.agentId === id) apply(event.page);
            break;
          case "conversation":
            if (event.snapshot.agentId === id) schedule(50);
            break;
          case "conversation-delta":
            if (event.agentId === id) schedule(450);
            break;
          case "turn-started":
          case "turn-completed":
          case "prompt":
          case "agent-input-resolved":
          case "conversation-invalidated":
            if (event.agentId === id) schedule(0);
            break;
        }
      },
      () => void refresh(),
    );
    const focus = () => schedule(0);
    window.addEventListener("focus", focus);
    schedule(0);
    return () => {
      clearTimeout(timer);
      timer = undefined;
      unsubscribe();
      window.removeEventListener("focus", focus);
    };
  });

  async function older() {
    const cursor = page()?.pageInfo.olderCursor;
    if (!cursor || loadingOlder() || !online()) return;
    setLoadingOlder(true);
    try {
      const earlier = await port.read(id, cursor);
      const current = page();
      if (
        disposed ||
        earlier.agentId !== id ||
        !current ||
        earlier.threadId !== current.threadId ||
        current.pageInfo.olderCursor !== cursor
      )
        return;
      const seen = new Set(current.messages.map((item) => item.id));
      const extra = earlier.messages.filter((item) => !seen.has(item.id));
      setPage({ ...current, pageInfo: earlier.pageInfo, messages: [...extra, ...current.messages] });
    } catch (error) {
      if (!disposed) actionToast.error(errorMessage(error, t("channel.error.loadOlder")));
    } finally {
      if (!disposed) setLoadingOlder(false);
    }
  }

  async function send(text: string, files: readonly AttachmentSummary[] = []) {
    if ((!text.trim() && !files.length) || disposed || !online() || sending() || !page()) return false;
    const fileIds = files.map((file) => file.id);
    const operation = retry?.text === text && sameFiles(retry.fileIds, fileIds) ? retry.operation : crypto.randomUUID();
    setPending({ text, files, before: new Set(page()?.messages.map((message) => message.id)) });
    setSending(true);
    try {
      await port.send(id, text, fileIds, operation);
      retry = undefined;
      if (!disposed) await refresh();
      return true;
    } catch (error) {
      retry = { text, fileIds, operation };
      if (!disposed) actionToast.error(errorMessage(error, t("chat.errorStatus.send")));
      return false;
    } finally {
      if (!disposed) {
        setSending(false);
        setPending(undefined);
      }
    }
  }
  async function stop() {
    const turnId = stoppableTurn();
    if (!turnId || stopping() || !online()) return;
    setStopping(true);
    try {
      await port.stop(id, turnId);
      await refresh();
    } catch (error) {
      if (!disposed) actionToast.error(errorMessage(error, t("app.errorStatus.stop")));
    } finally {
      if (!disposed) setStopping(false);
    }
  }
  const unsaved = createMemo<StudioRequest[]>(() => {
    const held = waiting().map((message) => ({ text: message.text, files: message.attachments ?? [] }));
    const request = pending();
    const saved = page()?.messages.some(
      (message) =>
        message.author === "user" && !request?.before.has(message.id) && message.text.trim() === request?.text.trim(),
    );
    return request && !saved ? [...held, request] : held;
  });
  return {
    page,
    failed,
    refresh,
    older,
    loadingOlder,
    messages,
    started,
    working,
    queued,
    sending,
    unsaved,
    send,
    stop,
    prompt,
    approval,
    suggestion: () => suggestionForLatestTurn(port.suggestion(id), messages()),
    helpers,
    canStop: () => !!stoppableTurn() && !stopping() && online(),
  };
}
