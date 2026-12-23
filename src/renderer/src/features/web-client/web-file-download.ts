import { base64ToBytes } from "@openbot/team-client/base64";
import { onCleanup } from "solid-js";

const SAVE_READ_MS = 60_000;

export function createWebFileSaver(): (file: { name: string; base64: string } | { name: string; blob: Blob }) => void {
  const urls = new Set<string>();
  const release = (url: string) => {
    if (urls.delete(url)) URL.revokeObjectURL(url);
  };
  onCleanup(() => {
    for (const url of [...urls]) release(url);
  });
  return (file) => {
    const blob =
      "blob" in file ? file.blob : new Blob([base64ToBytes(file.base64)], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    urls.add(url);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.click();
    setTimeout(() => release(url), SAVE_READ_MS);
  };
}
