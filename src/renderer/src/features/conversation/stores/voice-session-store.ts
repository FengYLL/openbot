import { createEffect, createRoot, createSignal, getOwner, runWithOwner } from "solid-js";
import type { createCodexLiveConversation } from "./codex-live-conversation-store";
import type { createGeminiLiveConversation } from "./gemini-live-conversation-store";
import type { createVoiceConversation } from "./voice-conversation-store";

export type VoiceConversationKind = "transcribed" | "codex-live" | "gemini-live";
type VoiceConversation =
  | ReturnType<typeof createCodexLiveConversation>
  | ReturnType<typeof createGeminiLiveConversation>
  | ReturnType<typeof createVoiceConversation>;

export interface VoiceChat {
  readonly agentId: string;
  readonly taskId: string | null;
}

interface VoiceSession {
  readonly chat: VoiceChat;
  readonly kind: VoiceConversationKind;
  readonly conversation: VoiceConversation;
  readonly dispose: () => void;
}

function sameChat(first: VoiceChat | null | undefined, second: VoiceChat): boolean {
  return first?.agentId === second.agentId && first.taskId === second.taskId;
}

export function createVoiceSessions() {
  const owner = getOwner();
  let session: VoiceSession | undefined;
  const [activeChat, setActiveChat] = createSignal<VoiceChat | null>(null);
  const [ownVoiceChat, setOwnVoiceChat] = createSignal<VoiceChat | null>(null);
  let carriedMute = false;

  function end(ended: VoiceSession | undefined = session): void {
    if (!ended || ended !== session) return;
    session = undefined;
    ended.dispose();
  }

  return {
    active(chat: VoiceChat): boolean {
      return sameChat(activeChat(), chat);
    },
    start(chat: VoiceChat): void {
      if (sameChat(activeChat(), chat)) return;
      if (!sameChat(session?.chat, chat)) end();
      setOwnVoiceChat(null);
      carriedMute = false;
      setActiveChat(chat);
    },
    stop(chat: VoiceChat): void {
      if (!sameChat(activeChat(), chat)) return;
      setOwnVoiceChat(null);
      carriedMute = false;
      setActiveChat(null);
      if (sameChat(session?.chat, chat)) end();
    },
    ownVoice(chat: VoiceChat): boolean {
      return sameChat(ownVoiceChat(), chat);
    },
    switchToOwnVoice(chat: VoiceChat, muted: boolean): void {
      if (!sameChat(activeChat(), chat)) return;
      carriedMute = muted;
      setOwnVoiceChat(chat);
    },
    running(chat: VoiceChat): VoiceConversationKind | null {
      return session && sameChat(session.chat, chat) ? session.kind : null;
    },
    open(
      chat: VoiceChat,
      kind: VoiceConversationKind,
      create: (startMuted: boolean) => VoiceConversation,
    ): VoiceConversation {
      if (session && sameChat(session.chat, chat) && session.kind === kind) return session.conversation;
      end();
      const startMuted = carriedMute;
      carriedMute = false;
      const next = runWithOwner(owner, () =>
        createRoot((dispose): VoiceSession => {
          const opened: VoiceSession = { chat, kind, conversation: create(startMuted), dispose };
          createEffect(
            () => sameChat(activeChat(), chat),
            (on) => {
              if (!on) queueMicrotask(() => end(opened));
            },
          );
          return opened;
        }),
      );
      session = next;
      return next.conversation;
    },
    activeChat,
    release(): void {
      end();
    },
  };
}
