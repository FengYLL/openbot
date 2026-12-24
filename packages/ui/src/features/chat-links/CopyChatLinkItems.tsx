import { AppWindow, ContextMenu, Link } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { Show } from "solid-js";
import type { ChatLinkCopy, ChatLinkForm } from "./chat-link-copy";

export function CopyChatLinkItems(props: { links: ChatLinkCopy; onCopy: (form: ChatLinkForm) => void }) {
  const { t } = useText();
  return (
    <>
      <Show when={props.links.web}>
        <ContextMenu.Item onSelect={() => props.onCopy("web")}>
          <Link class="agent-context-icon size-4" aria-hidden="true" />
          <span>{t("chat.link.copy")}</span>
        </ContextMenu.Item>
      </Show>
      <ContextMenu.Item onSelect={() => props.onCopy("app")}>
        <AppWindow class="agent-context-icon size-4" aria-hidden="true" />
        <span>{t("chat.link.copyApp")}</span>
      </ContextMenu.Item>
    </>
  );
}
