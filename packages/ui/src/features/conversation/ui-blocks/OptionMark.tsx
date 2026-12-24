import { Check } from "@openbot/ui";
import { Show } from "solid-js";

export function OptionMark(props: { number: number; checked: boolean; multiple?: boolean | undefined }) {
  return (
    <span class="ui-block-mark" aria-hidden="true">
      <Show
        when={props.checked}
        fallback={
          <Show when={props.multiple} fallback={props.number}>
            <span class="ui-block-option-box" />
          </Show>
        }
      >
        <Check class="ui-block-option-check" />
      </Show>
    </span>
  );
}
