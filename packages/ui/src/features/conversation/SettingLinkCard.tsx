import { ChevronRight, Settings } from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { UiBlockCard } from "./ui-blocks/UiBlockCard";

export interface SettingLinkCardProps {
  title: string;
  path: readonly string[];
  onOpen?: (() => void) | undefined;
  note?: string | undefined;
  icon?: JSX.Element | undefined;
}

export function SettingLinkCard(props: SettingLinkCardProps) {
  return (
    <UiBlockCard
      class="setting-link-card"
      status="pending"
      report
      icon={props.icon ?? <Settings aria-hidden="true" />}
      title={props.title}
      subtitle={
        <span class="setting-link-path">
          <For each={props.path}>
            {(part, index) => (
              <>
                <Show when={index() > 0}>
                  <ChevronRight class="setting-link-path-chevron" aria-hidden="true" />
                </Show>
                <span>{part}</span>
              </>
            )}
          </For>
        </span>
      }
      onOpen={props.onOpen && (() => props.onOpen?.())}
    >
      <Show when={props.note}>{(note) => <p class="setting-link-note">{note()}</p>}</Show>
    </UiBlockCard>
  );
}
