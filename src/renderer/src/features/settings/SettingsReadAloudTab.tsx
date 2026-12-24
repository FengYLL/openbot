import {
  chosenSpeechVoice,
  cloudSpeechModel,
  isElevenLabsSpeechVoice,
  isSpeechVoice,
  isXaiSpeechVoice,
  type SelectionSpeechControls,
  type SelectionSpeechKeys,
  SPEECH_MODEL_ID,
  type SpeechKeyProvider,
  type SpeechModelId,
  VOICE_KEY_PROVIDER_NAMES,
} from "@openbot/contracts/ipc";
import {
  Button,
  ChevronsUpDown,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  SwitchField,
  toast,
} from "@openbot/ui";
import { ReadSelectionSettings } from "@openbot/ui/features/settings/KeyboardShortcutsSettings";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createUniqueId, onSettled, Show } from "solid-js";
import { screenShortcut, selectionShortcut } from "../../global-shortcut-preference";
import { shortcutEnvironment, useShortcutOverrides } from "../../keyboard-shortcut-preference";
import {
  saveSelectionModelKeptLoaded,
  saveSelectionSpeechControls,
  selectionModelKeptLoaded,
  selectionSpeechControls,
} from "../speech/selection-speech-preference";
import { speechPort } from "../speech/speech-port";
import { SpeechSettingsRows } from "./SpeechSettingsRows";
import type { SettingsVoiceStore } from "./settings-voice-store";
import { VoiceLanguagesDialog } from "./VoiceLanguagesDialog";
import { type ModelState, VoiceModelSheet } from "./VoiceModelPicker";
import { VoiceKeyRow } from "./VoiceModelRow";
import { defaultPreferredLanguages, modelFullName, SPEAK_MODELS, SPEECH_VOICE_OPTIONS } from "./voice-model-catalog";

interface SettingsReadAloudTabProps {
  store: SettingsVoiceStore;
  selectMount?: HTMLElement | undefined;
}

type ReaderPanel = "models" | "languages";

const ignoreFileAction = () => undefined;

function voicePatch(voice: string): Partial<SelectionSpeechControls> {
  if (isSpeechVoice(voice)) return { voice };
  if (isElevenLabsSpeechVoice(voice)) return { elevenLabsVoice: voice };
  return isXaiSpeechVoice(voice) ? { xaiVoice: voice } : {};
}

