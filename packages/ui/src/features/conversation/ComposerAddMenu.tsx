import {
  CircleDot,
  DropdownMenu,
  LabelTooltip,
  LabelTooltipTrigger,
  MessageCirclePlus,
  MessageCircleQuestionMark,
  Paperclip,
  Plus,
  Puzzle,
  Scan,
  toast,
} from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createSignal, Show } from "solid-js";
import type { AgentProfile } from "../../data";
import { AgentNewChatDialog } from "./AgentNewChatDialog";

export interface ComposerAddMenuProps {
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  disabled: boolean;
  onAttach?: (() => void) | undefined;
  onAskScreen?: (() => void) | undefined;
  onPickSkill?: (() => void) | undefined;
  onTeach?: (() => void) | undefined;
  onSideQuestion?: (() => void) | undefined;
  newChat?:
    | {
        agent: Pick<AgentProfile, "name" | "avatarSeed" | "avatarHue" | "avatarUrl">;
        start: () => Promise<void>;
        disabled?: boolean | undefined;
        working?: boolean | undefined;
      }
    | undefined;
}

export function ComposerAddMenu(props: ComposerAddMenuProps) {
  const { t } = useText();
  const [confirmingNewChat, setConfirmingNewChat] = createSignal(false);
  let skillPickerChosen = false;
  const hasPromptTools = () => Boolean(props.onAskScreen || props.onPickSkill || props.onTeach);
  const hasChatTools = () => Boolean(props.onSideQuestion || props.newChat);
  return (
    <>
      <div class="composer-add-actions">
        <Show when={hasPromptTools() || hasChatTools()}>
          <DropdownMenu.Root
            open={props.open ?? false}
            onOpenChange={(open) => {
              props.onOpenChange?.(open);
              const chosen = skillPickerChosen;
              skillPickerChosen = false;
              if (open || !chosen) return;
              requestAnimationFrame(() =>
                requestAnimationFrame(() => requestAnimationFrame(() => props.onPickSkill?.())),
              );
            }}
            placement="top-start"
            gutter={8}
            modal={false}
          >
            <DropdownMenu.Trigger
              class="composer-button"
              aria-label={t("composer.add.label")}
              disabled={props.disabled}
            >
              <Plus aria-hidden="true" />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content aria-label={t("composer.add.label")}>
                <Show when={props.onAskScreen}>
                  {(ask) => (
                    <DropdownMenu.Item onSelectAfterClose={() => ask()()}>
                      <Scan aria-hidden="true" />
                      <span>{t("agent.screenAsk.title")}</span>
                    </DropdownMenu.Item>
                  )}
                </Show>
                <Show when={props.onPickSkill}>
                  <DropdownMenu.Item
                    onPointerDown={(event) => {
                      if (event.button === 0) skillPickerChosen = true;
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") skillPickerChosen = true;
                    }}
                  >
                    <Puzzle aria-hidden="true" />
                    <span>{t("composer.add.skill")}</span>
                  </DropdownMenu.Item>
                </Show>
                <Show when={props.onTeach}>
                  {(teach) => (
                    <DropdownMenu.Item onSelectAfterClose={() => teach()()}>
                      <CircleDot class="composer-add-record" aria-hidden="true" />
                      <span>{t("composer.add.teach")}</span>
                    </DropdownMenu.Item>
                  )}
                </Show>
                <Show when={hasPromptTools() && hasChatTools()}>
                  <DropdownMenu.Separator />
                </Show>
                <Show when={props.onSideQuestion}>
                  {(open) => (
                    <DropdownMenu.Item
                      onSelectAfterClose={() => {
                        requestAnimationFrame(() => open()());
                      }}
                    >
                      <MessageCircleQuestionMark aria-hidden="true" />
                      <span>{t("conversation.sidePanel.pane.question")}</span>
                    </DropdownMenu.Item>
                  )}
                </Show>
                <Show when={props.newChat}>
                  {(newChat) => (
                    <DropdownMenu.Item
                      disabled={newChat().disabled ?? false}
                      onSelectAfterClose={() => {
                        if (newChat().working) {
                          toast.info(t("agentSettings.newChat.busy"), { id: "agent-new-chat-busy" });
                          return;
                        }
                        setConfirmingNewChat(true);
                      }}
                    >
                      <MessageCirclePlus aria-hidden="true" />
                      <span>{t("composer.newChat.action")}</span>
                    </DropdownMenu.Item>
                  )}
                </Show>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </Show>
        <Show when={props.onAttach}>
          {(attach) => (
            <LabelTooltip content={t("composer.add.files")}>
              <LabelTooltipTrigger
                type="button"
                class="composer-button composer-attach-button"
                aria-label={t("composer.add.files")}
                disabled={props.disabled}
                onClick={() => attach()()}
              >
                <Paperclip aria-hidden="true" />
              </LabelTooltipTrigger>
            </LabelTooltip>
          )}
        </Show>
      </div>
      <Show when={props.newChat}>
        {(newChat) => (
          <AgentNewChatDialog
            agent={newChat().agent}
            open={confirmingNewChat()}
            onClose={() => setConfirmingNewChat(false)}
            start={() => newChat().start()}
          />
        )}
      </Show>
    </>
  );
}
