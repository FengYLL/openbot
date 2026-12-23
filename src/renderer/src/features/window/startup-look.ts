import { LAYERS_LOOKS, type LayersLook } from "@openbot/ui/features/account/layers-looks";

const STORAGE_KEY = "openbot:startup-look";
const FIRST_LOOK = LAYERS_LOOKS[0];

function lookAfter(shown: string | null): LayersLook {
  const at = LAYERS_LOOKS.findIndex((look) => look === shown);
  return LAYERS_LOOKS[(at + 1) % LAYERS_LOOKS.length] ?? FIRST_LOOK;
}

export function nextStartupLook(): LayersLook {
  try {
    const look = lookAfter(window.localStorage.getItem(STORAGE_KEY));
    window.localStorage.setItem(STORAGE_KEY, look);
    return look;
  } catch {
    return FIRST_LOOK;
  }
}
