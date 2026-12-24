import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/storage";

export const messages = {
  "error.storage.unsupported": "이 서버는 저장소를 지원하지 않아요.",
  "error.storage.agentMissing": "에이전트가 없어요.",
  "error.storage.unreadableFile": "OpenBot이 {path} 파일을 읽을 수 없어요. 파일이 손상되었어요.",
  "error.storage.studioToolsInUse": "App Studio가 도구를 사용하고 있어요. 끝나면 다시 시도해 주세요.",
} as const satisfies PartialTranslation<typeof source>;
