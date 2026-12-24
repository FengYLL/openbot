import type { StudioStarterApp } from "@openbot/contracts/game-studio";
import {
  Badge,
  Button,
  buttonVariants,
  Download,
  DropdownMenu,
  Ellipsis,
  History,
  IconButton,
  LabelTooltip,
  LabelTooltipTrigger,
  PanelLeft,
  PanelRight,
  Pencil,
  Plus,
  Share2,
  Trash2,
} from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { createSignal, For, Show } from "solid-js";
import controller from "../../assets/game-studio/controller.webp";
import { useText } from "../../text";
import type { AgentDockChatVoice } from "../agent-dock/AgentDockChat";
import type { SendShortcut } from "../conversation/send-shortcut";
import { PageHeader } from "../window/PageHeader";
import { GameActionsSlot } from "./game-actions-slot";
import { type ShareGame, ShareGameDialog } from "./ShareGameDialog";
import { StudioComposer, type StudioModelPicker } from "./StudioComposer";
import { createStudioDrop, hasStudioFiles, type StudioFileControls } from "./StudioFiles";
import { DeleteProjectDialog, RenameProjectDialog, type StudioProjectActions } from "./StudioProjectDialogs";
import { STUDIO_LIST_ID, type StudioListProject, type StudioListProps, StudioProjectList } from "./StudioProjectList";
import { StudioStarters } from "./StudioStarters";
import { EXAMPLE_IDEAS } from "./starters";

