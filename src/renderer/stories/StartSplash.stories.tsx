import { LAYERS_LOOKS } from "@openbot/ui/features/account/layers-looks";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { StartSplashStory } from "./start-splash-story";

const meta = {
  title: "Auth/StartSplash",
  component: StartSplashStory,
  args: { look: "blueprint", start: "later", readyAfterMs: 2600 },
  argTypes: {
    look: { control: { type: "inline-radio" }, options: LAYERS_LOOKS },
    start: { control: { type: "inline-radio" }, options: ["later", "first"] },
    readyAfterMs: { control: { type: "range", min: 0, max: 20000, step: 100 } },
  },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof StartSplashStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Blueprint: Story = {};

export const Signal: Story = { args: { look: "signal" } };

export const Sketchbook: Story = { args: { look: "sketch" } };

export const ContourLines: Story = { args: { look: "contour" } };

export const FirstStart: Story = { args: { start: "first" } };

export const SlowStart: Story = { args: { readyAfterMs: 20000 } };
