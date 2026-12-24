import type { UiArchiveThread, UiBlockStatus } from "@openbot/contracts/ui-blocks";
import { Archive, Button } from "@openbot/ui";
import { sidebarMessageTime } from "@openbot/ui/features/sidebar/sidebar-filtering";
import { useText } from "@openbot/ui/text";
import { createSignal, createUniqueId, For, Show } from "solid-js";
import { UiBlockCard } from "./ui-blocks/UiBlockCard";

const THREADS_SHOWN = 3;

export interface ArchiveThreadsCardProps {
  title: string;
  threads: readonly UiArchiveThread[];
  status: UiBlockStatus;
  outcome?: string | undefined;
  archivedCount: number;
  busy?: boolean | undefined;
  disabled?: boolean | undefined;
  error?: string | undefined;
  onArchive: () => void;
  onCancel: () => void;
  onUndo?: (() => void) | undefined;
  elementRef?: ((element: HTMLElement) => void) | undefined;
}

export function ArchiveThreadsCard(props: ArchiveThreadsCardProps) {
  const { t } = useText();
  const locked = () => props.busy === true || props.disabled === true;
  return (
    <Show
      when={props.status === "answered" && props.archivedCount > 0}
      fallback={
        <UiBlockCard
          status={props.status}
          icon={<Archive />}
          title={props.title}
          outcome={props.outcome}
          busy={props.busy}
          waiting={!props.disabled}
          error={props.error}
          elementRef={props.elementRef}
          actions={
            <>
              <Button type="button" variant="ghost" size="sm" disabled={locked()} onClick={() => props.onCancel()}>
                {t("common.cancel")}
              </Button>
              <Button type="button" size="sm" disabled={locked()} onClick={() => props.onArchive()}>
                {t("conversation.threads.archive")}
              </Button>
            </>
          }
        >
          <ArchiveThreadNames threads={props.threads} />
        </UiBlockCard>
      }
    >
      <UiBlockCard
        status="pending"
        report
        icon={<Archive />}
        title={t("conversation.threads.archiveCard.done", { count: props.archivedCount })}
        elementRef={props.elementRef}
        actions={
          <Show when={props.onUndo}>
            {(undo) => (
              <Button type="button" variant="ghost" size="sm" onClick={() => undo()()}>
                {t("conversation.threads.deleteUndo.action")}
              </Button>
            )}
          </Show>
        }
      />
    </Show>
  );
}

function ArchiveThreadNames(props: { threads: readonly UiArchiveThread[] }) {
  const { t, format } = useText();
  const listId = createUniqueId();
  const [expanded, setExpanded] = createSignal(false);
  const folds = () => props.threads.length > THREADS_SHOWN;
  const open = () => expanded() && folds();
  const shown = () => (open() ? props.threads : props.threads.slice(0, THREADS_SHOWN));
  return (
    <>
      <ul
        id={listId}
        class={["archive-threads-names", { "ui-block-preview": open() }]}
        tabindex={open() ? "0" : undefined}
      >
        <For each={shown()} keyed={(thread) => thread.id}>
          {(thread) => (
            <li class="archive-threads-name">
              <span class="archive-threads-title" title={thread().title}>
                {thread().title}
              </span>
              <span class="archive-threads-time">{sidebarMessageTime(thread().updatedAt, format)}</span>
            </li>
          )}
        </For>
      </ul>
      <Show when={folds()}>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          class="ui-block-preview-toggle"
          aria-expanded={expanded() ? "true" : "false"}
          aria-controls={listId}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded()
            ? t("uiBlock.confirm.hideFullPreview")
            : t("conversation.threads.archiveCard.showAll", { count: props.threads.length })}
        </Button>
      </Show>
    </>
  );
}
