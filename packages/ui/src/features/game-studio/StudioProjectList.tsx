import {
  Button,
  buttonVariants,
  ContextMenu,
  DropdownMenu,
  Ellipsis,
  Gamepad,
  LabelTooltip,
  LabelTooltipTrigger,
  Pencil,
  Plus,
  Trash2,
} from "@openbot/ui";
import { createSignal, For, Show } from "solid-js";
import { TypingDots } from "../../components/TypingDots";
import { useText } from "../../text";
import { SidebarWaitIcon } from "../sidebar/SidebarAgentIndicator";
import { SIDEBAR_WAIT_TITLE } from "../sidebar/sidebar-filtering";
import type { SidebarAgentState } from "../sidebar/sidebar-types";

export interface StudioListProject {
  id: string;
  name: string;
}

export interface StudioListProps {
  projects: readonly StudioListProject[];
  selected: string | null;
  states?: Readonly<Record<string, SidebarAgentState>> | undefined;
  onSelect: (id: string | null) => void;
}

export const STUDIO_LIST_ID = "studio-projects";

function StudioProjectMark(props: { state: SidebarAgentState | undefined }) {
  const { t } = useText();
  const label = () => {
    const state = props.state;
    if (state?.kind === "working") return t("app.gameStudio.working");
    if (state?.kind === "waiting") return t(SIDEBAR_WAIT_TITLE[state.reason]);
    if (state?.kind === "unread") return t("sidebar.state.unread", { count: state.count });
    return undefined;
  };
  const reason = () => (props.state?.kind === "waiting" ? props.state.reason : undefined);
  return (
    <Show when={label()}>
      {(text) => (
        <span class="studio-row-mark" data-kind={props.state?.kind}>
          <span class="sr-only">{text()}</span>
          <Show when={props.state?.kind === "working"}>
            <TypingDots class="studio-working-dots" />
          </Show>
          <Show when={reason()} keyed>
            {(waiting) => <SidebarWaitIcon reason={waiting} />}
          </Show>
        </span>
      )}
    </Show>
  );
}

function StudioProjectRow(props: {
  project: StudioListProject;
  selected: boolean;
  state: SidebarAgentState | undefined;
  onSelect: () => void;
  onRename?: (() => void) | undefined;
  onDelete?: (() => void) | undefined;
}) {
  const { t } = useText();
  const [menuOpen, setMenuOpen] = createSignal(false);
  const current = () => (props.selected ? "page" : undefined);
  const state = () => (props.selected && props.state?.kind === "unread" ? undefined : props.state);
  const hasActions = () => !!props.onRename || !!props.onDelete;
  const menuLabel = () => t("files.action.moreActions", { name: props.project.name });
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger as="li" class="studio-row" disabled={!hasActions()}>
        <Button
          type="button"
          variant="ghost"
          class="studio-row-open"
          title={props.project.name}
          aria-current={current()}
          onClick={() => props.onSelect()}
        >
          <Gamepad aria-hidden="true" />
          <span class="studio-row-name" dir="auto">
            {props.project.name}
          </span>
          <StudioProjectMark state={state()} />
        </Button>
        <Show when={hasActions()}>
          <DropdownMenu.Root placement="bottom-end" gutter={4} modal={false} onOpenChange={setMenuOpen}>
            <LabelTooltip content={t("chat.actions.more")} disabled={menuOpen()}>
              <DropdownMenu.Trigger
                as={LabelTooltipTrigger}
                class={buttonVariants({
                  variant: "ghost",
                  size: "icon-sm",
                  class: "ui-icon-button studio-row-action",
                })}
                aria-label={menuLabel()}
              >
                <Ellipsis aria-hidden="true" />
              </DropdownMenu.Trigger>
            </LabelTooltip>
            <DropdownMenu.Portal>
              <DropdownMenu.Content class="studio-game-menu" aria-label={menuLabel()}>
                <Show when={props.onRename}>
                  <DropdownMenu.Item onSelectAfterClose={() => props.onRename?.()}>
                    <Pencil aria-hidden="true" />
                    <span>{t("common.rename")}</span>
                  </DropdownMenu.Item>
                </Show>
                <Show when={props.onDelete}>
                  <DropdownMenu.Item class="ui-action-menu-danger" onSelectAfterClose={() => props.onDelete?.()}>
                    <Trash2 aria-hidden="true" />
                    <span>{t("common.delete")}</span>
                  </DropdownMenu.Item>
                </Show>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </Show>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content class="ui-action-menu studio-game-menu" aria-label={props.project.name}>
          <Show when={props.onRename}>
            <ContextMenu.Item onSelectAfterClose={() => props.onRename?.()}>
              <Pencil class="agent-context-icon size-4" aria-hidden="true" />
              <span>{t("common.rename")}</span>
            </ContextMenu.Item>
          </Show>
          <Show when={props.onDelete}>
            <ContextMenu.Item class="ui-action-menu-danger" onSelectAfterClose={() => props.onDelete?.()}>
              <Trash2 class="agent-context-icon size-4" aria-hidden="true" />
              <span>{t("common.delete")}</span>
            </ContextMenu.Item>
          </Show>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

export function StudioProjectList(
  props: StudioListProps & {
    onRename?: ((id: string) => void) | undefined;
    onDelete?: ((id: string) => void) | undefined;
  },
) {
  const { t } = useText();
  const newCurrent = () => (props.selected === null ? "page" : undefined);
  return (
    <nav id={STUDIO_LIST_ID} class="studio-side" aria-label={t("app.gameStudio.projects")}>
      <div class="studio-row studio-row-new">
        <Button
          type="button"
          variant="ghost"
          class="studio-row-open"
          aria-current={newCurrent()}
          onClick={() => props.onSelect(null)}
        >
          <Plus aria-hidden="true" />
          <span class="studio-row-name">{t("app.gameStudio.newProject")}</span>
        </Button>
      </div>
      <ul class="studio-rows">
        <For each={props.projects} keyed={(project) => project.id}>
          {(project) => (
            <StudioProjectRow
              project={project()}
              selected={props.selected === project().id}
              state={props.states?.[project().id]}
              onSelect={() => props.onSelect(project().id)}
              onRename={props.onRename && (() => props.onRename?.(project().id))}
              onDelete={props.onDelete && (() => props.onDelete?.(project().id))}
            />
          )}
        </For>
      </ul>
    </nav>
  );
}
