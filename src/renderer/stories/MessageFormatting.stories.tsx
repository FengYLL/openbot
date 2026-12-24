import type { AvatarColor } from "@openbot/contracts/ipc";
import type { AgentMessage } from "@openbot/ui/data";
import { ChatMessageRow } from "@openbot/ui/features/conversation/ChatMessageRow";
import { For } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { STORY_AGENTS } from "./fixtures";

const REPLY_BODY = [
  "# Release check",
  "",
  "I compared the two builds. The new build is **faster** on every step.",
  "",
  "## Timings",
  "",
  "| Step | Old build | New build | Change |",
  "| --- | ---: | ---: | ---: |",
  "| Install | 41 s | 28 s | -32% |",
  "| Typecheck | 63 s | 52 s | -17% |",
  "| Tests | 118 s | 97 s | -18% |",
  "",
  "### What changed",
  "",
  "- The cache keeps the lockfile hash.",
  "- Tests run on one worker less.",
  "- A table inside a list item:",
  "",
  "  | Area | Owner |",
  "  | --- | --- |",
  "  | Desktop | Ada |",
  "  | Mobile | Lin |",
  "",
  "```ts",
  "// Keep the cache key short.",
  'export const cacheKey = (lockfile: string, retries = 3) => hash(lockfile) + "-v" + retries;',
  "```",
  "",
  "| Feature | Old | New |",
  "| --- | --- | --- |",
  "| Remote cache | — | ✓ |",
  "| Parallel shards | ✓ | ✓ |",
  "",
  "Tell me if you want the full report.",
].join("\n");

const SHORT_BODY = [
  "Here are the owners:",
  "",
  "| Area | Owner |",
  "| --- | --- |",
  "| Desktop | Ada |",
  "| Mobile | Lin |",
].join("\n");

const CODE_BODY = [
  "Run this command first:",
  "",
  "```bash",
  "bun install --frozen-lockfile",
  "bun run test:changed",
  "```",
].join("\n");

const OWN_BODY = [
  "Please check these:",
  "",
  "| Build | Status |",
  "| --- | --- |",
  "| 0.47 | Ready |",
  "| 0.48 | Draft |",
].join("\n");

const PREVIEW_BODY = [
  "Here is the card:",
  "",
  "```html",
  '<div style="padding: 24px; font: 16px sans-serif">Release 0.48 is ready.</div>',
  "```",
].join("\n");

const TABLE_BLOCK = ["| Area | Owner |", "| --- | --- |", "| Desktop | Ada |", "| Mobile | Lin |"].join("\n");

const CODE_BLOCK = [
  "```ts",
  "// Keep the cache key short.",
  'export const cacheKey = (lockfile: string, retries = 3) => hash(lockfile) + "-v" + retries;',
  "```",
].join("\n");

const PREVIEW_BLOCK = [
  "```html",
  '<div style="padding: 24px; font: 16px sans-serif">Release 0.48 is ready.</div>',
  "```",
].join("\n");

const TEXT_BODY = [
  "The report is in `docs/report.md`.",
  "",
  "> The new build is faster on every step.",
  "",
  "Tell me when you are ready.",
].join("\n");

function reply(id: string, body: string): AgentMessage {
  return { id, author: "agent", body, time: "10:02", kind: "text" };
}

const callbacks = { onSelectAgent: fn(), onOpenLink: fn(), onPreview: fn(), onAttachmentAction: fn() };

const meta = {
  title: "Conversation/MessageFormatting",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function Replies(props: { chatColor?: AvatarColor; solid?: boolean }) {
  const [profile] = STORY_AGENTS;
  const agent = profile ? { ...profile, chatColor: props.chatColor } : undefined;
  const author = { kind: "agent" as const, name: "Chief", agent };
  return (
    <main class="foundation-story">
      <ChatMessageRow
        message={{ id: "format-own", author: "you", body: OWN_BODY, time: "10:01", kind: "text" }}
        author={{ kind: "you", name: "You", chatColor: props.chatColor, solidBubble: props.solid }}
        agents={STORY_AGENTS}
        {...callbacks}
      />
      <ChatMessageRow
        message={{ id: "format-own-full", author: "you", body: REPLY_BODY, time: "10:01", kind: "text" }}
        author={{ kind: "you", name: "You", chatColor: props.chatColor, solidBubble: props.solid }}
        agents={STORY_AGENTS}
        {...callbacks}
      />
      <ChatMessageRow message={reply("format-full", REPLY_BODY)} author={author} agents={STORY_AGENTS} {...callbacks} />
      <ChatMessageRow
        message={reply("format-short", SHORT_BODY)}
        author={author}
        agents={STORY_AGENTS}
        {...callbacks}
      />
      <ChatMessageRow message={reply("format-code", CODE_BODY)} author={author} agents={STORY_AGENTS} {...callbacks} />
      <ChatMessageRow
        message={reply("format-preview", PREVIEW_BODY)}
        author={author}
        agents={STORY_AGENTS}
        {...callbacks}
      />
    </main>
  );
}

function SingleBlocks(props: { chatColor?: AvatarColor; solid?: boolean }) {
  const [profile] = STORY_AGENTS;
  const agent = profile ? { ...profile, chatColor: props.chatColor } : undefined;
  return (
    <main class="foundation-story">
      <For each={[CODE_BLOCK, TABLE_BLOCK, PREVIEW_BLOCK, TEXT_BODY]}>
        {(body, index) => (
          <>
            <ChatMessageRow
              message={{ id: `block-own-${index()}`, author: "you", body, time: "10:01", kind: "text" }}
              author={{ kind: "you", name: "You", chatColor: props.chatColor, solidBubble: props.solid }}
              agents={STORY_AGENTS}
              {...callbacks}
            />
            <ChatMessageRow
              message={reply(`block-agent-${index()}`, body)}
              author={{ kind: "agent", name: "Chief", agent }}
              agents={STORY_AGENTS}
              {...callbacks}
            />
          </>
        )}
      </For>
    </main>
  );
}

export const AgentReply: Story = {
  render: () => <Replies />,
};

export const ColoredAgentReply: Story = {
  render: () => <Replies chatColor="#4699fe" />,
};

export const SolidOwnMessage: Story = {
  render: () => <Replies chatColor="#e5489f" solid />,
};

export const LightSolidOwnMessage: Story = {
  render: () => <Replies chatColor="#e5a50a" solid />,
};

export const SingleBlock: Story = {
  render: () => <SingleBlocks />,
};

export const ColoredSingleBlock: Story = {
  render: () => <SingleBlocks chatColor="#4699fe" />,
};

export const SolidSingleBlock: Story = {
  render: () => <SingleBlocks chatColor="#e5489f" solid />,
};
