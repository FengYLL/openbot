import type { UiBlockStatus } from "@openbot/contracts/ui-blocks";
import { Check, Clock3, X } from "@openbot/ui";
import { Show } from "solid-js";

export type ClosedUiBlockStatus = Exclude<UiBlockStatus, "pending">;

const statusIcons = { answered: Check, expired: Clock3, closed: X } as const;

export function StatusMark(props: { status: ClosedUiBlockStatus }) {
  return (
    <Show when={props.status} keyed>
      {(status) => {
        const Icon = statusIcons[status];
        return <Icon class="ui-block-status-mark" data-status={status} aria-hidden="true" />;
      }}
    </Show>
  );
}
