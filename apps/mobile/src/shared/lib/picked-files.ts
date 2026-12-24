import { attachmentMimeTypeForName } from "@openbot/contracts/attachment-files";
import { MOBILE_ATTACHMENT_BYTES, type RemoteFileUpload } from "@openbot/team-client/remote-peer";
import { File } from "expo-file-system";
import type { ImagePickerAsset } from "expo-image-picker";
import { readFileBase64 } from "./read-file-base64";

export interface PickedFile {
  uri: string;
  name: string;
  mimeType: string | null;
}

export function pickedFileName(name: string): string {
  return name.replace(/[/\\]/gu, "_");
}

export function pickedPhotoName(asset: ImagePickerAsset): string {
  if (asset.fileName) return asset.fileName;
  const extension = asset.uri.split(".").at(-1)?.toLowerCase();
  return asset.type === "video" ? `video.${extension ?? "mov"}` : `photo.${extension ?? "jpg"}`;
}

export async function pickedFileUpload(picked: PickedFile, size: number): Promise<RemoteFileUpload> {
  const name = pickedFileName(picked.name);
  const mimeType = picked.mimeType ?? attachmentMimeTypeForName(name);
  if (size > MOBILE_ATTACHMENT_BYTES) return { name, mimeType, base64: "", file: { ref: picked.uri, size } };
  return { name, mimeType, base64: await readFileBase64(new File(picked.uri)) };
}
