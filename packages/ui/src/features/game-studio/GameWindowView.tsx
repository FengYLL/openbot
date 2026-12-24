import type { JSX } from "@solidjs/web";
import { createSignal } from "solid-js";
import { PageHeader } from "../window/PageHeader";
import { GameActionsSlot } from "./game-actions-slot";

export function GameWindowView(props: { title: string; windowButtons: boolean; children: JSX.Element }) {
  const [actions, setActions] = createSignal<HTMLElement>();
  return (
    <main class="game-window" data-window-buttons={props.windowButtons ? "" : undefined}>
      <PageHeader title={props.title} class="game-window-header">
        <div class="game-window-actions" ref={setActions} />
      </PageHeader>
      <GameActionsSlot value={actions}>{props.children}</GameActionsSlot>
    </main>
  );
}
