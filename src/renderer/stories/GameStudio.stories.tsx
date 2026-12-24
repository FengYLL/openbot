import {
  GAME_STUDIO_PROFILE,
  type StudioStarter,
  type StudioStarterApp,
  type StudioVersion,
  THREE_LIBRARY_TAG,
  WEB_GAME_FILE,
} from "@openbot/contracts/game-studio";
import {
  CONVERSATION_SUBAGENTS_ITEM_TYPE,
  type ConversationSubagent,
  conversationSubagentsText,
  type FilePreview,
  type ServerSummary,
  type WorkspaceDirectory,
} from "@openbot/contracts/ipc";
import {
  AGENT_FIRST_REQUEST_CAPABILITY,
  TEAM_AGENT_CREATE_MODEL_CAPABILITY,
} from "@openbot/contracts/team-protocol/current";
import { STUDIO_HISTORY_CAPABILITY } from "@openbot/contracts/team-protocol/studio-history-v1";
import { STUDIO_SHARE_CAPABILITY } from "@openbot/contracts/team-protocol/studio-share-v1";
import { TEAM_PROTOCOL_V10 } from "@openbot/contracts/team-protocol/v10";
import { WORKSPACE_DIRECTORY_CAPABILITY } from "@openbot/contracts/team-protocol/workspace-directory-v1";
import rocketPicture from "@openbot/ui/assets/game-studio/starter-rocket.webp?inline";
import { currentText } from "@openbot/ui/text";
import { onCleanup, untrack } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { studioStarterPage } from "../../backend/agent/studio-starter-page";
import farmPage from "../../backend/agent/studio-starters/farm.html?raw";
import foxPage from "../../backend/agent/studio-starters/fox.html?raw";
import racerPage from "../../backend/agent/studio-starters/racer.html?raw";
import rocketPage from "../../backend/agent/studio-starters/rocket.html?raw";
import { THREE_LIBRARY_FILE } from "../../main/three-game-library";
import { App } from "../src/App";
import { skipStartupSplash } from "../src/AppView";
import { createMockOpenBot, type MockOpenBotOptions } from "../src/preview/mock-openbot";
import { OpenBotPlayground } from "../src/preview/OpenBotPlayground";
import { requireFixture, STORY_AGENT_SUMMARIES, STORY_SERVERS, STORY_SNAPSHOTS } from "./fixtures";

const rocketId = "project-1";
const STARTER_PAGES: Readonly<Record<StudioStarterApp, string>> = {
  farm: farmPage,
  fox: foxPage,
  racer: racerPage,
  rocket: rocketPage,
};

function starChaser(limit: number) {
  return `<!doctype html>
<style>
  body { margin: 0; overflow: hidden; font: bold 5vmin system-ui; color: white; }
  body::before { content: ""; position: fixed; inset: 0; background: midnightblue url("${rocketPicture}") center / cover; filter: ${limit === 3 ? "grayscale(1)" : "none"}; }
  output { position: absolute; inset: 4% auto auto 3%; padding: 1vmin 4vmin; background: rgb(0 0 42 / 80%); border-radius: 6vmin; }
  button { position: absolute; translate: -50% -50%; border: 0; background: transparent; color: gold; font: bold 16vmin system-ui; cursor: pointer; text-shadow: 0 0 1vmin midnightblue; }
</style>
<output id="score"></output>
<button id="star">★</button>
<script>
  const spots = [[65, 36], [28, 62], [44, 30], [73, 72], [25, 45]];
  let n = 0;
  function show() {
    const won = n === ${limit};
    const [left, top] = won ? [50, 50] : spots[n];
    score.textContent = n + " / ${limit}";
    star.textContent = won ? "↻" : "★";
    star.style.left = left + "%";
    star.style.top = top + "%";
  }
  star.onclick = () => { n = n === ${limit} ? 0 : n + 1; show(); };
  show();
</script>`;
}

function webGameFolder(size: number, modifiedAt: number): WorkspaceDirectory {
  return {
    name: currentText().t("files.agent.workspace"),
    root: ".",
    path: ".",
    parentPath: null,
    truncated: false,
    entries: [{ kind: "file", name: WEB_GAME_FILE, path: WEB_GAME_FILE, size, modifiedAt }],
  };
}

function webGamePreview(html: string): FilePreview {
  const bytes = new TextEncoder().encode(html);
  return { name: WEB_GAME_FILE, size: bytes.length, bytes, mimeType: "text/html", previewKind: "text" };
}

