import type { AppTextKey } from "@openbot/i18n";
import { THREAD_ARCHIVE_DAYS, type ThreadArchiveDays, threadsOlderThan } from "@openbot/team-client/agent-tasks";
import { ChevronRight, DropdownMenu, ListChecks } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { For, onCleanup, Show } from "solid-js";
import type { FinishedThreadArchive } from "./thread-types";

const AGE_LABEL = {
  1: "conversation.threads.archiveFinished.day",
  3: "conversation.threads.archiveFinished.threeDays",
  7: "conversation.threads.archiveFinished.week",
  0: "conversation.threads.archiveFinished.all",
} as const satisfies Record<ThreadArchiveDays, AppTextKey>;

interface ThreadArchiveMenuProps {
  archive: FinishedThreadArchive;
  onPreview: (ids: ReadonlySet<string> | null) => void;
}

export function ThreadArchiveMenu(props: ThreadArchiveMenuProps) {
  const { t } = useText();
  return (
    <DropdownMenu.Sub
      onOpenChange={(open) => {
        if (!open) props.onPreview(null);
      }}
    >
      <DropdownMenu.SubTrigger disabled={props.archive.threads.length === 0}>
        <ListChecks class="agent-context-icon size-4" aria-hidden="true" />
        <span>{t("conversation.threads.archiveFinished.title")}</span>
        <ChevronRight class="agent-context-submenu-chevron size-4" aria-hidden="true" />
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal>
        <DropdownMenu.SubContent class="ui-action-menu agent-context-menu agent-context-submenu">
          <ThreadArchiveAges {...props} />
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  );
}

function ThreadArchiveAges(props: ThreadArchiveMenuProps) {
  const { t, format } = useText();
  const due = (days: ThreadArchiveDays) => threadsOlderThan(props.archive.threads, days).map((thread) => thread.id);
  const preview = (days: ThreadArchiveDays) => props.onPreview(new Set(due(days)));
  onCleanup(() => props.onPreview(null));
  return (
    <For each={THREAD_ARCHIVE_DAYS}>
      {(days) => (
        <>
          <Show when={days === 0}>
            <DropdownMenu.Separator />
          </Show>
          <DropdownMenu.Item
            disabled={due(days).length === 0}
            onFocus={() => preview(days)}
            onPointerEnter={() => preview(days)}
            onSelect={() => props.archive.onArchive(due(days))}
          >
            <span>{t(AGE_LABEL[days])}</span>
            <span class="ui-menu-trailing">{format.number(due(days).length)}</span>
          </DropdownMenu.Item>
        </>
      )}
    </For>
  );
}
