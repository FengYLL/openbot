import { playableMediaKind } from "@openbot/contracts/attachment-files";
import type { AttachmentSummary } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { useQueryClient } from "@tanstack/react-query";
import { useRemoteChatContent } from "@/features/servers/model/use-remote-chat-content";
import { useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";
import { isConnectionStop } from "@/features/workspace/model/connection-waits";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { haptics } from "@/shared/lib/haptics";
import { type MobileText, useText } from "@/shared/lib/text";
import { attachmentPreviewKind } from "../model/attachment-file-preview";
import { requestLargeFile, stopRequestedFile, useAttachmentDownload, useStoppedFile } from "../model/large-files";
import { attachmentTypeLabel, shareLocalAttachment, showFileFailure } from "./attachment-preview";
import { chatVideo } from "./optional-chat-video";
import { openFilePreview } from "./use-attachment-preview";
import {
  mediaFileErrorText,
  mediaFileQuery,
  requestFile,
  useMediaDownloadedBytes,
  useMediaFile,
} from "./use-media-file";

export type FileTransferState = "ready" | "remote" | "loading" | "stopped" | "desktop" | "uploading" | "unsent";

export const isUnsent = (attachment: AttachmentSummary) => attachment.id.startsWith("mobile-draft-attachment-");

export function isStackVideo(attachment: AttachmentSummary): boolean {
  return chatVideo !== null && playableMediaKind(attachment.mimeType) === "video";
}

const downloadStopped = (error: unknown) =>
  error instanceof Error && error.message === sourceText("error.remote.downloadStopped");

export function useFileTransfer(
  serverId: string,
  attachment: AttachmentSummary,
  { automatic, upload }: { automatic: boolean; upload?: number },
) {
  const text = useText();
  const { prioritizeAttachmentDownload, cancelAttachmentDownload } = useMobileWorkspaceActions();
  const remoteContent = useRemoteChatContent(serverId);
  const { download } = useAttachmentDownload(serverId, attachment);
  const stopped = useStoppedFile(serverId, attachment.id);
  const video = isStackVideo(attachment);
  const sending = upload !== undefined || isUnsent(attachment);
  const file = useMediaFile(
    serverId,
    attachment,
    video && automatic && !stopped && !sending && download === "download",
  );
  const received = useMediaDownloadedBytes(serverId, attachment.id);
  const uri = file.data ?? null;
  const state = transferState();

  function transferState(): FileTransferState {
    if (sending) return upload === undefined ? "unsent" : "uploading";
    if (download === "desktop") return "desktop";
    if (uri) return "ready";
    if (file.isFetching) return "loading";
    if (download === "ask") return "remote";
    if (file.error || (video && stopped)) return "stopped";
    return video ? "loading" : "ready";
  }

  async function openDocument() {
    try {
      const found = uri
        ? { data: uri, error: null }
        : await requestFile(queryKeys.chatMediaFile(serverId, attachment.id), () => file.refetch());
      if (found.error) throw found.error;
      if (!found.data) throw new Error(text.t("mobile.chat.attachment.unavailable"));
      const local = { uri: found.data, name: attachment.name, mimeType: attachment.mimeType };
      const kind = attachmentPreviewKind(attachment);
      if (kind) await openFilePreview(kind, local, remoteContent);
      else await shareLocalAttachment(local);
    } catch (error) {
      if (!downloadStopped(error)) showFileFailure(error, text.t("mobile.chat.attachment.openFailed"), text);
    }
  }

  function open(playVideo: (uri: string) => void) {
    if (state !== "ready" && state !== "remote" && state !== "stopped") return;
    void haptics.impact("soft");
    if (video && uri) return playVideo(uri);
    requestLargeFile(serverId, attachment.id);
    prioritizeAttachmentDownload(serverId, attachment.id);
    if (!video) void openDocument();
    else if (state === "stopped") void file.refetch();
  }

  function cancel() {
    if (state !== "loading") return;
    void haptics.selection();
    stopRequestedFile(serverId, attachment.id);
    cancelAttachmentDownload(serverId, attachment.id);
  }

  return {
    video,
    uri,
    state,
    received,
    error: file.error,
    upload: upload ?? 0,
    progress: received !== null && attachment.size > 0 ? Math.min(1, received / attachment.size) : 0,
    open,
    cancel,
  };
}

export type FileTransfer = ReturnType<typeof useFileTransfer>;

export function fileTransferDetail(
  attachment: AttachmentSummary,
  { state, received, upload, error }: Pick<FileTransfer, "state" | "received" | "upload" | "error">,
  time: string | null,
  text: MobileText,
): string {
  const { t, format } = text;
  const size = format.fileSize(attachment.size);
  if (state === "uploading") return t("mobile.chat.attachment.uploadingPercent", { percent: format.percent(upload) });
  if (state === "desktop") return t("mobile.chat.attachment.openOnDesktopDetail", { size });
  if (state === "remote") return t("mobile.chat.attachment.downloadLargeDetail", { size });
  if (state === "stopped")
    return error && !downloadStopped(error) && !isConnectionStop(error)
      ? mediaFileErrorText(error, text)
      : t("mobile.chat.fileGallery.stopped");
  if (state === "loading")
    return received === null
      ? t("mobile.chat.attachment.downloading")
      : t("mobile.chat.video.downloaded", {
          received: format.fileSizeAmount(received, attachment.size),
          total: size,
        });
  return `${time ?? attachmentTypeLabel(attachment.name, attachment.mimeType, t)} · ${size}`;
}

export function fileTransferLabel(
  { name }: AttachmentSummary,
  { state, video }: Pick<FileTransfer, "state" | "video">,
  { t }: Pick<MobileText, "t">,
): string {
  if (state === "loading") return t("mobile.chat.fileGallery.cancelDownload", { name });
  if (state === "remote" || state === "stopped") return t("mobile.chat.fileGallery.download", { name });
  return video ? t("mobile.chat.video.play", { name }) : t("mobile.chat.attachment.preview", { name });
}

export function useDownloadFiles(serverId: string) {
  const { downloadAttachment } = useMobileWorkspaceActions();
  const queryClient = useQueryClient();
  return (attachments: readonly AttachmentSummary[]) => {
    for (const attachment of attachments) {
      requestLargeFile(serverId, attachment.id);
      const query = mediaFileQuery(serverId, attachment, downloadAttachment, true);
      void requestFile(query.queryKey, () => queryClient.fetchQuery(query)).catch(() => undefined);
    }
  };
}
