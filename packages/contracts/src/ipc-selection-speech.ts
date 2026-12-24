import type { GlobalShortcutKey } from "./ipc-global-shortcut";
import {
  type ElevenLabsSpeechVoice,
  isElevenLabsSpeechVoice,
  isSpeechModelId,
  isSpeechSpeed,
  isSpeechVoice,
  isXaiSpeechVoice,
  type SpeechKeyProvider,
  type SpeechLanguage,
  type SpeechModelId,
  type SpeechSpeed,
  type SpeechVoice,
  type XaiSpeechVoice,
} from "./ipc-voice";
import { isDynamicRecord } from "./runtime-values";

export const SELECTION_SPEECH_LIMIT = 100_000;

export function isSelectionSpeechId(id: unknown): id is number {
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0;
}

export interface SelectionSpeechPart {
  id: number;
  text: string;
}

export interface SelectionSpeechControls {
  modelId: SpeechModelId;
  speed: SpeechSpeed;
  voice: SpeechVoice;
  elevenLabsVoice: ElevenLabsSpeechVoice;
  xaiVoice: XaiSpeechVoice;
}

export type SelectionSpeechKeys = Record<SpeechKeyProvider, boolean>;

export function parseSelectionSpeechControls(value: unknown): SelectionSpeechControls | null {
  if (
    !isDynamicRecord(value) ||
    !isSpeechModelId(value.modelId) ||
    !isSpeechSpeed(value.speed) ||
    !isSpeechVoice(value.voice) ||
    !isElevenLabsSpeechVoice(value.elevenLabsVoice) ||
    !isXaiSpeechVoice(value.xaiVoice)
  )
    return null;
  const { modelId, speed, voice, elevenLabsVoice, xaiVoice } = value;
  return { modelId, speed, voice, elevenLabsVoice, xaiVoice };
}

export interface SelectionSpeechConfiguration {
  shortcut: GlobalShortcutKey | null;
  controls: SelectionSpeechControls | null;
  keepLoaded: boolean;
}

export interface SelectionSpeechChange extends SelectionSpeechControls {
  id: number;
}

export interface SelectionSpeechRequest extends SelectionSpeechPart, SelectionSpeechControls {
  language: SpeechLanguage | null;
}

export const SELECTION_SPEECH_OUTCOMES = ["finished", "failed"] as const;

export interface SelectionSpeechResult {
  id: number;
  outcome: (typeof SELECTION_SPEECH_OUTCOMES)[number];
}

export interface SelectionSpeechLevel {
  id: number;
  level: number;
}

export function isSpeechLevel(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1;
}

export const SELECTION_POPUP_BUTTON_SIZE = 36;
export const SELECTION_POPUP_WIDTH = SELECTION_POPUP_BUTTON_SIZE * 3;
export const SELECTION_POPUP_GROWTH = {
  width: 264 - SELECTION_POPUP_WIDTH,
  height: 48 - SELECTION_POPUP_BUTTON_SIZE,
} as const;

export interface SelectionPopupState {
  id: number;
  reading: boolean;
  level?: number;
  origin?: { x: number; y: number };
  closing?: true;
}

export const SELECTION_POPUP_ACTIONS = ["read", "stop", "settings", "dismiss", "enter", "leave"] as const;

export interface SelectionPopupAction {
  id: number;
  action: (typeof SELECTION_POPUP_ACTIONS)[number];
}
