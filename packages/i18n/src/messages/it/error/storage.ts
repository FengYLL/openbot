import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/storage";

export const messages = {
  "error.storage.unsupported": "L'archiviazione non è supportata da questo server.",
  "error.storage.agentMissing": "L’agente non esiste.",
  "error.storage.unreadableFile": "OpenBot non riesce a leggere {path}. Il file è danneggiato.",
  "error.storage.studioToolsInUse": "App Studio sta usando i suoi strumenti. Riprova quando ha finito.",
} as const satisfies PartialTranslation<typeof source>;
