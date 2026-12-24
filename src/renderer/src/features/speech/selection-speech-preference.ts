import {
  DEFAULT_SPEECH_SETTINGS,
  parseSelectionSpeechControls,
  type SelectionSpeechControls,
  SPEECH_MODEL_ID,
} from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { toast } from "@openbot/ui";
import { currentText } from "@openbot/ui/text";
import { createSignal } from "solid-js";

const CONTROLS_KEY = "openbot:selection-speech-controls";
const KEEP_LOADED_KEY = "openbot:selection-speech-keep-loaded";
const LOCAL_DEFAULTS = {
  modelId: SPEECH_MODEL_ID,
  elevenLabsVoice: DEFAULT_SPEECH_SETTINGS.elevenLabsVoice,
  xaiVoice: DEFAULT_SPEECH_SETTINGS.xaiVoice,
};

function savedControls(): SelectionSpeechControls | null {
  try {
    const saved = JSON.parse(localStorage.getItem(CONTROLS_KEY) ?? "null");
    if (isDynamicRecord(saved)) return parseSelectionSpeechControls({ ...LOCAL_DEFAULTS, ...saved });
  } catch {}
  return null;
}

function savedKeepLoaded(): boolean {
  try {
    return localStorage.getItem(KEEP_LOADED_KEY) === "true";
  } catch {
    return false;
  }
}

const [selectionSpeechControls, setControls] = createSignal(savedControls());
const [selectionModelKeptLoaded, setKeptLoaded] = createSignal(savedKeepLoaded());

export { selectionModelKeptLoaded, selectionSpeechControls };

function save(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    toast.error(currentText().t("settings.voice.saveFailed"));
  }
}

export function saveSelectionModelKeptLoaded(keepLoaded: boolean): void {
  setKeptLoaded(keepLoaded);
  save(KEEP_LOADED_KEY, String(keepLoaded));
}

export function saveSelectionSpeechControls(controls: SelectionSpeechControls): void {
  const next = JSON.stringify(controls);
  if (next === JSON.stringify(selectionSpeechControls())) return;
  setControls(controls);
  save(CONTROLS_KEY, next);
}
