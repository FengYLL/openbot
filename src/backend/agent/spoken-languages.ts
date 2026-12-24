const LANGUAGE_NAMES = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });

const languageNames = (languages: readonly string[] | undefined) =>
  (languages ?? []).flatMap((language) => LANGUAGE_NAMES.of(language) ?? []);

export function spokenLanguagesInstruction(languages: readonly string[] | undefined): string {
  const names = [...new Set(languageNames(languages))];
  if (names.length === 0) return "";
  return (
    ` The user's languages, most used first: ${names.join(", ")}. ` +
    "Take short or unclear speech as one of these languages. " +
    "If the user clearly speaks a different language, follow it."
  );
}
