import type { StudioStarterApp } from "@openbot/contracts/game-studio";
import type { CreateAgentInput } from "@openbot/contracts/ipc";
import type { CreationModelChoice } from "@openbot/ui/features/agents/agent-creation-model";
import type { StudioChatSize } from "@openbot/ui/features/game-studio/StudioProjectView";
import { createEffect, createMemo, createRoot, createStore, getOwner, runWithOwner, untrack } from "solid-js";
import { createStudioFiles } from "./studio-files";
import { readStudioSelection, studioSelectionKey, writeStudioSelection } from "./studio-projects-storage";

export interface StudioModelChoice extends CreationModelChoice {
  fastMode?: boolean | undefined;
  ultrafast?: boolean | undefined;
}

export function sameFiles(first: readonly string[] = [], second: readonly string[] = []) {
  return first.length === second.length && first.every((id, index) => id === second[index]);
}

function createGameStudioDraft(serverId: string | undefined, accountId: string | undefined) {
  const key = studioSelectionKey(serverId, accountId);
  const files = createStudioFiles(serverId);
  const [state, setState] = createStore<{
    projectId: string | null;
    drafts: Record<string, string>;
    hiddenPreviews: Record<string, boolean>;
    chatSizes: Record<string, StudioChatSize>;
    typed: string;
    starters: Record<string, StudioStarterApp>;
    play: { id: string; inPage: boolean } | null;
    model: StudioModelChoice | undefined;
    sending: boolean;
  }>({
    projectId: readStudioSelection(key),
    drafts: {},
    hiddenPreviews: {},
    chatSizes: {},
    typed: "",
    starters: {},
    play: null,
    model: undefined,
    sending: false,
  });
  if (key) {
    createEffect(
      () => state.projectId,
      (projectId) => {
        writeStudioSelection(key, projectId);
      },
      { defer: true },
    );
  }
  function selectProject(id: string | null) {
    setState((draft) => {
      draft.projectId = id;
      draft.play = null;
    });
  }
  function playProject(id: string) {
    selectProject(id);
    setState((draft) => {
      delete draft.hiddenPreviews[id];
      draft.play = { id, inPage: false };
    });
  }
  function finishPlayRequest() {
    setState((draft) => {
      draft.play = null;
    });
  }
  function forgetProject(id: string) {
    setState((draft) => {
      if (draft.projectId === id) draft.projectId = null;
      delete draft.drafts[id];
      delete draft.hiddenPreviews[id];
      delete draft.chatSizes[id];
      delete draft.starters[id];
    });
  }
  const previewOpen = (id = state.projectId) => !id || !state.hiddenPreviews[id];
  function togglePreview() {
    setState((draft) => {
      const id = draft.projectId;
      if (!id) return;
      if (draft.hiddenPreviews[id]) delete draft.hiddenPreviews[id];
      else draft.hiddenPreviews[id] = true;
    });
  }
  function resizeChat(id: string, dimension: keyof StudioChatSize, pixels: number | undefined) {
    setState((draft) => {
      if (draft.chatSizes[id]?.[dimension] === pixels) return;
      const next = { ...draft.chatSizes[id] };
      if (pixels === undefined) delete next[dimension];
      else next[dimension] = pixels;
      draft.chatSizes[id] = next;
    });
  }
  function changeProjectDraft(id: string, value: string) {
    setState((draft) => {
      if (value) draft.drafts[id] = value;
      else delete draft.drafts[id];
    });
  }
  let request: CreateAgentInput | undefined;
  function selectModel(model: StudioModelChoice) {
    setState((draft) => {
      draft.model = model;
    });
  }
  function change(text: string) {
    setState((draft) => {
      draft.typed = text;
    });
  }
  function begin(input: CreateAgentInput) {
    setState((draft) => {
      draft.sending = true;
    });
    if (
      request?.initialMessage === input.initialMessage &&
      request.provider === input.provider &&
      request.model === input.model &&
      request.reasoningEffort === input.reasoningEffort &&
      request.fastMode === input.fastMode &&
      request.ultrafast === input.ultrafast &&
      request.starter?.app === input.starter?.app &&
      request.starter?.language === input.starter?.language &&
      sameFiles(request.attachmentDraftIds, input.attachmentDraftIds)
    )
      return request;
    request = input;
    return request;
  }
  function finish(createdId: string | undefined) {
    const starter = request?.starter?.app;
    if (createdId) {
      files.clear(null, request?.attachmentDraftIds ?? []);
      request = undefined;
    }
    setState((draft) => {
      if (createdId) {
        if (draft.projectId === null) draft.projectId = createdId;
        if (starter) {
          draft.starters[createdId] = starter;
          if (draft.projectId === createdId) draft.play = { id: createdId, inPage: true };
        } else draft.typed = "";
      }
      draft.sending = false;
    });
  }
  return {
    serverId,
    state,
    files,
    change,
    selectModel,
    begin,
    finish,
    selectProject,
    playProject,
    finishPlayRequest,
    forgetProject,
    previewOpen,
    togglePreview,
    resizeChat,
    changeProjectDraft,
  };
}

export type GameStudioDraft = ReturnType<typeof createGameStudioDraft>;

export function createGameStudioDrafts(
  serverId: () => string | undefined,
  accountId: () => string | undefined,
): () => GameStudioDraft {
  const owner = getOwner();
  const kept = new Map<string, { draft: GameStudioDraft; dispose: () => void }>();
  let keptAccount: string | undefined;
  return createMemo(() => {
    const server = serverId();
    const account = accountId();
    if (account !== keptAccount) {
      for (const { dispose } of kept.values()) dispose();
      kept.clear();
      keptAccount = account;
    }
    const key = server ?? "";
    const current = kept.get(key);
    if (current) return current.draft;
    const entry = runWithOwner(owner, () =>
      createRoot((dispose) => ({ draft: untrack(() => createGameStudioDraft(server, account)), dispose })),
    );
    kept.set(key, entry);
    return entry.draft;
  });
}
