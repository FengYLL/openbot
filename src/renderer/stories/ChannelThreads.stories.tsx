import type { Channel, ChannelMessage } from "@openbot/contracts/ipc";
import { onSettled } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import type { MockChannelSeed } from "../src/preview/mock-channels";
import { THREAD_OPTIONS } from "./agent-threads-fixtures";
import { createAppDom, openChat, PrototypeApp } from "./prototype-support";
import "./agent-threads-story.css";

const CHANNEL_ID = "video-studio";
const AUTHORS: Record<string, ChannelMessage["author"]> = {
  you: { kind: "member", id: "local", name: "You" },
  chief: { kind: "agent", id: "chief", name: "Chief" },
  research: { kind: "agent", id: "research", name: "Research" },
  sales: { kind: "agent", id: "sales", name: "Sales Outbound" },
};

function messages(channelId: string, rows: readonly (readonly [author: string, time: string, text: string])[]) {
  return rows.flatMap(([name, time, text], index): ChannelMessage[] => {
    const author = AUTHORS[name];
    if (!author) return [];
    const id = `${channelId}-${index + 1}`;
    return [
      {
        id,
        channelId,
        sequence: index + 1,
        author,
        taskId: null,
        superseded: false,
        message: {
          id,
          author: author.kind === "agent" ? "assistant" : "user",
          text,
          createdAt: `2026-08-19T${time}:00.000Z`,
          status: "completed",
        },
      },
    ];
  });
}

const CHANNEL: Channel = {
  id: CHANNEL_ID,
  name: "Video studio",
  title: "Short videos for the autumn launch",
  instructions: "Plan, write and check each short video before it goes out.",
  members: [{ agentId: "chief" }, { agentId: "research" }, { agentId: "sales" }],
  leadAgentId: "chief",
  archived: false,
  revision: 1,
  createdAt: "2026-08-18T08:00:00.000Z",
};

const thread = (
  id: string,
  name: string,
  rows: Parameters<typeof messages>[1],
  fields: Partial<Channel> = {},
): MockChannelSeed => ({
  channel: { ...CHANNEL, id, name, parentChannelId: CHANNEL_ID, ...fields },
  messages: messages(id, rows),
});

const MAIN: MockChannelSeed = {
  channel: CHANNEL,
  messages: messages(CHANNEL_ID, [
    ["you", "08:02", "Four shorts this week. Each one has its own brief in the shared folder."],
    ["chief", "08:03", "I read the briefs. Research checks the facts, Sales Outbound writes the hooks."],
    ["chief", "09:40", "All four have a first script. Each one has its own thread now."],
  ]),
};

const THREADS: MockChannelSeed[] = [
  thread("short-1", "Short 1: the one-person shop", [
    ["you", "08:10", "Short 1: how one person runs a shop with three agents. 30 seconds."],
    ["sales", "08:34", "Hook: “Three coworkers. One desk.”"],
    ["you", "09:02", "Approved. Please write the captions."],
    ["sales", "09:20", "The captions are in `short-1-captions.srt`."],
  ]),
  thread("short-2", "Short 2: your files", [
    ["you", "08:12", "Short 2: what happens to your files. Show that they stay on the computer."],
    ["research", "08:31", "I checked the privacy page. Chats and files stay on the computer that runs OpenBot."],
    ["sales", "08:52", "Hook: “Your files never leave this desk.”"],
    ["research", "09:05", "“Never” is too strong. The model provider still gets the text of a request."],
  ]),
  thread("short-3", "Short 3: many threads or one long chat", [
    ["you", "08:20", "Short 3: compare us with one long chat. Keep it fair."],
    ["research", "08:58", "I have three points where one long chat is better. They are in the brief."],
  ]),
  thread(
    "short-0",
    "Short 0: the teaser",
    [
      ["you", "07:20", "A teaser of ten seconds."],
      ["sales", "07:58", "The teaser is ready."],
    ],
    { archived: true },
  ),
];

function ChannelThreadsApp(props: { channels: MockChannelSeed[] }) {
  localStorage.removeItem("openbot:channel-thread-tabs:v1");
  const app = createAppDom();
  onSettled(() => {
    const root = app.dom.root;
    if (!root) return;
    const observer = new MutationObserver(() => {
      if (openChat(root, CHANNEL_ID)) observer.disconnect();
    });
    observer.observe(root, { subtree: true, childList: true });
    return () => observer.disconnect();
  });
  return (
    <div class="agent-threads-story" ref={app.attach}>
      <PrototypeApp options={{ ...THREAD_OPTIONS, channels: props.channels }} />
    </div>
  );
}

const meta = {
  title: "Conversation/Channel threads",
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Threads: Story = { render: () => <ChannelThreadsApp channels={[MAIN, ...THREADS]} /> };

export const NoThreads: Story = { render: () => <ChannelThreadsApp channels={[MAIN]} /> };
