import { type ChatLink, createOpenBotChatUrl, createWebAppChatUrl } from "@openbot/contracts/chat-links";
import type { ChatLinkCopy, ChatLinkForm } from "@openbot/ui/features/chat-links/chat-link-copy";
import { currentText } from "@openbot/ui/text";
import { actionToast } from "../../action-toast";
import { writeClipboardText } from "../../clipboard";

export function chatLinkCopy(serverId: string, webOrigin: string | null): ChatLinkCopy {
  async function copyUrl(link: ChatLink, form: ChatLinkForm): Promise<void> {
    const { t, errorMessage } = currentText();
    try {
      await writeClipboardText(
        form === "web" && webOrigin !== null ? createWebAppChatUrl(link, webOrigin) : createOpenBotChatUrl(link),
      );
      actionToast.success(t("chat.link.copied"));
    } catch (error) {
      actionToast.error(errorMessage(error, t("chat.link.copyFailed")));
    }
  }
  return {
    web: webOrigin !== null,
    copy: (agentId, threadId, form) => void copyUrl({ serverId, agentId, threadId }, form),
  };
}
