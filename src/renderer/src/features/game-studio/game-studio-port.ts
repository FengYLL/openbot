import { chatVisualReply, isChatVisualMimeType, PAGE_FILE_LIMIT } from "@openbot/contracts/chat-visual";
import { browserGamePage, WEB_GAME_FILE } from "@openbot/contracts/game-studio";
import type { AttachmentSummary, OpenBotDesktopApi, WorkspaceDirectoryEntry } from "@openbot/contracts/ipc";
import type { AgentMessage } from "@openbot/ui/data";
import { chatVisualPageUrl, htmlFilePageHtml } from "../conversation/chat-visual-url";
import { conversationPort, releaseFilePreviewPage } from "../conversation/conversation-port";
import type { ConversationRuntime } from "../conversation/conversation-runtime";

export function localGameStudio(): OpenBotDesktopApi["gameStudio"] {
  return window.openbot.gameStudio;
}

export async function desktopVersionPreview(html: string) {
  const src = await conversationPort().agent.addPreviewPage(html);
  return src ? { src, release: () => releaseFilePreviewPage(src) } : null;
}

export interface GameSource {
  revision: string;
  attachment?: AttachmentSummary;
}

export function gameSource(
  entries: readonly WorkspaceDirectoryEntry[],
  messages: readonly AgentMessage[],
): GameSource | undefined {
  const index = entries.find((entry) => entry.kind === "file" && entry.size > 0 && entry.name === WEB_GAME_FILE);
  if (index) return { revision: [index.modifiedAt, index.size].join("/") };
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.author !== "agent") continue;
    const attachment =
      chatVisualReply(message)?.attachment ?? message.attachments?.find((item) => isChatVisualMimeType(item.mimeType));
    if (attachment) return { revision: attachment.id, attachment };
  }
  return undefined;
}

export async function previewWebGame(
  runtime: ConversationRuntime,
  agentId: string,
  serverId: string,
  source: GameSource,
) {
  const { attachment } = source;
  if (attachment) {
    const src = chatVisualPageUrl(attachment.previewUrl);
    if (src) return { src, revision: source.revision };
    const html = await runtime.visualPage?.(attachment);
    return html ? { html: browserGamePage(html), revision: source.revision } : undefined;
  }
  const preview = await runtime.agent.previewWorkspaceFile(
    { agentId, path: WEB_GAME_FILE, exactPath: true, maxBytes: PAGE_FILE_LIMIT },
    serverId,
  );
  if (preview.pageUrl) return { src: preview.pageUrl, owned: preview.pageUrl, revision: source.revision };
  const html = htmlFilePageHtml(undefined, preview);
  return html ? { html: browserGamePage(html), revision: source.revision } : undefined;
}
