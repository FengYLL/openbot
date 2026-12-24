import type { AccountUsage, AgentProviderStatus } from "@openbot/contracts/ipc";
import { UsageReadingCard } from "@openbot/ui/features/conversation/UsageReadingCard";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

const inMinutes = (minutes: number) => Math.round(Date.now() / 1_000) + minutes * 60;

const USAGE: AccountUsage = {
  limits: [
    {
      id: "codex",
      primary: { usedPercent: 38, windowDurationMins: 300, resetsAt: inMinutes(192) },
      secondary: { usedPercent: 55, windowDurationMins: 10_080, resetsAt: inMinutes(4_380) },
    },
    {
      id: "claude",
      primary: { usedPercent: 91, windowDurationMins: 300, resetsAt: inMinutes(74) },
      secondary: { usedPercent: 64, windowDurationMins: 10_080, resetsAt: inMinutes(2_940) },
    },
    {
      id: "claude",
      accountId: "account-studio",
      primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: inMinutes(251) },
      secondary: { usedPercent: 29, windowDurationMins: 10_080, resetsAt: inMinutes(7_620) },
    },
    {
      id: "grok",
      primary: null,
      secondary: { usedPercent: 78, windowDurationMins: 10_080, resetsAt: inMinutes(1_500) },
    },
    { id: "antigravity", primary: null, secondary: null, readFailed: true },
  ],
};

const PROVIDERS: AgentProviderStatus[] = [
  {
    id: "claude",
    state: "available",
    version: "2.1.356",
    message: null,
    email: null,
    accounts: [
      { id: "default", label: "Personal", email: null, state: "connected", message: null },
      { id: "account-studio", label: "Northwind Studio", email: null, state: "connected", message: null },
    ],
  },
];

const meta = {
  title: "Conversation/Usage reading card",
  render: (args) => (
    <main style={{ width: "min(560px, 100vw)", padding: "var(--openbot-space-4)" }}>
      <UsageReadingCard {...args} />
    </main>
  ),
  args: { usage: USAGE, providers: PROVIDERS },
  parameters: { layout: "centered", a11y: { test: "error" } },
} satisfies Meta<Parameters<typeof UsageReadingCard>[0]>;

export default meta;
type Story = StoryObj<typeof meta>;

export const SeveralAccounts: Story = {};

export const WithoutAccountNames: Story = { args: { providers: undefined } };
