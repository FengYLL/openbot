import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/storage";

export const messages = {
  "error.storage.unsupported": "该服务器不支持存储。",
  "error.storage.agentMissing": "该智能体不存在。",
  "error.storage.unreadableFile": "OpenBot 无法读取 {path}。该文件已损坏。",
  "error.storage.studioToolsInUse": "App Studio 正在使用这些工具。请等它完成后再试。",
} as const satisfies PartialTranslation<typeof source>;