async function starterPage(starter: StudioStarter) {
  const page = studioStarterPage(STARTER_PAGES[starter.app], starter);
  if (!THREE_LIBRARY_TAG.test(page)) return page;
  const response = await fetch(`./${THREE_LIBRARY_FILE}`);
  if (!response.ok) throw new Error("The 3D library of App Studio is not ready.");
  const library = await response.text();
  return page.replace(THREE_LIBRARY_TAG, () => `<script>${library}</script>`);
}

function serveStarters({ agent }: ReturnType<typeof createMockOpenBot>["api"]) {
  const { createAgent, previewWorkspaceFile, listWorkspaceDirectory } = agent;
  const opened = new Map<string, { file: FilePreview; openedAt: number }>();
  agent.createAgent = async (input, serverId) => {
    const created = await createAgent(input, serverId);
    const { starter } = input;
    if (starter) {
      const file = webGamePreview(await starterPage(starter));
      opened.set(created.id, { file, openedAt: Date.now() });
    }
    return created;
  };
  agent.listWorkspaceDirectory = async (input, serverId) => {
    const app = opened.get(input.agentId);
    return app ? webGameFolder(app.file.size, app.openedAt) : listWorkspaceDirectory(input, serverId);
  };
  agent.previewWorkspaceFile = async (input, serverId) =>
    opened.get(input.agentId)?.file ?? previewWorkspaceFile(input, serverId);
}

function createStudioMock(options?: MockOpenBotOptions) {
  const mock = createMockOpenBot(options);
  serveStarters(mock.api);
  if (!options?.agents?.some((project) => project.id === rocketId)) return mock;
  const { agent, gameStudio } = mock.api;
  const { previewWorkspaceFile, listWorkspaceDirectory } = agent;
  const { history } = gameStudio;
  const id = (number: number) => String(number).padStart(40, "0");
  const savedAt = Date.now();
  const versions: StudioVersion[] = [
    { id: id(2), number: 2, savedAt, messageId: "rocket-request" },
    { id: id(1), number: 1, savedAt: savedAt - 3_600_000 },
  ];
  const games = new Map([
    [id(1), starChaser(3)],
    [id(2), starChaser(5)],
  ]);
  const current = () => requireFixture(versions[0], "Current version");
  const file = () => webGamePreview(requireFixture(games.get(current().id), "Game"));
  agent.listWorkspaceDirectory = async (input, serverId) =>
    input.agentId === rocketId
      ? webGameFolder(file().size, current().savedAt)
      : listWorkspaceDirectory(input, serverId);
  agent.previewWorkspaceFile = async (input, serverId) =>
    input.agentId === rocketId && input.path === WEB_GAME_FILE ? file() : previewWorkspaceFile(input, serverId);
  gameStudio.history = async (input, serverId) => {
    if (input.agentId !== rocketId) return history(input, serverId);
    if (input.kind === "list")
      return { kind: "versions", items: versions.slice(), older: false, busy: false, canRestore: true };
    const game = games.get(input.version);
    if (!game) return { kind: "unavailable" };
    if (input.kind === "preview") return { kind: "web", html: game };
    if (current().id !== input.current) return { kind: "changed" };
    const number = versions.length + 1;
    const version = id(number);
    games.set(version, game);
    versions.unshift({ id: version, number, savedAt: Date.now(), restoredFrom: Number(input.version) });
    return { kind: "restored", version, previous: input.current };
  };
  return mock;
}

function savedProjects(): MockOpenBotOptions {
  const { t } = currentText();
  const template = requireFixture(STORY_AGENT_SUMMARIES[0], "Story agent");
  const projects = [t("app.gameStudio.fox"), t("app.gameStudio.rocket"), t("app.gameStudio.farm")].map(
    (name, index) => ({
      ...template,
      id: `project-${index}`,
      threadId: `thread-project-${index}`,
      name,
      description: GAME_STUDIO_PROFILE,
      preview: "",
      updatedAt: new Date(Date.now() - (index + 1) * 3_600_000).toISOString(),
    }),
  );
  const protocol = { minimum: TEAM_PROTOCOL_V10, maximum: TEAM_PROTOCOL_V10 };
  const team = requireFixture(STORY_SERVERS[1], "Story remote server");
  const joined = (server: ServerSummary, capabilities: string[]): ServerSummary => ({
    ...server,
    compatibility: {
      localAppVersion: "preview",
      hostAppVersion: "preview",
      localProtocol: protocol,
      hostProtocol: protocol,
      negotiatedProtocol: TEAM_PROTOCOL_V10,
      capabilities,
    },
  });
  const withoutStudio = [
    AGENT_FIRST_REQUEST_CAPABILITY,
    TEAM_AGENT_CREATE_MODEL_CAPABILITY,
    WORKSPACE_DIRECTORY_CAPABILITY,
  ];
  return {
    agents: [...STORY_AGENT_SUMMARIES, ...projects],
    snapshots: {
      ...STORY_SNAPSHOTS,
      [rocketId]: {
        agentId: rocketId,
        threadId: `thread-${rocketId}`,
        revision: 1,
        activeTurnId: null,
        messages: [
          {
            id: "rocket-request",
            author: "user",
            text: t("app.gameStudio.rocketHomework"),
            status: "completed",
            createdAt: new Date().toISOString(),
          },
          {
            id: "rocket-reply",
            author: "assistant",
            text: "Your rocket game is ready. Move with the arrow keys and catch the stars.",
            status: "completed",
            createdAt: new Date().toISOString(),
          },
        ],
      },
    },
    servers: [
      STORY_SERVERS[0],
      joined(team, [...withoutStudio, STUDIO_HISTORY_CAPABILITY, STUDIO_SHARE_CAPABILITY]),
      joined({ ...team, id: "team-without-studio", name: "Research server" }, withoutStudio),
    ],
  };
}

