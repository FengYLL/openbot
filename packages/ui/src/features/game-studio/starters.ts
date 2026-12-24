import type { StudioStarterApp } from "@openbot/contracts/game-studio";
import type { AppTextKey } from "@openbot/i18n";

interface Starter {
  name: AppTextKey;
  changes: readonly AppTextKey[];
}

export const STARTERS: Readonly<Record<StudioStarterApp, Starter>> = {
  fox: {
    name: "app.gameStudio.fox",
    changes: ["app.gameStudio.foxHat", "app.gameStudio.foxSnow"],
  },
  racer: {
    name: "app.gameStudio.race",
    changes: ["app.gameStudio.raceNight", "app.gameStudio.raceCar"],
  },
  rocket: {
    name: "app.gameStudio.rocket",
    changes: ["app.gameStudio.rocketPlanet", "app.gameStudio.rocketHomework"],
  },
  farm: {
    name: "app.gameStudio.farm",
    changes: ["app.gameStudio.farmAnimals", "app.gameStudio.farmNumbers"],
  },
};

export const EXAMPLE_IDEAS = ["app.gameStudio.tryPizza", "app.gameStudio.tryTimer", "app.gameStudio.tryQuiz"] as const;

export const UNFINISHED_IDEA = "app.gameStudio.ideaKeepGoing";

export const CHANGE_IDEAS = [
  "app.gameStudio.ideaLevel",
  "app.gameStudio.ideaSound",
  "app.gameStudio.ideaEasier",
  "app.gameStudio.ideaColor",
] as const;
