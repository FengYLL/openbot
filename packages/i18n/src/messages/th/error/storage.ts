import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/storage";

export const messages = {
  "error.storage.unsupported": "เซิร์ฟเวอร์นี้ไม่รองรับพื้นที่จัดเก็บ",
  "error.storage.agentMissing": "ไม่มีเอเจนต์นี้",
  "error.storage.unreadableFile": "OpenBot ไม่สามารถอ่าน {path} ได้ ไฟล์เสียหาย",
  "error.storage.studioToolsInUse": "App Studio กำลังใช้เครื่องมืออยู่ ลองอีกครั้งเมื่อใช้เสร็จแล้ว",
} as const satisfies PartialTranslation<typeof source>;
