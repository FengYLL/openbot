import type { SpeechAudio, VoiceServerModels, VoiceServerRoutes } from "./ipc";
import { VOICE_SERVER_LIMITS } from "./ipc";
import { isDynamicRecord, isString } from "./runtime-values";

const OPENAI_VOICES = ["alloy", "ash", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer"];

const GROQ_ORPHEUS_VOICES: ReadonlyMap<string, readonly string[]> = new Map([
  ["canopylabs/orpheus-v1-english", ["autumn", "diana", "hannah", "austin", "daniel", "troy"]],
  ["canopylabs/orpheus-arabic-saudi", ["abdullah", "aisha", "fahad", "sultan", "lulwa", "noura"]],
]);
const GROQ_ORPHEUS_INPUT_LENGTH = 200;

export const VOICE_SERVER_VOICE_PATHS = ["audio/voices", "audio/speech/voices"] as const;

const TRANSCRIPTION_MODEL = /whisper|transcri|stt|asr|parakeet|scribe|canary|sensevoice|speech-to-text/i;
const SPEECH_MODEL = /tts|kokoro|piper|orpheus|xtts|kitten|chatterbox|melo|zonos|supertonic|text-to-speech/i;
const REALTIME_ONLY_MODEL = /(?:^|\/)gpt-(?:[^/]*[-_.])?(?:realtime|live)(?:[-_.]|$)/i;

export function voiceServerModelLists(
  body: unknown,
): { transcription: string[]; speech: string[]; other: string[] } | null {
  if (!isDynamicRecord(body) || !Array.isArray(body.data)) return null;
  const transcription: string[] = [];
  const speech: string[] = [];
  const other: string[] = [];
  for (const entry of body.data) {
    if (!isDynamicRecord(entry) || !isString(entry.id)) continue;
    const id = entry.id.trim();
    if (!id || id.length > VOICE_SERVER_LIMITS.name) continue;
    const task = isString(entry.task) ? entry.task : "";
    const route =
      task === "automatic-speech-recognition"
        ? transcription
        : task === "text-to-speech"
          ? speech
          : REALTIME_ONLY_MODEL.test(id)
            ? null
            : TRANSCRIPTION_MODEL.test(id)
              ? transcription
              : SPEECH_MODEL.test(id)
                ? speech
                : other;
    if (route && !route.includes(id) && route.length < VOICE_SERVER_LIMITS.entries) route.push(id);
  }
  return { transcription, speech, other };
}

export function voiceServerVoiceNames(body: unknown): string[] {
  const list = Array.isArray(body)
    ? body
    : isDynamicRecord(body) && Array.isArray(body.voices)
      ? body.voices
      : isDynamicRecord(body) && Array.isArray(body.data)
        ? body.data
        : [];
  const names: string[] = [];
  for (const entry of list) {
    const name = isString(entry)
      ? entry
      : isDynamicRecord(entry)
        ? [entry.voice_id, entry.id, entry.name].find(isString)
        : undefined;
    const trimmed = name?.trim();
    if (!trimmed || trimmed.length > VOICE_SERVER_LIMITS.name || names.includes(trimmed)) continue;
    names.push(trimmed);
    if (names.length >= VOICE_SERVER_LIMITS.entries) break;
  }
  return names;
}

export type VoiceServerRoute = "transcription" | "speech";

export function voiceServerModelChoices(
  models: VoiceServerModels,
  route: VoiceServerRoute,
): { options: string[]; other: boolean } {
  const recognized = models[route];
  return recognized.length > 0 ? { options: recognized, other: false } : { options: models.other, other: true };
}

export function voiceServerVoiceChoices(models: VoiceServerModels, speechModel: string | null): readonly string[] {
  if (models.voices.length > 0) return models.voices;
  if (!speechModel) return [];
  return GROQ_ORPHEUS_VOICES.get(speechModel) ?? OPENAI_VOICES;
}

export function voiceServerSpeechChoice(
  models: VoiceServerModels,
  speechModel: string | null,
  voice: string | null,
): Pick<VoiceServerRoutes, "speechModel" | "voice"> {
  const voices = voiceServerVoiceChoices(models, speechModel);
  return { speechModel, voice: voice && voices.includes(voice) ? voice : (voices[0] ?? null) };
}

export function voiceServerSpeechInputs(speechModel: string, text: string): string[] {
  if (!GROQ_ORPHEUS_VOICES.has(speechModel) || text.length <= GROQ_ORPHEUS_INPUT_LENGTH) return [text];
  const inputs: string[] = [];
  let rest = text.trim();
  while (rest.length > GROQ_ORPHEUS_INPUT_LENGTH) {
    const end = speechInputEnd(rest.slice(0, GROQ_ORPHEUS_INPUT_LENGTH + 1));
    inputs.push(rest.slice(0, end).trimEnd());
    rest = rest.slice(end).trimStart();
  }
  if (rest) inputs.push(rest);
  return inputs;
}

function speechInputEnd(window: string): number {
  const limit = window.length - 1;
  for (const boundary of [/[.!?…؟](?=\s)/gu, /[,;:،؛](?=\s)/gu, /\S(?=\s)/gu]) {
    const last = Array.from(window.matchAll(boundary)).at(-1);
    const end = last ? last.index + last[0].length : 0;
    if (end > limit / 2) return end;
  }
  return /[\uD800-\uDBFF]/u.test(window.charAt(limit - 1)) ? limit - 1 : limit;
}

export function joinSpeechAudio(parts: readonly SpeechAudio[]): SpeechAudio | null {
  const [first] = parts;
  if (!first || parts.some((part) => part.sampleRate !== first.sampleRate)) return null;
  if (parts.length === 1) return first;
  const pcm = new Uint8Array(parts.reduce((length, part) => length + part.pcm.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    pcm.set(part.pcm, offset);
    offset += part.pcm.byteLength;
  }
  return { pcm, sampleRate: first.sampleRate };
}

export function fitVoiceServerRoutes(routes: VoiceServerRoutes, models: VoiceServerModels): VoiceServerRoutes {
  const known = (list: readonly string[], value: string | null) => (value && list.includes(value) ? value : null);
  const pick = (route: VoiceServerRoute, value: string | null) =>
    known(voiceServerModelChoices(models, route).options, value) ?? models[route][0] ?? null;
  const transcriptionModel = pick("transcription", routes.transcriptionModel);
  const { speechModel, voice } = voiceServerSpeechChoice(models, pick("speech", routes.speechModel), routes.voice);
  const dictation =
    (routes.dictation || (!routes.transcriptionModel && models.transcription.length > 0)) && !!transcriptionModel;
  const speech = (routes.speech || (!routes.speechModel && models.speech.length > 0)) && !!speechModel && !!voice;
  return { dictation, speech, transcriptionModel, speechModel, voice };
}

const PUNCTUATED_TRANSCRIPTION_SAMPLES: Readonly<Record<string, string>> = {
  ar: "سأقرأ التقرير صباح الغد، ثم أرسل لك ملاحظاتي. الجزء الثاني يحتاج إلى وقت أطول، لذلك يمكننا أن نتحدث عنه يوم الجمعة.",
  de: "Ich lese den Bericht morgen früh, und dann schicke ich dir meine Notizen. Der zweite Teil braucht mehr Zeit, also können wir am Freitag darüber sprechen.",
  en: "I will read the report tomorrow morning, and then I will send you my notes. The second part needs more time, so we can talk about it on Friday.",
  es: "Leeré el informe mañana por la mañana y luego te enviaré mis notas. La segunda parte necesita más tiempo, así que podemos hablar de ella el viernes.",
  fr: "Je lirai le rapport demain matin, puis je t'enverrai mes notes. La deuxième partie demande plus de temps, donc nous pourrons en parler vendredi.",
  he: "אקרא את הדוח מחר בבוקר, ואחר כך אשלח לך את ההערות שלי. החלק השני דורש יותר זמן, אז נוכל לדבר עליו ביום שישי.",
  it: "Leggerò il rapporto domani mattina, poi ti manderò i miei appunti. La seconda parte richiede più tempo, quindi possiamo parlarne venerdì.",
  ja: "明日の朝、報告書を読んで、それからメモを送ります。後半はもう少し時間がかかるので、金曜日に話しましょう。",
  ko: "내일 아침에 보고서를 읽고, 그다음에 메모를 보낼게요. 두 번째 부분은 시간이 더 필요해서, 금요일에 이야기할 수 있어요.",
  nl: "Ik lees het rapport morgenochtend, en daarna stuur ik je mijn aantekeningen. Het tweede deel kost meer tijd, dus we kunnen er vrijdag over praten.",
  pl: "Przeczytam raport jutro rano, a potem wyślę ci moje notatki. Druga część wymaga więcej czasu, więc możemy o niej porozmawiać w piątek.",
  pt: "Vou ler o relatório amanhã de manhã, e depois envio as notas. A segunda parte precisa de mais tempo, por isso podemos falar sobre ela na sexta-feira.",
  ru: "Я прочитаю отчёт завтра утром, а потом отправлю тебе свои заметки. Вторая часть требует больше времени, поэтому мы можем обсудить её в пятницу.",
  tr: "Raporu yarın sabah okuyacağım, sonra notlarımı sana göndereceğim. İkinci bölüm daha fazla zaman istiyor, bu yüzden cuma günü konuşabiliriz.",
};

const PROMPTLESS_TRANSCRIPTION_MODEL = /diarize/i;

export function voiceTranscriptionPrompt(model: string, language: string | null): string | null {
  if (!language || PROMPTLESS_TRANSCRIPTION_MODEL.test(model)) return null;
  return PUNCTUATED_TRANSCRIPTION_SAMPLES[language] ?? null;
}

const SENTENCE_BREAK = /(?<=[.?!…؟](?:\s?[\p{Pe}\p{Pf}"'“])*)\s+|(?<=[。？！])\s*/gu;
const PROMPT_ECHO_SIMILARITY = 0.87;

function lastSentenceStart(text: string): number {
  const breaks = Array.from(text.matchAll(SENTENCE_BREAK), (match) => match.index + match[0].length);
  return breaks.filter((end) => end < text.length).at(-1) ?? 0;
}

function spokenCharacters(sentence: string): string[] {
  return Array.from(sentence.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, ""));
}

function editDistance(from: readonly string[], to: readonly string[]): number {
  let previous = Array.from({ length: to.length + 1 }, (_, index) => index);
  for (const [row, character] of from.entries()) {
    const current = [row + 1];
    for (const [column, other] of to.entries()) {
      const replaced = (previous[column] ?? 0) + (character === other ? 0 : 1);
      const removed = (previous[column + 1] ?? 0) + 1;
      const added = (current[column] ?? 0) + 1;
      current.push(Math.min(replaced, removed, added));
    }
    previous = current;
  }
  return previous[to.length] ?? 0;
}

function isPromptEcho(sentence: readonly string[], sample: readonly string[], similarity: number): boolean {
  const longest = Math.max(sentence.length, sample.length);
  const allowedEdits = longest * (1 - similarity);
  if (Math.abs(sentence.length - sample.length) > allowedEdits) return false;
  return editDistance(sentence, sample) <= allowedEdits;
}

export function transcriptWithoutPromptEcho(text: string, prompt: string | null): string {
  if (!prompt) return text;
  const samples = prompt.split(SENTENCE_BREAK).map(spokenCharacters);
  let kept = text;
  while (kept) {
    const start = lastSentenceStart(kept);
    const sentence = spokenCharacters(kept.slice(start));
    const similarity = start === 0 ? 1 : PROMPT_ECHO_SIMILARITY;
    if (sentence.length === 0 || !samples.some((sample) => isPromptEcho(sentence, sample, similarity))) break;
    kept = kept.slice(0, start).trimEnd();
  }
  return kept;
}

export function shortVoiceServerModel(model: string | null): string {
  if (!model) return "";
  return model.split("/").pop() || model;
}

export function voiceServerHost(address: string): string {
  try {
    return new URL(address).host;
  } catch {
    return "?";
  }
}

export function decodeVoiceServerWav(wav: Uint8Array): SpeechAudio | null {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (offset: number) => String.fromCharCode(...wav.subarray(offset, offset + 4));
  if (wav.byteLength < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let format: { code: number; channels: number; sampleRate: number; bits: number } | null = null;
  let offset = 12;
  while (offset + 8 <= wav.byteLength) {
    const id = tag(offset);
    const declared = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (id === "fmt " && declared >= 16 && start + 16 <= wav.byteLength) {
      const code = view.getUint16(start, true);
      format = {
        code:
          code === 0xfffe && declared >= 26 && start + 26 <= wav.byteLength ? view.getUint16(start + 24, true) : code,
        channels: view.getUint16(start + 2, true),
        sampleRate: view.getUint32(start + 4, true),
        bits: view.getUint16(start + 14, true),
      };
    } else if (id === "data") {
      if (!format) return null;
      const end = declared === 0 || start + declared > wav.byteLength ? wav.byteLength : start + declared;
      return toMonoPcm16(view, start, end, format);
    }
    offset = start + declared + (declared % 2);
  }
  return null;
}

function toMonoPcm16(
  view: DataView,
  start: number,
  end: number,
  format: { code: number; channels: number; sampleRate: number; bits: number },
): SpeechAudio | null {
  const { code, channels, sampleRate, bits } = format;
  const pcm16 = code === 1 && bits === 16;
  const float32 = code === 3 && bits === 32;
  if ((!pcm16 && !float32) || channels < 1 || channels > 8 || sampleRate < 8_000 || sampleRate > 192_000) return null;
  const frameBytes = (bits / 8) * channels;
  const frames = Math.floor((end - start) / frameBytes);
  const output = new Uint8Array(frames * 2);
  const out = new DataView(output.buffer);
  for (let frame = 0; frame < frames; frame += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      const at = start + frame * frameBytes + channel * (bits / 8);
      sum += pcm16 ? view.getInt16(at, true) / 32_768 : view.getFloat32(at, true);
    }
    const sample = Math.max(-1, Math.min(1, sum / channels));
    out.setInt16(frame * 2, Math.round(sample * 32_767), true);
  }
  return { pcm: output, sampleRate };
}

export function encodeVoiceServerWav(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const wav = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(wav.buffer);
  const text = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) wav[offset + index] = value.charCodeAt(index);
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + pcm.byteLength, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, pcm.byteLength, true);
  wav.set(pcm, 44);
  return wav;
}