export function StudioFrame(
  props: StudioListProps &
    StudioProjectActions & {
      panels: readonly (string | null)[];
      narrow: boolean;
      listHidden: boolean;
      onListHiddenChange: (hidden: boolean) => void;
      previewOpen: boolean;
      onTogglePreview: () => void;
      historyOpen: boolean;
      onHistory?: (() => void) | undefined;
      onShare?: ShareGame | undefined;
      hasGame: boolean;
      onSaveApp?: ((id: string) => void) | undefined;
      renderProject: (id: string | null) => JSX.Element;
    },
) {
  const { t } = useText();
  const [narrowList, setNarrowList] = createSignal(false);
  const hasList = () => props.projects.length > 0;
  const listShown = () => hasList() && (props.narrow ? narrowList() : !props.listHidden);
  const listOnly = () => props.narrow && listShown();
  const listExpanded = () => (listShown() ? "true" : "false");
  const listLabel = () => t(listShown() ? "app.gameStudio.hideList" : "app.gameStudio.showList");
  const showsProject = () => props.selected !== null && !listOnly();
  const toggleList = () => {
    if (props.narrow) setNarrowList(!narrowList());
    else props.onListHiddenChange(!props.listHidden);
  };
  const select = (id: string | null) => {
    setNarrowList(false);
    props.onSelect(id);
  };
  const previewExpanded = () => (props.previewOpen ? "true" : "false");
  const previewLabel = () => t(props.previewOpen ? "app.gameStudio.hidePreview" : "app.gameStudio.showPreview");
  const newLabel = () => t("app.gameStudio.newProject");
  const menuLabel = () => t("chat.actions.more");
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [gameActions, setGameActions] = createSignal<HTMLElement>();
  const [sharing, setSharing] = createSignal<StudioListProject>();
  const [renaming, setRenaming] = createSignal<StudioListProject>();
  const [deleting, setDeleting] = createSignal<StudioListProject>();
  const find = (id: string | null) => props.projects.find((project) => project.id === id);
  const rename = () => (props.onRename ? (id: string) => setRenaming(find(id)) : undefined);
  const remove = () => (props.onDelete ? (id: string) => setDeleting(find(id)) : undefined);
  const canOpenHistory = () => !!props.onHistory && !props.historyOpen;
  const selectedProject = () => find(props.selected);
  const canShareNow = () => !!props.onShare && props.hasGame && !props.historyOpen;
  const pageName = () => {
    if (listOnly()) return t("app.gameStudio.projects");
    return selectedProject()?.name ?? newLabel();
  };
  const hasGameActions = () => canOpenHistory() || (!!props.onShare && !canShareNow()) || !!props.onSaveApp;
  const hasProjectActions = () => !!rename() || !!remove();
  const slot = (id: string | null) =>
    id !== null && props.selected === id && !props.historyOpen ? gameActions() : undefined;
  return (
    <main class="studio-page" data-list={listShown() ? "" : undefined}>
      <PageHeader title={t("app.rail.gameStudio")} hideTitle frame="window" class="studio-header">
        <Show when={hasList()}>
          <div class="studio-list-controls">
            <IconButton
              type="button"
              class="studio-list-toggle"
              variant="ghost"
              label={listLabel()}
              aria-expanded={listExpanded()}
              aria-controls={STUDIO_LIST_ID}
              onClick={toggleList}
            >
              <PanelLeft aria-hidden="true" />
            </IconButton>
            <Show when={!listShown() && props.selected !== null}>
              <IconButton type="button" variant="ghost" label={newLabel()} onClick={() => select(null)}>
                <Plus aria-hidden="true" />
              </IconButton>
            </Show>
          </div>
          <span class="studio-page-name" dir="auto">
            {pageName()}
          </span>
        </Show>
        <Show when={showsProject()}>
          <div class="studio-project-actions">
            <div ref={setGameActions} class="studio-game-actions" />
            <Show when={canShareNow()}>
              <LabelTooltip content={t("app.gameStudio.share")}>
                <LabelTooltipTrigger
                  as={Button}
                  type="button"
                  variant="secondary"
                  size="sm"
                  class="studio-share-button"
                  aria-label={t("settings.profile.share.action")}
                  onClick={() => setSharing(selectedProject())}
                >
                  <Share2 aria-hidden="true" />
                  <span>{t("settings.profile.share.action")}</span>
                </LabelTooltipTrigger>
              </LabelTooltip>
            </Show>
            <Show when={hasGameActions() || hasProjectActions()}>
              <DropdownMenu.Root placement="bottom-end" gutter={4} modal={false} onOpenChange={setMenuOpen}>
                <LabelTooltip content={menuLabel()} disabled={menuOpen()}>
                  <DropdownMenu.Trigger
                    as={LabelTooltipTrigger}
                    class={buttonVariants({ variant: "ghost", size: "icon-sm", class: "ui-icon-button" })}
                    aria-label={menuLabel()}
                  >
                    <Ellipsis aria-hidden="true" />
                  </DropdownMenu.Trigger>
                </LabelTooltip>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content class="studio-game-menu" aria-label={menuLabel()}>
                    <Show when={canOpenHistory()}>
                      <DropdownMenu.Item onSelectAfterClose={() => props.onHistory?.()}>
                        <History aria-hidden="true" />
                        <span>{t("app.gameStudio.history")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <Show when={props.onShare && !canShareNow()}>
                      <DropdownMenu.Item onSelectAfterClose={() => setSharing(selectedProject())}>
                        <Share2 aria-hidden="true" />
                        <span>{t("app.gameStudio.share")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <Show when={props.onSaveApp}>
                      <DropdownMenu.Item
                        onSelectAfterClose={() => {
                          if (props.selected) props.onSaveApp?.(props.selected);
                        }}
                      >
                        <Download aria-hidden="true" />
                        <span>{t("app.gameStudio.saveApp")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <Show when={hasGameActions() && hasProjectActions()}>
                      <DropdownMenu.Separator />
                    </Show>
                    <Show when={rename()}>
                      <DropdownMenu.Item onSelectAfterClose={() => setRenaming(selectedProject())}>
                        <Pencil aria-hidden="true" />
                        <span>{t("common.rename")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <Show when={remove()}>
                      <DropdownMenu.Item
                        class="ui-action-menu-danger"
                        onSelectAfterClose={() => setDeleting(selectedProject())}
                      >
                        <Trash2 aria-hidden="true" />
                        <span>{t("common.delete")}</span>
                      </DropdownMenu.Item>
                    </Show>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </Show>
            <Show when={!props.historyOpen}>
              <IconButton
                type="button"
                class="studio-preview-toggle"
                variant="ghost"
                label={previewLabel()}
                aria-expanded={previewExpanded()}
                aria-controls={`studio-preview-${props.selected}`}
                onClick={props.onTogglePreview}
              >
                <PanelRight aria-hidden="true" />
              </IconButton>
            </Show>
          </div>
        </Show>
      </PageHeader>
      <Show when={listShown()}>
        <StudioProjectList
          projects={props.projects}
          selected={props.selected}
          states={props.states}
          onSelect={select}
          onRename={rename()}
          onDelete={remove()}
        />
      </Show>
      <For each={props.panels}>
        {(id) => (
          <div class="studio-panel" hidden={props.selected !== id || listOnly()} inert={props.selected !== id}>
            <GameActionsSlot value={() => slot(id)}>{props.renderProject(id)}</GameActionsSlot>
          </div>
        )}
      </For>
      <Show when={props.onShare && sharing()} keyed>
        {(project) => (
          <ShareGameDialog
            project={project}
            onShare={async (kind, id) => (await props.onShare?.(kind, id)) ?? { kind: "unavailable" }}
            onClose={() => setSharing(undefined)}
          />
        )}
      </Show>
      <Show when={props.onRename && renaming()} keyed>
        {(project) => (
          <RenameProjectDialog
            project={project}
            onRename={async (id, name) => (await props.onRename?.(id, name)) ?? false}
            onClose={() => setRenaming(undefined)}
          />
        )}
      </Show>
      <Show when={props.onDelete && deleting()} keyed>
        {(project) => (
          <DeleteProjectDialog
            project={project}
            onDelete={async (id) => (await props.onDelete?.(id)) ?? false}
            onClose={() => setDeleting(undefined)}
          />
        )}
      </Show>
    </main>
  );
}

export function GameStudio(props: {
  projectCount: number;
  idea: string;
  files: StudioFileControls;
  focusRequest: number;
  sending: boolean;
  sendShortcut: SendShortcut;
  modelPicker: StudioModelPicker | undefined;
  voice?: AgentDockChatVoice | undefined;
  onDraftChange: (value: string) => void;
  onOpenStarter: (app: StudioStarterApp) => void;
  onSend: () => void;
}) {
  const { t } = useText();
  const idle = () => !props.voice || props.voice.phase === "idle";
  const busy = () => props.sending || !idle();
  const [exampleHidden, setExampleHidden] = createSignal(false);
  const example = () => {
    const idea = EXAMPLE_IDEAS[props.projectCount % EXAMPLE_IDEAS.length];
    return idea && !busy() && !exampleHidden() && !hasStudioFiles(props.files) ? t(idea) : null;
  };
  const drop = createStudioDrop(
    () => props.sending,
    (files) => props.files.onAdd(files),
  );
  return (
    <section
      class="studio-body"
      aria-label={t("app.gameStudio.question")}
      onDragOver={drop.onDragOver}
      onDragLeave={drop.onDragLeave}
      onDrop={drop.onDrop}
    >
      <div class="studio-start">
        <img class="studio-hero" src={controller} alt="" draggable={false} />
        <Badge>{t("app.gameStudio.experimental")}</Badge>
        <h1>{t("app.gameStudio.question")}</h1>
        <StudioComposer
          id="game-studio"
          draft={props.idea}
          placeholder={t(props.voice ? "app.gameStudio.placeholder" : "app.gameStudio.typeIdea")}
          suggestion={example()}
          onDismissSuggestion={() => setExampleHidden(true)}
          focusRequest={props.focusRequest}
          sendShortcut={props.sendShortcut}
          modelLocked={busy()}
          sending={props.sending}
          disabled={props.sending}
          files={props.files}
          dropping={drop.dropping()}
          voice={props.voice}
          modelPicker={props.modelPicker}
          onDraftChange={props.onDraftChange}
          onSend={props.onSend}
        />
        <h2>{t("app.gameStudio.starters")}</h2>
        <StudioStarters disabled={busy()} onOpen={props.onOpenStarter} />
      </div>
    </section>
  );
}
