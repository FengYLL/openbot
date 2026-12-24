import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/storage";

export const messages = {
  "error.storage.unsupported": "Este servidor no admite almacenamiento.",
  "error.storage.agentMissing": "El agente no existe.",
  "error.storage.unreadableFile": "OpenBot no puede leer {path}. El archivo está dañado.",
  "error.storage.studioToolsInUse": "App Studio está usando sus herramientas. Inténtalo de nuevo cuando termine.",
} as const satisfies PartialTranslation<typeof source>;
