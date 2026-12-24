import { ConfirmDialog } from "@openbot/ui";
import { type ComponentProps, createSignal, Show } from "solid-js";
import { ProviderModelPicker } from "../../components/ProviderModelPicker";
import { useText } from "../../text";
import { type AgentDockChatVoice, AgentDockComposer } from "../agent-dock/AgentDockChat";
import type { SendShortcut } from "../conversation/send-shortcut";
import { StudioFileButton, type StudioFileControls, StudioFileRow } from "./StudioFiles";

export type StudioModelPicker = ComponentProps<typeof ProviderModelPicker>;

export function StudioComposer(props: {
  id: string;
  draft: string;
  placeholder: string;
  suggestion: string | null;
  onDismissSuggestion: () => void;
  focusRequest: number;
  sendShortcut: SendShortcut;
  modelLocked: boolean;
  sending: boolean;
  disabled: boolean;
  files: StudioFileControls;
  dropping: boolean;
  voice?: AgentDockChatVoice | undefined;
  modelPicker: StudioModelPicker | undefined;
  onStop?: (() => void) | undefined;
  onDraftChange: (value: string) => void;
  onSend: () => void;
}) {
  const { t } = useText();
  const pickerLocked = () => props.modelLocked || (!!props.voice && props.voice.phase !== "idle");
  const stop = () => {
    const onStop = props.onStop;
    return onStop && { label: t("app.gameStudio.stopWork"), onStop };
  };
  const [confirmingFast, setConfirmingFast] = createSignal(false);
  const fastNeedsConfirmation = () => confirmingFast() && props.modelPicker?.provider === "claude";
  const speedChange = () => (props.modelPicker?.onFastModeChange ? changeSpeed : undefined);
  function changeSpeed(fastMode: boolean, ultrafast: boolean) {
    if (fastMode && props.modelPicker?.provider === "claude") setConfirmingFast(true);
    else props.modelPicker?.onFastModeChange?.(fastMode, ultrafast);
  }
  return (
    <div
      class="studio-prompt"
      data-recording={props.voice?.phase === "recording" ? "" : undefined}
      data-dropping={props.dropping ? "" : undefined}
    >
      <AgentDockComposer
        chatId={props.id}
        agents={[]}
        draft={props.draft}
        placeholder={props.placeholder}
        suggestion={props.suggestion}
        onDismissSuggestion={props.onDismissSuggestion}
        focusRequest={props.focusRequest}
        sendShortcut={props.sendShortcut}
        sending={props.sending || props.files.uploads.length > 0}
        hasFiles={props.files.attached.length > 0}
        files={<StudioFileRow files={props.files} sending={props.sending} />}
        disabled={props.disabled}
        onPasteFiles={async (files) => {
          props.files.onAdd(files);
          return undefined;
        }}
        voice={props.voice}
        stop={stop()}
        onDraftChange={props.onDraftChange}
        onSend={props.onSend}
        keepActionsDuringVoice
        actions={
          <>
            <StudioFileButton disabled={props.disabled} onAdd={props.files.onAdd} />
            <div class="studio-model">
              <Show when={props.modelPicker}>
                {(picker) => (
                  <ProviderModelPicker
                    {...picker()}
                    compact
                    portalClass="studio-model-popover"
                    ariaLabel={t("provider.picker.model")}
                    disabled={pickerLocked()}
                    onFastModeChange={speedChange()}
                  />
                )}
              </Show>
            </div>
          </>
        }
      />
      <ConfirmDialog
        open={fastNeedsConfirmation()}
        tone="default"
        title={t("composer.fastMode.confirmTitle")}
        description={t("composer.fastMode.confirmDescription")}
        confirmLabel={t("composer.fastMode.confirm")}
        onConfirm={() => {
          setConfirmingFast(false);
          props.modelPicker?.onFastModeChange?.(true, false);
        }}
        onCancel={() => setConfirmingFast(false)}
      />
    </div>
  );
}
