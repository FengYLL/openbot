import type { DraftAttachment } from "@openbot/contracts/ipc";
import type { ComposerUploadFile } from "@openbot/ui/features/conversation/ComposerAttachmentRow";
import { composerFilePreview } from "@openbot/ui/features/conversation/composer-file-preview";
import type { StudioFileControls } from "@openbot/ui/features/game-studio/StudioFiles";
import { currentText } from "@openbot/ui/text";
import { createSignal, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import { type ConversationRuntime, discardDraft } from "../conversation/conversation-runtime";
import { importPastedFiles } from "../conversation/stores/composer-actions";

type FileHost = Pick<ConversationRuntime["agent"], "importAttachmentData" | "discardDraftAttachment">;

const NEW_GAME = "new";

function without<T>(lists: Record<string, readonly T[]>, key: string, keep: (item: T) => boolean) {
  const rest = (lists[key] ?? []).filter(keep);
  const next = { ...lists };
  if (rest.length) next[key] = rest;
  else delete next[key];
  return next;
}

export function createStudioFiles(serverId: string | undefined) {
  const [attached, setAttached] = createSignal<Record<string, readonly DraftAttachment[]>>({});
  const [uploads, setUploads] = createSignal<Record<string, readonly ComposerUploadFile[]>>({});
  let queue = Promise.resolve();
  const keyOf = (id: string | null) => id ?? NEW_GAME;
  const files = (id: string | null) => attached()[keyOf(id)] ?? [];
  const adding = (id: string | null) => uploads()[keyOf(id)] ?? [];
  const isLive = (key: string, uploadId: string) =>
    untrack(uploads)[key]?.some((upload) => upload.uploadId === uploadId) ?? false;
  const endUpload = (key: string, uploadId: string) =>
    setUploads((lists) => without(lists, key, (upload) => upload.uploadId !== uploadId));

  function discard(host: FileHost, dropped: readonly DraftAttachment[]) {
    for (const file of dropped) discardDraft(host, file.id, serverId);
  }

  async function upload(host: FileHost, key: string, uploadId: string, chosen: readonly File[]) {
    if (!isLive(key, uploadId)) return;
    try {
      const added = await importPastedFiles(
        chosen,
        () => untrack(attached)[key]?.length ?? 0,
        (data) => host.importAttachmentData(data, serverId),
      );
      if (isLive(key, uploadId)) setAttached((lists) => ({ ...lists, [key]: [...(lists[key] ?? []), ...added] }));
      else discard(host, added);
    } catch (error) {
      if (isLive(key, uploadId)) {
        const { t, errorMessage } = currentText();
        actionToast.error(errorMessage(error, t("app.gameStudio.addFilesFailed")));
      }
    } finally {
      endUpload(key, uploadId);
    }
  }

  function add(id: string | null, host: FileHost, chosen: readonly File[]) {
    if (!chosen.length) return;
    const key = keyOf(id);
    const uploadId = crypto.randomUUID();
    const pending = chosen.map((file, index) => ({
      key: `${uploadId}:${index}`,
      uploadId,
      name: file.name,
      preview: composerFilePreview(file),
      size: file.size,
      sent: null,
      error: null,
    }));
    setUploads((lists) => ({ ...lists, [key]: [...(lists[key] ?? []), ...pending] }));
    queue = queue.then(() => upload(host, key, uploadId, chosen));
  }

  function clear(id: string | null, sent: readonly string[]) {
    setAttached((lists) => without(lists, keyOf(id), (file) => !sent.includes(file.id)));
  }

  function forget(id: string, host: FileHost) {
    const dropped = untrack(() => files(id));
    clear(
      id,
      dropped.map((file) => file.id),
    );
    setUploads((lists) => without(lists, id, () => false));
    discard(host, dropped);
  }

  function controls(id: string | null, host: FileHost): StudioFileControls {
    return {
      get attached() {
        return files(id);
      },
      get uploads() {
        return adding(id);
      },
      onAdd: (chosen) => add(id, host, chosen),
      onRemove(file) {
        clear(id, [file.id]);
        discard(host, [file]);
      },
      onCancel: (uploadId) => endUpload(keyOf(id), uploadId),
    };
  }

  return {
    files,
    adding: (id: string | null) => adding(id).length > 0,
    held: (id: string | null) => files(id).length + adding(id).length > 0,
    clear,
    forget,
    controls,
  };
}
