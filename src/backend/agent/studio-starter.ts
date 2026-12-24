import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type StudioStarter, THREE_GAME_FILE, THREE_LIBRARY_TAG, WEB_GAME_FILE } from "@openbot/contracts/game-studio";
import { storedIO } from "../stored-state-effects";
import { studioStarterPage } from "./studio-starter-page";

export function openStudioStarter(workspace: string, starter: StudioStarter) {
  return storedIO(async () => {
    const template = await readFile(join(__dirname, "studio-starters", `${starter.app}.html`), "utf8");
    const file = THREE_LIBRARY_TAG.test(template) ? THREE_GAME_FILE : WEB_GAME_FILE;
    await writeFile(join(workspace, file), studioStarterPage(template, starter), { flag: "wx" });
  });
}
