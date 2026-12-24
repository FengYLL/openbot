import type {
  GameProblem,
  SaveGameAppResult,
  StudioShareInput,
  StudioStarterApp,
} from "@openbot/contracts/game-studio";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type {
  AgentStatus,
  ClientAgentModelOption,
  ClientAgentSummary,
  CreateAgentInput,
  CustomProviderSummary,
  ServerSummary,
} from "@openbot/contracts/ipc";
import { STUDIO_HISTORY_CAPABILITY } from "@openbot/contracts/team-protocol/studio-history-v1";
import { STUDIO_SHARE_CAPABILITY } from "@openbot/contracts/team-protocol/studio-share-v1";
import { toast } from "@openbot/ui";
import { findModelOption } from "@openbot/ui/components/provider-accounts";
import type { CreationPreference, DevelopmentCreation } from "@openbot/ui/features/agents/agent-creation-model";
import { createFirstAgentDraft } from "@openbot/ui/features/agents/FirstAgentSetup";
import { GameStudio, StudioFrame } from "@openbot/ui/features/game-studio/GameStudio";
import { STARTERS } from "@openbot/ui/features/game-studio/starters";
import type { SidebarAgentState } from "@openbot/ui/features/sidebar/sidebar-types";
import { useText } from "@openbot/ui/text";
import { type ComponentProps, createEffect, createMemo, createSignal, Show, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import { createScopeGuard } from "../../scope-lifetime";
import { deviceSendShortcut } from "../../send-shortcut-preference";
import { type ConversationRuntime, conversationRuntime } from "../conversation/conversation-runtime";
import { serverRoleCanAdminister, serverSupportsCapability } from "../servers/server-capabilities";
import { createNarrowWindow } from "../window/narrow-window";
import { AppStudioProject } from "./AppStudioProject";
import { createGameEngineStatus } from "./game-engine-status";
import { savedAppProblem, trackedShare, trackedStudioAction } from "./game-studio-analytics";
import type { GameStudioDraft, StudioModelChoice } from "./game-studio-draft";
import { GAME_STUDIO_PROMPT } from "./game-studio-prompt";
import { resolveStudioModel } from "./studio-model";
import type { StudioProject, StudioProjectPort } from "./studio-project-port";
import { readStudioListHidden, writeStudioListHidden } from "./studio-projects-storage";
import { createStudioVoice } from "./studio-voice";

const SAVE_PROBLEM_TEXT = {
  offline: "app.gameStudio.saveAppFailed",
  space: "app.gameStudio.computerFull",
  broken: "app.gameStudio.saveAppBroken",
} as const satisfies Record<GameProblem, string>;

function gameTitle(base: string, names: readonly string[]) {
  let name = base;
  for (let index = 2; names.includes(name); index++) name = `${base} ${index}`;
  return name;
}

const READY_PROJECTS = 5;

function newestFirst(projects: readonly StudioProject[]) {
  const time = (project: StudioProject) => (project.updatedAt ? Date.parse(project.updatedAt) : Number.MAX_VALUE);
  return [...projects].sort((first, second) => time(second) - time(first));
}

export interface StudioScreenProps {
  projects: readonly StudioProject[];
  states?: Readonly<Record<string, SidebarAgentState>> | undefined;
  port: StudioProjectPort;
  server: ServerSummary | undefined;
  draft: GameStudioDraft;
  ready: boolean;
  models: ClientAgentModelOption[];
  status: AgentStatus;
  preference: CreationPreference | null;
  development?: DevelopmentCreation | null | undefined;
  customProviders?: readonly CustomProviderSummary[] | undefined;
  agentNames: string[];
  runtime?: ConversationRuntime;
  create: (input: CreateAgentInput) => Promise<ClientAgentSummary>;
  onCreated: (agent: ClientAgentSummary) => void;
  onConnect?: (() => void) | undefined;
}

function stillStarting(status: AgentStatus) {
  return (
    status.phase === "idle" ||
    status.phase === "starting" ||
    status.phase === "restarting" ||
    !!status.providers?.some(({ state }) => state === "checking" || state === "not-started")
  );
}

export function GameStudioScreen(props: StudioScreenProps) {
  const { t, errorMessage } = useText();
  const draft = untrack(() => props.draft);
  const narrow = createNarrowWindow();
  const [listHidden, setListHidden] = createSignal(readStudioListHidden());
  function hideList(hidden: boolean) {
    setListHidden(hidden);
    writeStudioListHidden(hidden);
  }
  const [historyId, setHistoryId] = createSignal<string | null>(null);
  const supportsHistory = () =>
    props.ready && !!props.server && serverSupportsCapability(props.server, STUDIO_HISTORY_CAPABILITY);
  const supportsShare = () =>
    props.ready && !!props.server && serverSupportsCapability(props.server, STUDIO_SHARE_CAPABILITY);
  const projectIds = createMemo(() => new Set(props.projects.map((project) => project.id)));
  createEffect(
    () => {
      const id = draft.state.projectId;
      return !!id && props.ready && props.server?.id === draft.serverId && !projectIds().has(id);
    },
    (missing) => {
      if (missing) draft.selectProject(null);
    },
  );
  const selected = createMemo(() => {
    const id = draft.state.projectId;
    return id && projectIds().has(id) ? id : null;
  });
  const projects = createMemo(() => newestFirst(props.projects));
  const recent = createMemo<readonly string[]>((before = []) => {
    const id = selected();
    const kept = before.filter((project) => project !== id && projectIds().has(project));
    return id ? [id, ...kept].slice(0, READY_PROJECTS) : kept;
  });
  const panels = createMemo(() => [null, ...[...recent()].sort()]);
  async function rename(id: string, name: string) {
    try {
      await props.port.rename(id, name);
      return true;
    } catch (error) {
      actionToast.error(errorMessage(error, t("app.error.actionFailed")));
      return false;
    }
  }
  async function remove(id: string) {
    try {
      await trackedStudioAction("delete", props.server?.kind, () => props.port.remove(id));
      draft.forgetProject(id);
      draft.files.forget(id, conversationRuntime(props).agent);
      return true;
    } catch (error) {
      actionToast.error(errorMessage(error, t("sidebar.delete.failed")));
      return false;
    }
  }
  const [gamesFound, setGamesFound] = createSignal<Readonly<Record<string, boolean>>>({});
  const engine = createGameEngineStatus(untrack(() => props.port.engine));
  async function saveApp(id: string) {
    const save = props.port.saveApp;
    if (!save) return;
    const toastId = `studio-save-${id}`;
    toast.loading(t("app.gameStudio.savingApp"), { id: toastId });
    const result = await trackedStudioAction("save_app", props.server?.kind, () => save(id), savedAppProblem).catch(
      (): SaveGameAppResult => ({ kind: "failed", problem: "broken" }),
    );
    if (result.kind === "saved")
      actionToast.success(t("app.gameStudio.savedApp", { name: result.name }), { id: toastId });
    else if (result.kind === "empty") actionToast.warning(t("app.gameStudio.saveAppEmpty"), { id: toastId });
    else actionToast.error(t(SAVE_PROBLEM_TEXT[result.problem]), { id: toastId });
  }
  function share(kind: StudioShareInput["kind"], agentId: string) {
    const input = { kind, agentId };
    return trackedShare(input, props.server?.kind, () => props.port.share(input));
  }
  const historyOpen = () => selected() !== null && historyId() === selected() && supportsHistory();
  const canDelete = () => props.ready && serverRoleCanAdminister(props.server);
  const showStarter = () => selected() === null || draft.state.sending;
  const renderProject = (id: string | null) => {
    if (id === null) {
      return (
        <Show when={showStarter()}>
          <NewStudioProject {...props} />
        </Show>
      );
    }
    const active = () => selected() === id;
    return (
      <AppStudioProject
        {...props}
        id={id}
        active={active()}
        downloading={engine().downloading}
        building={engine().building.includes(id)}
        problem={engine().problems[id]}
        previewOpen={draft.previewOpen(id)}
        historyOpen={active() && historyOpen()}
        onCloseHistory={() => setHistoryId(null)}
        hasGame={gamesFound()[id]}
        onGameFound={(found) => setGamesFound((games) => ({ ...games, [id]: found }))}
      />
    );
  };
  return (
    <StudioFrame
      projects={projects()}
      selected={selected()}
      states={props.states}
      panels={panels()}
      narrow={narrow()}
      listHidden={listHidden()}
      onListHiddenChange={hideList}
      onSelect={draft.selectProject}
      previewOpen={draft.previewOpen()}
      onTogglePreview={draft.togglePreview}
      historyOpen={historyOpen()}
      onHistory={supportsHistory() ? () => setHistoryId(selected()) : undefined}
      onShare={supportsShare() ? share : undefined}
      hasGame={gamesFound()[selected() ?? ""] === true}
      onSaveApp={props.ready && props.port.saveApp ? (id) => void saveApp(id) : undefined}
      onRename={props.ready ? rename : undefined}
      onDelete={canDelete() ? remove : undefined}
      renderProject={renderProject}
    />
  );
}

function NewStudioProject(props: StudioScreenProps) {
  const { t, errorMessage, locale } = useText();
  const mounted = createScopeGuard();
  const draft = untrack(() => props.draft);
  const [focusRequest, setFocusRequest] = createSignal(1);
  const focus = () => setFocusRequest((request) => request + 1);
  const files = draft.files.controls(
    null,
    untrack(() => conversationRuntime(props).agent),
  );
  const selected = createMemo<StudioModelChoice | null>(
    () => draft.state.model ?? resolveStudioModel(props.preference, props.models, props.status, props.development),
  );
  const picker = createMemo<ComponentProps<typeof GameStudio>["modelPicker"]>(() => {
    const selection = selected();
    if (!selection) return undefined;
    const { provider, model } = selection;
    const option = findModelOption(props.models, props.status.providers, provider, model);
    return {
      provider,
      value: model,
      modelOptions: props.models,
      agentStatus: props.status,
      customProviders: props.customProviders,
      reasoningEffort: selection.reasoningEffort ?? option?.defaultReasoningEffort,
      onReasoningEffortChange: (reasoningEffort) => draft.selectModel({ ...selection, reasoningEffort }),
      fastMode: selection.fastMode,
      ultrafast: selection.ultrafast,
      onFastModeChange: (fastMode, ultrafast) => draft.selectModel({ ...selection, fastMode, ultrafast }),
      onChange: (nextModel, nextProvider, _account, reasoningEffort) =>
        draft.selectModel({
          ...(nextProvider === provider ? selection : {}),
          provider: nextProvider,
          model: nextModel,
          reasoningEffort,
        }),
    };
  });

  function readyModel() {
    const model = selected();
    const option = model && findModelOption(props.models, props.status.providers, model.provider, model.model);
    if (!model || !option) return;
    return {
      provider: model.provider,
      model: model.model,
      ...(model.reasoningEffort ? { reasoningEffort: model.reasoningEffort } : {}),
      ...(model.fastMode && option.fastServiceTier
        ? {
            fastMode: true as const,
            ...(model.ultrafast && option.ultrafastServiceTier ? { ultrafast: true as const } : {}),
          }
        : {}),
    };
  }

  async function send(text: string) {
    const attachmentDraftIds = files.attached.map((file) => file.id);
    const idea = text.trim() || (attachmentDraftIds.length ? t("app.gameStudio.fileIdea") : "");
    if (
      !idea ||
      draft.state.sending ||
      draft.files.adding(null) ||
      !mounted() ||
      props.draft.serverId !== draft.serverId
    )
      return;
    if (idea.length > INPUT_LIMITS.messageText) {
      actionToast.error(t("error.agent.messageTooLong"));
      return;
    }
    const model = readyModel();
    if (!props.ready || !model) {
      if (!props.ready || stillStarting(props.status)) actionToast.warning(t("app.gameStudio.starting"));
      else {
        const connect = props.onConnect;
        actionToast.error(
          t("app.gameStudio.noModel"),
          connect ? { action: { label: t("server.connection.manage"), onClick: connect } } : undefined,
        );
      }
      return;
    }
    await create(t("app.gameStudio.myGame"), {
      ...model,
      initialMessage: idea,
      ...(attachmentDraftIds.length ? { attachmentDraftIds } : {}),
    });
  }

  async function openStarter(app: StudioStarterApp) {
    if (draft.state.sending || !mounted() || props.draft.serverId !== draft.serverId) return;
    if (!props.ready) {
      actionToast.warning(t("app.gameStudio.starting"));
      return;
    }
    const name = t(STARTERS[app].name);
    await create(name, {
      ...readyModel(),
      initialMessage: name,
      starter: { app, language: locale() },
    });
  }

  async function create(title: string, request: Partial<CreateAgentInput> & Pick<CreateAgentInput, "initialMessage">) {
    const { avatarSeed, avatarHue } = createFirstAgentDraft();
    const names = [...props.agentNames, ...props.projects.map((project) => project.name)];
    const input = draft.begin({
      ...request,
      name: gameTitle(title, names),
      avatarSeed,
      avatarHue,
      description: GAME_STUDIO_PROMPT,
      firstRequest: true,
    });
    let createdId: string | undefined;
    try {
      const agent = await trackedStudioAction("create", props.server?.kind, () => props.create(input));
      createdId = agent.id;
      if (mounted() && props.ready && props.draft.serverId === draft.serverId) {
        props.onCreated(agent);
      }
    } catch (error) {
      if (mounted()) {
        actionToast.error(
          createdId ? t("webClient.agent.refreshFailed") : errorMessage(error, t("app.gameStudio.failed")),
        );
        focus();
      }
    } finally {
      draft.finish(createdId);
    }
  }

  const microphone = createStudioVoice(
    draft.serverId ?? "",
    untrack(() => props.runtime),
    {
      seatKey: "game-studio",
      draft: () => draft.state.typed,
      setDraft: draft.change,
      send: (text) => void send(text),
      focus,
    },
    () => draft.state.sending,
  );
  return (
    <GameStudio
      projectCount={props.projects.length}
      idea={draft.state.typed}
      files={files}
      focusRequest={focusRequest()}
      sending={draft.state.sending}
      sendShortcut={deviceSendShortcut()}
      modelPicker={picker()}
      voice={microphone}
      onDraftChange={draft.change}
      onOpenStarter={(app) => void openStarter(app)}
      onSend={() => void send(draft.state.typed)}
    />
  );
}
