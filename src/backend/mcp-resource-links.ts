import { isDynamicRecord } from "@openbot/contracts/runtime-values";

export function withResourceLinksAsText<T extends object>(message: T): T {
  if (!("result" in message) || !isDynamicRecord(message.result)) return message;
  const { content } = message.result;
  if (!Array.isArray(content) || !content.some(isResourceLink)) return message;
  return {
    ...message,
    result: {
      ...message.result,
      content: content.map((item: unknown) =>
        isResourceLink(item) ? { type: "text", text: JSON.stringify(item) } : item,
      ),
    },
  };
}

function isResourceLink(item: unknown): boolean {
  return isDynamicRecord(item) && item.type === "resource_link";
}
