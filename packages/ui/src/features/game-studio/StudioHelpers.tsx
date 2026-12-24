import type { ConversationSubagent } from "@openbot/contracts/ipc";
import { createMemo, For, Show } from "solid-js";
import { useText } from "../../text";
import { RunStatusIcon } from "../conversation/RunGroup";

const STATE_TEXT = {
  running: "chat.subagents.state.running",
  completed: "chat.subagents.state.completed",
} as const;

type HelperState = keyof typeof STATE_TEXT;

function helperState(helper: ConversationSubagent): HelperState | undefined {
  return helper.status === "running" || helper.status === "completed" ? helper.status : undefined;
}

function plainName(title: string): string {
  const name = title.replaceAll("_", " ").trim();
  return name.charAt(0).toLocaleUpperCase() + name.slice(1);
}

export function StudioHelpers(props: { helpers: readonly ConversationSubagent[] }) {
  const { t } = useText();
  const parts = createMemo(() =>
    props.helpers.flatMap((helper) => {
      const state = helperState(helper);
      const name = plainName(helper.title);
      return state && name ? [{ id: helper.id, name, state }] : [];
    }),
  );
  return (
    <Show when={parts().length > 0}>
      <ul class="studio-helpers">
        <For each={parts()} keyed={(part) => part.id}>
          {(part) => (
            <li data-state={part().state}>
              <RunStatusIcon status={part().state} label={t(STATE_TEXT[part().state])} />
              <span title={part().name}>{part().name}</span>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}