function GameStudioInApp(props: { options?: MockOpenBotOptions }) {
  skipStartupSplash();
  const { name, more } = untrack(() => {
    const { t } = currentText();
    return { name: t("app.rail.gameStudio"), more: t("app.rail.more") };
  });
  const enter = (item: HTMLElement) =>
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
  const observer = new MutationObserver(() => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(".window-rail-button")];
    const button = buttons.find((item) => item.getAttribute("aria-label") === name);
    if (button) {
      observer.disconnect();
      button.click();
      return;
    }
    const menu = buttons.find((item) => item.getAttribute("aria-label") === more);
    if (!menu) return;
    if (menu.getAttribute("aria-expanded") !== "true") {
      enter(menu);
      return;
    }
    const item = [...document.querySelectorAll<HTMLElement>('.window-rail-more-menu [role="menuitem"]')].find(
      (option) => option.textContent?.trim() === name,
    );
    if (!item) return;
    observer.disconnect();
    enter(item);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  onCleanup(() => observer.disconnect());
  return (
    <OpenBotPlayground
      options={props.options}
      dependencies={{ createMock: createStudioMock, renderApp: () => <App /> }}
    />
  );
}

const meta = {
  title: "Features/App Studio",
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const StartWithAnIdea: Story = {
  name: "Start with an idea",
  render: () => <GameStudioInApp />,
};

export const SavedProjects: Story = {
  name: "Saved projects",
  render: () => <GameStudioInApp options={untrack(savedProjects)} />,
};

function projectWithHelpers(): MockOpenBotOptions {
  const options = savedProjects();
  const snapshot = requireFixture(options.snapshots?.[rocketId], "Rocket snapshot");
  const turnId = "rocket-turn";
  const startedAt = new Date().toISOString();
  const helper = (id: string, title: string, status: ConversationSubagent["status"]): ConversationSubagent => ({
    id,
    title,
    agentType: null,
    prompt: null,
    status,
    startedAt,
    endedAt: status === "running" ? null : startedAt,
    steps: [],
    error: null,
  });
  const subagents = [
    helper("rocket", "drawing_the_rocket", "completed"),
    helper("stars", "Making the stars and the planets that move behind the rocket", "running"),
    helper("sounds", "Making the sounds", "running"),
  ];
  return {
    ...options,
    runtimeSnapshot: {
      agents: [],
      activeTurns: [{ agentId: rocketId, threadId: snapshot.threadId ?? "rocket-thread", turnId }],
      work: [],
      latestMessages: [],
      attentionComplete: true,
      pendingPrompts: [],
      pendingApprovals: [],
      pendingBrowserTakeovers: [],
      failedTurns: [],
    },
    snapshots: {
      ...options.snapshots,
      [rocketId]: {
        ...snapshot,
        activeTurnId: turnId,
        messages: [
          ...snapshot.messages.filter((message) => message.author === "user"),
          {
            id: `${turnId}:subagents`,
            turnId,
            author: "assistant",
            source: "assistant",
            itemType: CONVERSATION_SUBAGENTS_ITEM_TYPE,
            text: conversationSubagentsText(subagents),
            subagents,
            createdAt: startedAt,
            status: "completed",
          },
        ],
      },
    },
  };
}

export const HelpersAtWork: Story = {
  name: "Helpers at work",
  render: () => <GameStudioInApp options={untrack(projectWithHelpers)} />,
};
