import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { AttachmentSummary, DraftAttachment } from "@openbot/contracts/ipc";
import { IconButton, Input, Paperclip } from "@openbot/ui";
import { createEffect, createMemo, createSignal, onSettled } from "solid-js";
import { useText } from "../../text";
import { type AttachmentMediaSource, thumbnailLimitFor } from "../conversation/AttachmentCards";
import { ComposerAttachmentRow, type ComposerUploadFile } from "../conversation/ComposerAttachmentRow";
import { carriesFiles } from "../conversation/file-drag";

export interface StudioFileControls {
  readonly attached: readonly DraftAttachment[];
  readonly uploads: readonly ComposerUploadFile[];
  onAdd: (files: File[]) => void;
  onRemove: (file: DraftAttachment) => void;
  onCancel: (uploadId: string) => void;
}

export function hasStudioFiles(files: StudioFileControls): boolean {
  return files.attached.length + files.uploads.length > 0;
}

export function StudioFileRow(props: { files: StudioFileControls; sending: boolean }) {
  return (
    <ComposerAttachmentRow
      attachments={props.files.attached}
      uploads={props.files.uploads}
      removeDisabled={props.sending}
      onRemove={props.files.onRemove}
      onRemoveUpload={props.files.onCancel}
    />
  );
}

export function StudioFileButton(props: { disabled: boolean; onAdd: (files: File[]) => void }) {
  const { t } = useText();
  let field: HTMLInputElement | undefined;
  return (
    <>
      <IconButton
        type="button"
        class="studio-attach"
        variant="ghost"
        label={t("app.gameStudio.addFiles")}
        disabled={props.disabled}
        onClick={() => field?.click()}
      >
        <Paperclip aria-hidden="true" />
      </IconButton>
      <Input
        ref={field}
        hidden
        type="file"
        multiple
        aria-label={t("app.gameStudio.addFiles")}
        onChange={(event) => {
          const chosen = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          props.onAdd(chosen);
        }}
      />
    </>
  );
}

export function createFileDrag() {
  const [dragging, setDragging] = createSignal(false);
  onSettled(() => {
    const enter = (event: DragEvent) => {
      if (carriesFiles(event)) setDragging(true);
    };
    const leave = (event: DragEvent) => {
      if (!event.relatedTarget) setDragging(false);
    };
    const end = () => setDragging(false);
    window.addEventListener("dragenter", enter, true);
    window.addEventListener("dragleave", leave, true);
    window.addEventListener("drop", end, true);
    return () => {
      window.removeEventListener("dragenter", enter, true);
      window.removeEventListener("dragleave", leave, true);
      window.removeEventListener("drop", end, true);
    };
  });
  return dragging;
}

const isFolder = (entry: FileSystemEntry): entry is FileSystemDirectoryEntry => entry.isDirectory;
const isFile = (entry: FileSystemEntry): entry is FileSystemFileEntry => entry.isFile;

async function filesIn(entry: FileSystemEntry, limit: number): Promise<File[]> {
  if (isFile(entry)) return [await new Promise<File>((resolve, reject) => entry.file(resolve, reject))];
  if (!isFolder(entry)) return [];
  const reader = entry.createReader();
  const found: File[] = [];
  while (found.length < limit) {
    const inside = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!inside.length) break;
    for (const child of inside) {
      if (found.length >= limit) break;
      if (!child.name.startsWith(".")) found.push(...(await filesIn(child, limit - found.length)));
    }
  }
  return found;
}

async function filesInFolders(entries: readonly FileSystemEntry[]): Promise<File[]> {
  const found: File[] = [];
  for (const entry of entries) found.push(...(await filesIn(entry, INPUT_LIMITS.attachments + 1 - found.length)));
  return found;
}

function addDropped(transfer: DataTransfer | null, onAdd: (files: File[]) => void) {
  if (!transfer) return;
  const files = [...transfer.files];
  const entries = [...transfer.items].flatMap((item) => {
    const entry = item.kind === "file" ? item.webkitGetAsEntry() : null;
    return entry ? [entry] : [];
  });
  if (!entries.some(isFolder)) onAdd(files);
  else void filesInFolders(entries).then(onAdd, () => onAdd(files));
}

export function createStudioDrop(blocked: () => boolean, onAdd: (files: File[]) => void) {
  const [dropping, setDropping] = createSignal(false);
  return {
    dropping,
    onDragOver(event: DragEvent) {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = blocked() ? "none" : "copy";
      setDropping(!blocked());
    },
    onDragLeave(event: DragEvent & { currentTarget: HTMLElement }) {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      setDropping(false);
    },
    onDrop(event: DragEvent) {
      setDropping(false);
      if (!carriesFiles(event)) return;
      event.preventDefault();
      if (!blocked()) addDropped(event.dataTransfer, onAdd);
    },
  };
}

export function StudioSentFiles(props: {
  files: readonly AttachmentSummary[];
  media?: AttachmentMediaSource | undefined;
}) {
  createEffect(
    () => {
      const source = props.media;
      if (!source) return [];
      return props.files
        .filter(
          (file) => !file.previewUrl && file.previewKind === "image" && file.size <= thumbnailLimitFor(source, file),
        )
        .map((file) => () => source.load(file));
    },
    (loads) => {
      for (const load of loads) void load();
    },
  );
  const shown = createMemo(() =>
    props.files.map((file) => {
      const url = file.previewUrl ? undefined : props.media?.url(file.id);
      return url ? { ...file, previewUrl: url } : file;
    }),
  );
  return <ComposerAttachmentRow attachments={shown()} />;
}
