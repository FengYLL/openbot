import {
  DEFAULT_SPEECH_SETTINGS,
  type SelectionSpeechControls,
  SPEECH_MODEL_ID,
  SPEECH_VOICES,
} from "@openbot/contracts/ipc";
import { Heading, ItemGroup } from "@openbot/ui";
import {
  KeyboardShortcutsSettings,
  ReadSelectionSettings,
} from "@openbot/ui/features/settings/KeyboardShortcutsSettings";
import type {
  ShortcutChord,
  ShortcutCommand,
  ShortcutEnvironment,
  ShortcutOverrides,
} from "@openbot/ui/features/settings/keyboard-shortcuts";
import { withShortcut } from "@openbot/ui/features/settings/keyboard-shortcuts";
import { createSignal, Show } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { SpeechSettingsRows } from "../src/features/settings/SpeechSettingsRows";

const VOICES = [...SPEECH_VOICES];

const meta = {
  title: "Settings/Keyboard shortcuts",
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function ShortcutsStory(props: {
  environment: ShortcutEnvironment;
  overrides?: ShortcutOverrides;
  reading?: boolean;
  readAloud?: boolean;
}) {
  const [overrides, setOverrides] = createSignal<ShortcutOverrides>(props.overrides ?? {});
  const [enabled, setEnabled] = createSignal(true);
  const [reading, setReading] = createSignal(props.reading ?? false);
  const [controls, setControls] = createSignal<SelectionSpeechControls>({
    modelId: SPEECH_MODEL_ID,
    speed: 1.25,
    voice: "F1",
    elevenLabsVoice: DEFAULT_SPEECH_SETTINGS.elevenLabsVoice,
    xaiVoice: DEFAULT_SPEECH_SETTINGS.xaiVoice,
  });
  const speech = () =>
    props.environment.browser
      ? undefined
      : {
          enabled: reading(),
          unavailable: null,
          onEnabledChange: setReading,
        };
  const title = () => (props.readAloud ? "Read aloud" : "Keyboard");
  const change = (command: ShortcutCommand, key: ShortcutChord | null) =>
    setOverrides(withShortcut(overrides(), command, key));
  return (
    <main class="foundation-story">
      <Heading as="h1" size="lg">
        {title()}
      </Heading>
      <div class="settings-story-panel">
        <Show
          when={props.readAloud && speech()}
          fallback={
            <KeyboardShortcutsSettings
              environment={props.environment}
              overrides={overrides()}
              screenAsk={
                props.environment.browser
                  ? undefined
                  : {
                      enabled: enabled(),
                      unavailable: null,
                      onEnabledChange: setEnabled,
                    }
              }
              readSelection={speech()}
              onChange={change}
              onResetAll={() => setOverrides({})}
            />
          }
        >
          {(settings) => (
            <ReadSelectionSettings
              environment={props.environment}
              overrides={overrides()}
              readSelection={settings()}
              onChange={(key) => change("readSelection", key)}
            >
              <ItemGroup class="settings-modal-card read-selection-settings">
                <SpeechSettingsRows
                  voice={controls().voice}
                  voices={VOICES}
                  speed={controls().speed}
                  onVoice={(voice) => setControls((current) => ({ ...current, voice }))}
                  onSpeed={(speed) => setControls((current) => ({ ...current, speed }))}
                />
              </ItemGroup>
            </ReadSelectionSettings>
          )}
        </Show>
      </div>
    </main>
  );
}

export const Mac: Story = {
  render: () => <ShortcutsStory environment={{ platform: "darwin", browser: false }} />,
};

export const ReadSelection: Story = {
  render: () => <ShortcutsStory environment={{ platform: "darwin", browser: false }} reading />,
};

export const ReadAloud: Story = {
  render: () => <ShortcutsStory environment={{ platform: "darwin", browser: false }} reading readAloud />,
};

export const ReadAloudOff: Story = {
  render: () => <ShortcutsStory environment={{ platform: "darwin", browser: false }} readAloud />,
};

export const Windows: Story = {
  render: () => <ShortcutsStory environment={{ platform: "win32", browser: false }} />,
};

export const Browser: Story = {
  render: () => <ShortcutsStory environment={{ platform: "darwin", browser: true }} />,
};

export const Changed: Story = {
  render: () => (
    <ShortcutsStory
      environment={{ platform: "darwin", browser: false }}
      overrides={{
        askScreen: { ctrl: false, alt: false, shift: true, meta: true, code: "Space" },
        newThread: { ctrl: false, alt: true, shift: false, meta: true, code: "KeyT" },
      }}
    />
  ),
};
