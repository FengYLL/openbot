import { create } from "zustand";

type SkillSuggestionPress = "pending" | "sent" | "saved";

export const useSkillSuggestionPresses = create<{ presses: ReadonlyMap<string, SkillSuggestionPress> }>(() => ({
  presses: new Map(),
}));

export function setSkillSuggestionPress(key: string, press: SkillSuggestionPress | null): void {
  const presses = new Map(useSkillSuggestionPresses.getState().presses);
  if (press) presses.set(key, press);
  else presses.delete(key);
  useSkillSuggestionPresses.setState({ presses });
}

export function clearSkillSuggestionPresses(): void {
  useSkillSuggestionPresses.setState({ presses: new Map() });
}
