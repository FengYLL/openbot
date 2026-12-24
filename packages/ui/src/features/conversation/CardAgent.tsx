import type { JSX } from "@solidjs/web";
import { createContext, useContext } from "solid-js";
import type { ComposerAgent } from "../../data";
import { agentTint } from "../agents/agent-tint";
import { chatBubbleColor, useBackdropBubbles } from "./BackdropBubbles";

type CardAgentColors = Pick<ComposerAgent, "avatarSeed" | "avatarHue" | "avatarColor" | "avatarUrl" | "chatColor">;

const CardAgentContext = createContext<() => CardAgentColors | undefined>(() => undefined);

export function CardAgent(props: { agent: CardAgentColors | null | undefined; children: JSX.Element }): JSX.Element {
  const outer = useContext(CardAgentContext);
  return <CardAgentContext value={() => props.agent ?? outer()}>{props.children}</CardAgentContext>;
}

export function agentAccentStyle(color: string | undefined): string | undefined {
  return color === undefined ? undefined : `--agent-accent-color: ${color}`;
}

export function useCardAccent() {
  const agent = useContext(CardAgentContext);
  const backdrop = useBackdropBubbles();
  const color = () => {
    const current = agent();
    return current ? (chatBubbleColor(backdrop(), { kind: "agent", agent: current }) ?? agentTint(current)) : undefined;
  };
  return {
    classes: () => ({ "agent-accent": color() !== undefined }),
    style: () => agentAccentStyle(color()),
  };
}
