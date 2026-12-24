import { toast } from "@openbot/ui";
import type { AgentDockVoiceTarget } from "@openbot/ui/features/agent-dock/AgentDock";
import { createEffect } from "solid-js";
import { actionToast } from "../../action-toast";
import { composerVoice, createAgentDockVoice } from "../agent-dock/agent-dock-voice";
import type { ConversationRuntime } from "../conversation/conversation-runtime";

export function createStudioVoice(
  serverId: string,
  runtime: ConversationRuntime | undefined,
  target: Omit<AgentDockVoiceTarget, "showError" | "clearError" | "replaceError">,
  blocked: () => boolean,
  selected: () => boolean = () => true,
) {
  if (runtime && !runtime.dictation) return;
  const voice = createAgentDockVoice(() => serverId, runtime);
  createEffect(
    () => ({ active: voice.phase !== "idle", selected: selected() }),
    ({ active, selected }) => {
      if (!active) return;
      if (!selected) {
        voice.onCancel();
        return;
      }
      const cancel = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
        event.preventDefault();
        voice.onCancel();
        target.focus();
      };
      window.addEventListener("keydown", cancel, true);
      return () => window.removeEventListener("keydown", cancel, true);
    },
  );
  let shown: { text: string; id: string | number } | undefined;
  const clearError = () => {
    if (shown) toast.dismiss(shown.id);
    shown = undefined;
  };
  const showError = (text: string) => {
    clearError();
    shown = { text, id: actionToast.error(text) };
  };
  const replaceError = (previous: string | null, next: string | null) => {
    if ((shown?.text ?? null) !== previous) return;
    if (next) showError(next);
    else clearError();
  };
  return composerVoice(voice, () => ({ ...target, showError, clearError, replaceError }), blocked);
}
