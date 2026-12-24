import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/storage";

export const messages = {
  "error.storage.unsupported": "Server ini tidak mendukung penyimpanan.",
  "error.storage.agentMissing": "Agen tidak ada.",
  "error.storage.unreadableFile": "OpenBot tidak dapat membaca {path}. File rusak.",
  "error.storage.studioToolsInUse": "App Studio sedang memakai alatnya. Coba lagi setelah selesai.",
} as const satisfies PartialTranslation<typeof source>;
