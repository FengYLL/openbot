import { onCleanup } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { TablesScreen } from "../src/features/tables/TablesScreen";
import { desktopTablesCalls } from "../src/features/tables/tables-port";
import { PlatformProvider } from "../src/platform";
import { STORY_AGENTS } from "./fixtures";
import { createMockOpenBot, type MockOpenBotOptions } from "./mock-openbot";

function TablesStory(props: { table?: string; tables?: MockOpenBotOptions["tables"] }) {
  const previousApi = window.openbot;
  const mock = createMockOpenBot(props.tables ? { tables: props.tables } : {});
  window.openbot = mock.api;
  onCleanup(() => {
    mock.dispose();
    window.openbot = previousApi;
  });
  return (
    <PlatformProvider>
      <div style={{ height: "100vh" }}>
        <TablesScreen
          calls={desktopTablesCalls("local")}
          agents={STORY_AGENTS}
          initialTable={props.table}
          onOpenUrl={fn()}
        />
      </div>
    </PlatformProvider>
  );
}

const meta = {
  title: "Tables/Tables page",
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { render: () => <TablesStory table="project_board" /> };
export const ManyRecords: Story = { render: () => <TablesStory table="leads" /> };
export const EmptyTable: Story = { render: () => <TablesStory table="content_plan" /> };
export const NoTables: Story = { render: () => <TablesStory tables={[]} /> };
