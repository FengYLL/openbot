import { AUTOMATIC_VOICE_LANGUAGE, type OpenBotDesktopApi } from "@openbot/contracts/ipc";
import { liveVoiceLanguages } from "@openbot/contracts/team-protocol/live-voice-v1";
import { currentText } from "@openbot/ui/text";
import { shownVoiceLanguage } from "../settings/voice-model-catalog";

export const systemLocales = (): string[] => [currentText().format.locale, ...navigator.languages];

export async function savedVoiceLanguages(
  voice: Pick<OpenBotDesktopApi["voice"], "getSettings" | "getServer">,
): Promise<string[]> {
  try {
    const [settings, server] = await Promise.all([voice.getSettings(), voice.getServer()]);
    const shown = shownVoiceLanguage(settings, server?.routes.dictation === true);
    const englishOnlyModel = shown === "en" && settings.language !== "en";
    const spoken = shown === AUTOMATIC_VOICE_LANGUAGE || englishOnlyModel ? null : shown;
    return liveVoiceLanguages(spoken, settings.preferredLanguages, systemLocales());
  } catch {
    return [];
  }
}
