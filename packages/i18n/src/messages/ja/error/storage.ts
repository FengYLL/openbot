import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/storage";

export const messages = {
  "error.storage.unsupported": "このサーバーはストレージに対応していません。",
  "error.storage.agentMissing": "エージェントが存在しません。",
  "error.storage.unreadableFile": "OpenBot は {path} を読み取れません。ファイルが破損しています。",
  "error.storage.studioToolsInUse": "App Studio が道具を使っています。終わってから、もう一度お試しください。",
} as const satisfies PartialTranslation<typeof source>;