function ReaderControls(props: SettingsReadAloudTabProps) {
  const { t, format } = useText();
  const modelTitleId = createUniqueId();
  const modelButtonId = createUniqueId();
  const [keys, setKeys] = createSignal<SelectionSpeechKeys | null>(null);
  const [panel, setPanel] = createSignal<ReaderPanel | null>(null);
  const controls = (): SelectionSpeechControls | null => {
    const saved = selectionSpeechControls();
    const chat = props.store.state.speech.settings;
    if (saved || !chat) return saved;
    const { speed, voice, elevenLabsVoice, xaiVoice } = chat;
    return { modelId: SPEECH_MODEL_ID, speed, voice, elevenLabsVoice, xaiVoice };
  };
  const change = (patch: Partial<SelectionSpeechControls>) => {
    const current = controls();
    if (current) saveSelectionSpeechControls({ ...current, ...patch });
  };
  const languages = createMemo(
    () =>
      props.store.state.settings?.preferredLanguages ??
      defaultPreferredLanguages([format.locale, ...navigator.languages]),
  );
  const voice = (): string | null => {
    const current = controls();
    return current && chosenSpeechVoice(current);
  };
  const modelId = () => controls()?.modelId ?? SPEECH_MODEL_ID;
  const provider = () => cloudSpeechModel(modelId())?.provider;
  const needsKey = (name: SpeechKeyProvider) => keys()?.[name] === false;
  const modelName = () => {
    const model = SPEAK_MODELS.find((candidate) => candidate.id === modelId());
    return model ? modelFullName(model) : "";
  };
  const modelState = (id: SpeechModelId): ModelState => {
    const cloud = cloudSpeechModel(id);
    return {
      phase: null,
      progress: null,
      message: null,
      chosen: modelId() === id,
      needsKey: cloud ? needsKey(cloud.provider) : false,
    };
  };

  const readKeys = () =>
    speechPort()
      .selectionSpeech.keys()
      .then(setKeys, () => toast.error(t("settings.voice.loadFailed")));
  onSettled(() => {
    void readKeys();
  });

  return (
    <>
      <ItemGroup class="settings-modal-card read-selection-settings">
        <Item data-settings-row="settings.readAloud.voice.title" class="settings-modal-row settings-speech-row">
          <ItemContent>
            <ItemTitle id={modelTitleId}>{t("settings.voice.model.title")}</ItemTitle>
            <Show when={provider()} keyed>
              {(name) => (
                <ItemDescription>
                  {t("settings.readAloud.cloudNotice", { provider: VOICE_KEY_PROVIDER_NAMES[name] })}
                </ItemDescription>
              )}
            </Show>
          </ItemContent>
          <ItemActions>
            <Button
              id={modelButtonId}
              class="read-aloud-model-button"
              variant="outline"
              size="sm"
              type="button"
              aria-haspopup="dialog"
              aria-labelledby={`${modelTitleId} ${modelButtonId}`}
              disabled={!controls()}
              onClick={() => setPanel("models")}
            >
              <span class="ui-select-value">{modelName()}</span>
              <span class="ui-select-trigger-icon">
                <ChevronsUpDown aria-hidden="true" />
              </span>
            </Button>
          </ItemActions>
        </Item>
        <Show when={keys() && provider()} keyed>
          {(name) => (
            <VoiceKeyRow
              providerName={VOICE_KEY_PROVIDER_NAMES[name]}
              saved={!needsKey(name)}
              onSave={async (key) => {
                const saved = await props.store.saveSpeechApiKey(name, key);
                if (saved) await readKeys();
                return saved;
              }}
              onRemove={() => void props.store.removeSpeechApiKey(name).then(readKeys)}
            />
          )}
        </Show>
        <SpeechSettingsRows<string>
          voice={voice()}
          voices={SPEECH_VOICE_OPTIONS[provider() ?? "local"]}
          speed={controls()?.speed ?? 1}
          disabled={!controls()}
          selectMount={props.selectMount}
          onVoice={(voice) => change(voicePatch(voice))}
          onSpeed={(speed) => change({ speed })}
        />
        <Show when={!provider()}>
          <SwitchField
            data-settings-row="settings.readAloud.keepLoaded.title"
            checked={selectionModelKeptLoaded()}
            onChange={saveSelectionModelKeptLoaded}
            label={t("settings.readAloud.keepLoaded.title")}
            description={t("settings.readAloud.keepLoaded.description")}
          />
        </Show>
      </ItemGroup>
      <Show when={panel()}>
        <VoiceModelSheet<SpeechModelId>
          kind="read"
          models={SPEAK_MODELS}
          languages={languages()}
          state={modelState}
          onUse={(id) => {
            change({ modelId: id });
            setPanel(null);
          }}
          onDownload={ignoreFileAction}
          onCancel={ignoreFileAction}
          onRemove={ignoreFileAction}
          onEditLanguages={() => setPanel("languages")}
          onClose={() => setPanel(null)}
        />
      </Show>
      <Show when={panel() === "languages"}>
        <VoiceLanguagesDialog
          chosen={languages()}
          onChange={(next) => props.store.setPreferredLanguages(next)}
          onClose={() => setPanel("models")}
        />
      </Show>
    </>
  );
}

export function SettingsReadAloudTab(props: SettingsReadAloudTabProps): JSX.Element {
  const overrides = useShortcutOverrides();
  const environment = shortcutEnvironment();
  return (
    <Show when={selectionShortcut.settings()}>
      {(settings) => (
        <ReadSelectionSettings
          environment={environment}
          overrides={overrides()}
          screenAsk={screenShortcut.settings()}
          readSelection={settings()}
          onChange={selectionShortcut.change}
        >
          <ReaderControls store={props.store} selectMount={props.selectMount} />
        </ReadSelectionSettings>
      )}
    </Show>
  );
}
