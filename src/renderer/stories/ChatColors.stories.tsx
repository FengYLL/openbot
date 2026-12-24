import type { AgentPromptQuestion, AvatarColor } from "@openbot/contracts/ipc";
import type { UiBlockSpec } from "@openbot/contracts/ui-blocks";
import { QuestionPromptBubble } from "@openbot/ui/components/QuestionPromptBubble";
import type { AgentMessage } from "@openbot/ui/data";
import { CardAgent } from "@openbot/ui/features/conversation/CardAgent";
import { ChatMessageRow } from "@openbot/ui/features/conversation/ChatMessageRow";
import { CHAT_BUBBLE_STYLES, ownMessageAuthor } from "@openbot/ui/features/conversation/own-bubble";
import { UiBlockingBlock } from "@openbot/ui/features/conversation/ui-blocks/UiBlockingBlock";
import { CHAT_COLOR_PRESETS } from "@openbot/ui/features/settings/ChatColorPicker";
import { For } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { STORY_AGENTS, STORY_ATTACHMENTS } from "./fixtures";

const AGENT_BODY = [
  "I ran `bun run check` and read [the release guide](https://openbot.run/docs).",
  "",
  "> The tag waits for a green build.",
  "",
  "| Step | Owner |",
  "| --- | --- |",
  "| Tag `v0.47.0` | Build |",
  "| Notes | Chief |",
  "",
  "```bash",
  "bun run check",
  "```",
].join("\n");

const OWN_BODY = ["Run `bun run check` again, then tag it.", "", "```ts", "const tag = 'v0.47.0';", "```"].join("\n");

const COLORS: readonly (AvatarColor | undefined)[] = [undefined, "#e5a50a", "#4699fe", "#f75d59"];

function agentMessage(index: number): AgentMessage {
  return {
    id: `chat-color-agent-${index}`,
    author: "agent",
    body: AGENT_BODY,
    time: "10:02",
    kind: "text",
    attachments: STORY_ATTACHMENTS.slice(0, 1),
  };
}

function ownMessage(index: number): AgentMessage {
  return { id: `chat-color-own-${index}`, author: "you", body: OWN_BODY, time: "10:03", kind: "text" };
}

function memberMessage(index: number): AgentMessage {
  return { id: `chat-color-member-${index}`, author: "you", body: OWN_BODY, time: "10:04", kind: "text" };
}

const callbacks = { onSelectAgent: fn(), onOpenLink: fn(), onPreview: fn(), onAttachmentAction: fn() };

const meta = {
  title: "Conversation/ChatColors",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const TintedContent: Story = {
  render: () => (
    <main class="foundation-story">
      <For each={COLORS}>
        {(color, index) => {
          const [agent] = STORY_AGENTS.slice(0, 1).map((profile) => ({ ...profile, chatColor: color }));
          return (
            <>
              <ChatMessageRow
                message={agentMessage(index())}
                author={{ kind: "agent", name: "Chief", agent }}
                agents={STORY_AGENTS}
                {...callbacks}
              />
              <ChatMessageRow
                message={ownMessage(index())}
                author={{ kind: "you", name: "You", chatColor: color }}
                agents={STORY_AGENTS}
                {...callbacks}
              />
              <ChatMessageRow
                message={memberMessage(index())}
                author={{ kind: "member", name: "Ada", chatColor: color }}
                agents={STORY_AGENTS}
                {...callbacks}
              />
            </>
          );
        }}
      </For>
    </main>
  ),
};

export const Presets: Story = {
  render: () => (
    <main class="foundation-story" style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0 24px">
      <For each={CHAT_COLOR_PRESETS}>
        {(preset) => (
          <ChatMessageRow
            message={{
              id: `preset-${preset.value}`,
              author: "you",
              body: `${preset.value} with \`code\``,
              time: "10:03",
              kind: "text",
            }}
            author={{ kind: "you", name: "You", chatColor: preset.value }}
            agents={STORY_AGENTS}
            {...callbacks}
          />
        )}
      </For>
    </main>
  ),
};

export const BubbleStyles: Story = {
  render: () => (
    <main class="foundation-story" style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0 24px">
      <For each={CHAT_BUBBLE_STYLES}>
        {(style) => (
          <div>
            <For each={STORY_AGENTS}>
              {(agent) => (
                <ChatMessageRow
                  message={{
                    id: `bubble-style-${style}-${agent.id}`,
                    author: "you",
                    body: `${style} with ${agent.name}: \`code\` and **bold**`,
                    time: "10:03",
                    kind: "text",
                  }}
                  author={ownMessageAuthor({ name: "You", style, agent, chatColor: undefined })}
                  agents={STORY_AGENTS}
                  {...callbacks}
                />
              )}
            </For>
          </div>
        )}
      </For>
    </main>
  ),
};

const CARD_AGENTS: readonly { avatarColor: AvatarColor; chatColor?: AvatarColor }[] = [
  { avatarColor: "#f75d59" },
  { avatarColor: "#9b6cff" },
  { avatarColor: "#1f3a2c" },
  { avatarColor: "#4699fe", chatColor: "#4699fe" },
  { avatarColor: "#e5a50a", chatColor: "#e5a50a" },
  { avatarColor: "#31cf76", chatColor: "#8a8f98" },
];

const CARD_CHOICE = {
  type: "choice",
  title: "Which room do I book?",
  options: [
    { id: "north", label: "North room" },
    { id: "west", label: "West room" },
    { id: "lab", label: "Lab 2" },
  ],
} satisfies UiBlockSpec;

const CARD_QUESTIONS: AgentPromptQuestion[] = ["Which sign-in do we use?", "When do we release?"].map((question) => ({
  id: question,
  header: question,
  question,
  isSecret: false,
  options: [
    { label: "Session cookies", description: "Best fit for the desktop session." },
    { label: "OAuth only", description: "Require an external identity provider." },
  ],
}));

export const AgentCards: Story = {
  render: () => (
    <main class="foundation-story" style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 32px">
      <For each={CARD_AGENTS}>
        {(colors, index) => {
          const [agent] = STORY_AGENTS.slice(0, 1).map((profile) => ({ ...profile, avatarUrl: null, ...colors }));
          return (
            <CardAgent agent={agent}>
              <div style="display: grid; gap: 12px; align-content: start">
                <ChatMessageRow
                  message={{
                    id: `card-agent-${index()}`,
                    author: "agent",
                    body: "I need two answers before I continue.",
                    time: "10:02",
                    kind: "text",
                  }}
                  author={{ kind: "agent", name: "Chief", agent }}
                  agents={STORY_AGENTS}
                  {...callbacks}
                />
                <QuestionPromptBubble questions={CARD_QUESTIONS} onSubmit={async () => true} onOpenLink={fn()} />
                <UiBlockingBlock spec={CARD_CHOICE} state={{ status: "pending" }} onRespond={fn()} onSkip={fn()} />
                <UiBlockingBlock
                  spec={CARD_CHOICE}
                  state={{
                    status: "answered",
                    response: { actionId: "submit", values: { selected: ["west"] } },
                    outcome: "West room",
                  }}
                  onRespond={fn()}
                />
              </div>
            </CardAgent>
          );
        }}
      </For>
    </main>
  ),
};
