import { attachmentMimeTypeForName } from "@openbot/contracts/attachment-files";
import { ATTACHMENT_LIMITS } from "@openbot/contracts/input-limits";
import {
  BROWSER_VIEW_FILE_CHOOSER_MAX_FILES,
  type BrowserViewFileChooser,
  type BrowserViewHostMessage,
  type BrowserViewInput,
} from "@openbot/contracts/team-protocol/browser-view-v1";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";
import { type PickedFile, pickedFileUpload, pickedPhotoName } from "@/shared/lib/picked-files";
import { currentText } from "@/shared/lib/text";
import { useAppForeground } from "@/shared/lib/use-app-foreground";

export type BrowserFileChooserMessage = Extract<BrowserViewHostMessage, { type: "fileChooser" }>;

type SendInput = (input: BrowserViewInput) => void;

type FileSource = "photos" | "files";

function acceptedMedia(accept: string): ImagePicker.MediaType[] {
  const types = accept
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .map((entry) => (entry.startsWith(".") ? attachmentMimeTypeForName(`file${entry}`) : entry));
  const takes = (kind: string) =>
    types.length === 0 || types.some((type) => type === "*/*" || type.startsWith(`${kind}/`));
  const media: ImagePicker.MediaType[] = [];
  if (takes("image")) media.push("images");
  if (takes("video")) media.push("videos");
  return media;
}

function chooseSource(site: string | null, answer: (source: FileSource | null) => void) {
  const { t } = currentText();
  Alert.alert(
    site ? t("mobile.browser.files.site", { site }) : t("mobile.browser.files.page"),
    undefined,
    [
      { text: t("common.cancel"), style: "cancel", onPress: () => answer(null) },
      { text: t("mobile.browser.files.photos"), onPress: () => answer("photos") },
      { text: t("mobile.browser.files.files"), onPress: () => answer("files") },
    ],
    { cancelable: true, onDismiss: () => answer(null) },
  );
}

async function pickPhotos(chooser: BrowserViewFileChooser): Promise<PickedFile[]> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: acceptedMedia(chooser.accept),
    allowsMultipleSelection: chooser.multiple,
    quality: 1,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
    selectionLimit: chooser.multiple ? BROWSER_VIEW_FILE_CHOOSER_MAX_FILES : 1,
  });
  if (result.canceled) return [];
  return result.assets.map((asset) => ({
    uri: asset.uri,
    name: pickedPhotoName(asset),
    mimeType: asset.mimeType ?? null,
  }));
}

async function pickFiles(chooser: BrowserViewFileChooser): Promise<PickedFile[]> {
  const result = await DocumentPicker.getDocumentAsync({ multiple: chooser.multiple, copyToCacheDirectory: true });
  if (result.canceled) return [];
  return result.assets.map((asset) => ({ uri: asset.uri, name: asset.name, mimeType: asset.mimeType ?? null }));
}

function assertWithinLimits(sizes: readonly number[]) {
  const { t } = currentText();
  if (sizes.length > BROWSER_VIEW_FILE_CHOOSER_MAX_FILES)
    throw new Error(t("error.attachment.tooMany", { limit: BROWSER_VIEW_FILE_CHOOSER_MAX_FILES }));
  if (sizes.some((size) => size > ATTACHMENT_LIMITS.fileBytes)) throw new Error(t("error.attachment.fileTooLarge"));
  if (sizes.reduce((total, size) => total + size, 0) > ATTACHMENT_LIMITS.totalBytes)
    throw new Error(t("error.attachment.totalTooLarge"));
}

export function useBrowserFileChooser(serverId: string, agentId: string, site: string | null) {
  const { uploadAttachment, discardAttachment } = useMobileWorkspaceActions();
  const foreground = useAppForeground();
  const shown = useRef<string | null>(null);
  const [open, setOpen] = useState(false);
  const [held, setHeld] = useState(false);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (open) setHeld(true);
    else if (foreground) setHeld(false);
  }, [open, foreground]);

  const finish = useCallback(() => {
    shown.current = null;
    setOpen(false);
    setUploading(false);
  }, []);

  const assertStillOpen = useCallback((id: string) => {
    if (shown.current !== id) throw new Error(currentText().t("mobile.browser.files.failed"));
  }, []);

  const upload = useCallback(
    async (id: string, files: readonly PickedFile[]): Promise<string[]> => {
      const sized = files.map((file) => ({ file, size: new File(file.uri).size ?? 0 }));
      assertWithinLimits(sized.map((entry) => entry.size));
      assertStillOpen(id);
      setUploading(true);
      const uploaded: string[] = [];
      try {
        for (const { file, size } of sized) {
          const draft = await uploadAttachment(agentId, await pickedFileUpload(file, size), serverId);
          uploaded.push(draft.id);
          assertStillOpen(id);
        }
        return uploaded;
      } catch (error) {
        for (const draft of uploaded) void discardAttachment(agentId, draft, serverId).catch(() => undefined);
        throw error;
      }
    },
    [agentId, assertStillOpen, discardAttachment, serverId, uploadAttachment],
  );

  const choose = useCallback(
    async (chooser: BrowserViewFileChooser, source: FileSource | null, send: SendInput) => {
      const { id } = chooser;
      const answer = (attachmentIds: string[]) => {
        if (shown.current !== id) return;
        send({ type: "files", id, attachmentIds });
        if (attachmentIds.length === 0) finish();
      };
      if (!source || shown.current !== id) {
        answer([]);
        return;
      }
      try {
        const picked = await (source === "photos" ? pickPhotos(chooser) : pickFiles(chooser));
        answer(picked.length > 0 ? await upload(id, picked) : []);
      } catch (error) {
        const { t, errorMessage } = currentText();
        const title = t("mobile.browser.files.failed");
        const reason = errorMessage(error, title);
        answer([]);
        showFailureAlert(error, "browser", title, reason === title ? undefined : reason);
      }
    },
    [finish, upload],
  );

  const receive = useCallback(
    ({ chooser, failed }: BrowserFileChooserMessage, send: SendInput) => {
      if (!chooser) {
        if (failed && shown.current)
          showFailureAlert(undefined, "browser", currentText().t("mobile.browser.files.failed"));
        finish();
        return;
      }
      if (shown.current === chooser.id) return;
      shown.current = chooser.id;
      setUploading(false);
      setOpen(true);
      if (acceptedMedia(chooser.accept).length === 0) void choose(chooser, "files", send);
      else chooseSource(site, (source) => void choose(chooser, source, send));
    },
    [choose, finish, site],
  );

  return { receive, uploading, holdsView: open || held };
}
