import { Button, Check, Spinner, TriangleAlert } from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { Match, Show, Switch } from "solid-js";
import { cx } from "../../utils";
import { UiBlockCard } from "./ui-blocks/UiBlockCard";

export interface ChatActionCardAction {
  label: string;
  onClick: () => void;
}

export type ChatActionCardStatus =
  | { kind: "note"; text: string; action?: ChatActionCardAction | undefined }
  | { kind: "busy"; text: string }
  | { kind: "done"; text: string }
  | { kind: "error"; text: string };

export interface ChatActionCardProps {
  icon: JSX.Element;
  eyebrow: string;
  title: string;
  removed?: boolean;
  onOpen?: (() => void) | undefined;
  openLabel?: string;
  status?: ChatActionCardStatus | undefined;
  class?: string;
  children?: JSX.Element;
  elementRef?: (element: HTMLElement) => void;
}

export function ChatActionCard(props: ChatActionCardProps) {
  const openable = () => (props.onOpen && !props.removed ? () => props.onOpen?.() : undefined);
  return (
    <UiBlockCard
      class={cx("chat-action-card", props.class, props.removed && "chat-action-card-removed")}
      status="pending"
      report
      icon={props.icon}
      title={props.title}
      subtitle={props.eyebrow}
      onOpen={openable()}
      openLabel={props.openLabel}
      elementRef={props.elementRef}
    >
      {props.children}
      <ChatActionCardFooter status={props.status} />
    </UiBlockCard>
  );
}

function ChatActionCardFooter(props: { status?: ChatActionCardStatus | undefined }) {
  const kind = () => props.status?.kind;
  const text = () => props.status?.text;
  const action = () => {
    const status = props.status;
    return status?.kind === "note" ? status.action : undefined;
  };
  return (
    <footer class={["chat-action-card-footer", { "chat-action-card-footer-empty": !props.status }]}>
      <Show when={kind() === "note"}>
        <span class="chat-action-card-note">{text()}</span>
      </Show>
      <span class="chat-action-card-status" role="status">
        <Switch>
          <Match when={kind() === "busy"}>
            <Spinner size="sm" />
            {text()}
          </Match>
          <Match when={kind() === "done"}>
            <Check aria-hidden="true" />
            {text()}
          </Match>
        </Switch>
      </span>
      <Show when={kind() === "error"}>
        <span class="chat-action-card-status chat-action-card-error" role="alert">
          <TriangleAlert aria-hidden="true" />
          {text()}
        </span>
      </Show>
      <Show when={action()}>
        {(footerAction) => (
          <Button
            variant="ghost"
            size="xs"
            type="button"
            class="chat-action-card-footer-action"
            onClick={() => footerAction().onClick()}
          >
            {footerAction().label}
          </Button>
        )}
      </Show>
    </footer>
  );
}
