import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/storage";

export const messages = {
  "error.storage.unsupported": "O armazenamento não é compatível com este servidor.",
  "error.storage.agentMissing": "Esse agente não existe.",
  "error.storage.unreadableFile": "O OpenBot não consegue ler {path}. O arquivo está danificado.",
  "error.storage.studioToolsInUse": "O App Studio está usando as ferramentas dele. Tente de novo quando ele terminar.",
} as const satisfies PartialTranslation<typeof source>;
