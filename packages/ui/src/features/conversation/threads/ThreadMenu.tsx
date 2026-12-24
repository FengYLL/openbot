import {
  Archive,
  buttonVariants,
  ChevronDown,
  ChevronRight,
  ContextMenu,
  DropdownMenu,
  MessageCirclePlus,
} from "@openbot/ui";
import { createScrollFades } from "@openbot/ui/components/createScrollFades";
import { sidebarMessageTime } from "@openbot/ui/features/sidebar/sidebar-filtering";
import { useText } from "@openbot/ui/text";
import { createEffect, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { ThreadArchiveMenu } from "./ThreadArchiveMenu";
import {
  ThreadStatusMark,
  ThreadStatusText,
  ThreadTabIcon,
  threadAttention,
  threadShowsUnread,
} from "./ThreadStatusMark";
import { ThreadTabMenuItems } from "./ThreadTabMenuItems";
import { ThreadTitle } from "./ThreadTitle";
import type { ThreadHeaderProps, ThreadRowMode, ThreadStem } from "./thread-types";

type OpenThreadActions = (id: string, clientX: number, clientY: number) => void;

export function ThreadStemMark(props: { stem: ThreadStem }) {
  return (
    <span class="agent-threads-menu-stem" aria-hidden="true">
      <For each={props.stem.through}>
        {(line) => <span class={["agent-threads-stem-rail", line && "agent-threads-stem-line"]} />}
      </For>
      <span class={["agent-threads-stem-elbow", props.stem.last && "agent-threads-stem-last"]} />
    </span>
  );
}

function ThreadMenuList(
  props: ThreadHeaderProps & { preview: ReadonlySet<string> | null; onActions: OpenThreadActions },
) {
  const { format } = useText();
  const fades = createScrollFades();
  let list: HTMLDivElement | undefined;
  onSettled(() => fades.stop);
  const stays = (id: string) => (props.preview !== null && !props.preview.has(id) ? "" : undefined);
  createEffect(
    () => props.preview,
    (preview) => {
      if (!preview || !list) return;
      const row =
        list.querySelectorAll<HTMLElement>(".agent-threads-menu-item")[
          untrack(() => props.threads).findIndex((thread) => preview.has(thread.id))
        ];
      if (!row) return;
      const offset = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      list.scrollTop += offset - row.offsetHeight * 2;
    },
  );
  const current = (id: string) => (id === props.activeId ? "true" : undefined);
  return (
    <div
      class={["agent-threads-menu-list", fades.classes()]}
      ref={(element) => {
        list = element;
        fades.bind(element);
      }}
      onScroll={fades.measure}
    >
      <For each={props.threads}>
        {(thread) => (
          <DropdownMenu.Item
            class="agent-threads-menu-item"
            aria-current={current(thread.id)}
            data-stays={stays(thread.id)}
            onSelectAfterClose={() => props.onOpen(thread.id)}
            onContextMenu={(event: MouseEvent) => {
              event.preventDefault();
              props.onActions(thread.id, event.clientX, event.clientY);
            }}
            onKeyDown={(event: KeyboardEvent & { currentTarget: HTMLElement }) => {
              if (!isContextMenuKey(event)) return;
              event.preventDefault();
              const bounds = event.currentTarget.getBoundingClientRect();
              props.onActions(thread.id, bounds.left, bounds.bottom);
            }}
          >
            <Show when={thread.stem}>{(stem) => <ThreadStemMark stem={stem()} />}</Show>
            <ThreadTitle class="agent-threads-menu-title" title={thread.title} naming={thread.naming} />
            <ThreadStatusMark status={thread.status} unread={thread.unread} />
            <span class="agent-threads-menu-time ui-menu-trailing">{sidebarMessageTime(thread.updatedAt, format)}</span>
          </DropdownMenu.Item>
        )}
      </For>
    </div>
  );
}

function isContextMenuKey(event: KeyboardEvent): boolean {
  return event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
}

function ThreadMenuTrigger(
  props: ThreadHeaderProps & { mode: ThreadRowMode; onActions: (clientX: number, clientY: number) => void },
) {
  const { t } = useText();
  const active = () => props.tabs.find((thread) => thread.id === props.activeId);
  const switcher = () => (props.mode === "compact" ? active() : undefined);
  const shownInRow = (id: string) =>
    id === props.activeId ||
    props.besideIds?.includes(id) === true ||
    (props.mode === "tabs" && props.tabs.some((tab) => tab.id === id));
  const unreadInMenu = () =>
    props.threads.some(
      (thread) =>
        threadShowsUnread(thread.status, thread.unread) &&
        thread.id !== props.activeId &&
        (props.mode !== "tabs" || !props.tabs.some((tab) => tab.id === thread.id)),
    );
  const notShown = () => props.threads.filter((thread) => !shownInRow(thread.id)).length;
  const notShownText = () => t("conversation.threads.notShownCount", { count: notShown() });
  const counted = () => props.mode === "tabs" && notShown() > 0;
  const allLabel = () => t(unreadInMenu() ? "conversation.threads.allUnread" : "conversation.threads.all");
  return (
    <Show
      when={switcher()}
      fallback={
        <DropdownMenu.Trigger
          class={buttonVariants({
            variant: "ghost",
            size: counted() ? "sm" : "icon-sm",
            class: `${counted() ? "agent-threads-menu-count" : "agent-threads-icon-button"} agent-threads-menu-button no-drag`,
          })}
          aria-label={counted() ? undefined : allLabel()}
          aria-description={counted() ? allLabel() : notShown() > 0 ? notShownText() : undefined}
          title={allLabel()}
        >
          <ChevronDown aria-hidden="true" />
          <Show when={counted()}>
            <span>{notShownText()}</span>
          </Show>
          <Show when={unreadInMenu()}>
            <span class="agent-threads-menu-unread" aria-hidden="true" />
          </Show>
        </DropdownMenu.Trigger>
      }
    >
      {(thread) => (
        <DropdownMenu.Trigger
          class={buttonVariants({ variant: "ghost", size: "sm", class: "agent-threads-switcher no-drag" })}
          data-attention={threadAttention(thread().status)}
          title={thread().title}
          aria-label={t("conversation.threads.current", { title: thread().title })}
          aria-description={
            unreadInMenu() ? t("conversation.threads.allUnread") : notShown() > 0 ? notShownText() : undefined
          }
          aria-keyshortcuts="Shift+F10"
          onContextMenu={(event: MouseEvent) => {
            event.preventDefault();
            props.onActions(event.clientX, event.clientY);
          }}
          onKeyDown={(event: KeyboardEvent & { currentTarget: HTMLElement }) => {
            if (!isContextMenuKey(event)) return;
            event.preventDefault();
            const bounds = event.currentTarget.getBoundingClientRect();
            props.onActions(bounds.left, bounds.bottom);
          }}
        >
          <span class="agent-threads-switcher-icon" aria-hidden="true">
            <ThreadTabIcon
              status={thread().status}
              idle={() => (thread().kind === "archived" ? <Archive aria-hidden="true" /> : undefined)}
            />
          </span>
          <ThreadTitle class="agent-threads-tab-title" title={thread().title} naming={thread().naming} />
          <ThreadStatusText status={thread().status} />
          <ChevronDown class="agent-threads-switcher-chevron" aria-hidden="true" />
          <Show when={unreadInMenu()}>
            <span class="agent-threads-menu-unread" aria-hidden="true" />
          </Show>
        </DropdownMenu.Trigger>
      )}
    </Show>
  );
}

export function ThreadMenu(props: ThreadHeaderProps & { mode: ThreadRowMode }) {
  const { t, format } = useText();
  const hasArchived = () => props.archived.length > 0 || props.olderArchived !== undefined;
  let archivedMenu: HTMLDivElement | undefined;
  let actionsAnchor: HTMLElement | undefined;
  const [listOpen, setListOpen] = createSignal(false);
  const [actionsId, setActionsId] = createSignal("");
  const [preview, setPreview] = createSignal<ReadonlySet<string> | null>(null);
  const changeListOpen = (open: boolean) => {
    setListOpen(open);
    if (!open) setPreview(null);
  };
  const openRowActions: OpenThreadActions = (id, clientX, clientY) => {
    if (props.onArchive || props.onDelete || props.chatLinks || props.tabs.some((thread) => thread.id === id))
      openActions(id, clientX, clientY);
  };
  const openActions: OpenThreadActions = (id, clientX, clientY) => {
    changeListOpen(false);
    setActionsId(id);
    actionsAnchor?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY }));
  };
  return (
    <>
      <DropdownMenu.Root open={listOpen()} onOpenChange={changeListOpen} placement="bottom-start" gutter={4}>
        <ThreadMenuTrigger {...props} onActions={(x, y) => openActions(props.activeId, x, y)} />
        <DropdownMenu.Portal>
          <DropdownMenu.Content class="agent-threads-menu">
            <DropdownMenu.Item disabled={!props.canStartNew} onSelectAfterClose={props.onNew}>
              <MessageCirclePlus aria-hidden="true" />
              {t("conversation.threads.new")}
            </DropdownMenu.Item>
            <Show when={props.threads.length > 0}>
              <DropdownMenu.Separator />
              <ThreadMenuList {...props} preview={preview()} onActions={openRowActions} />
            </Show>
            <Show when={(props.threads.length > 0 && props.archiveFinished) || hasArchived()}>
              <DropdownMenu.Separator />
            </Show>
            <Show when={props.threads.length > 0 && props.archiveFinished}>
              {(archive) => <ThreadArchiveMenu archive={archive()} onPreview={setPreview} />}
            </Show>
            <Show when={hasArchived()}>
              <DropdownMenu.Sub>
                <DropdownMenu.SubTrigger>
                  <Archive class="agent-context-icon size-4" aria-hidden="true" />
                  <span>{t("conversation.threads.archived")}</span>
                  <ChevronRight class="agent-context-submenu-chevron size-4" aria-hidden="true" />
                </DropdownMenu.SubTrigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.SubContent
                    ref={(element: HTMLDivElement) => {
                      archivedMenu = element;
                    }}
                    class="ui-action-menu agent-context-menu agent-context-submenu agent-threads-archived"
                  >
                    <For each={props.archived}>
                      {(thread) => (
                        <DropdownMenu.Item
                          class="agent-threads-menu-item"
                          onSelectAfterClose={() => props.onRestore(thread.id)}
                        >
                          <ThreadTitle class="agent-threads-menu-title" title={thread.title} naming={thread.naming} />
                          <span class="agent-threads-menu-time ui-menu-trailing">
                            {sidebarMessageTime(thread.updatedAt, format)}
                          </span>
                        </DropdownMenu.Item>
                      )}
                    </For>
                    <Show when={props.olderArchived}>
                      {(older) => (
                        <DropdownMenu.Item
                          class="agent-threads-menu-item"
                          closeOnSelect={false}
                          disabled={older().loading}
                          onSelect={() => {
                            archivedMenu?.focus();
                            props.onShowOlderArchived?.();
                          }}
                        >
                          {t("conversation.threads.archivedOlder")}
                        </DropdownMenu.Item>
                      )}
                    </Show>
                  </DropdownMenu.SubContent>
                </DropdownMenu.Portal>
              </DropdownMenu.Sub>
            </Show>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <ContextMenu.Root>
        <ContextMenu.Trigger hidden ref={(element) => (actionsAnchor = element)} />
        <ContextMenu.Portal>
          <ContextMenu.Content
            class="agent-threads-tab-menu"
            aria-label={props.tabText?.actions ?? t("conversation.threads.actions")}
          >
            <ThreadTabMenuItems header={props} threadId={actionsId()} />
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    </>
  );
}
