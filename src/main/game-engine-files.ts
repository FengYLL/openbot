const RELEASE = "https://github.com/godotengine/godot/releases/download/4.8-stable/Godot_v4.8-stable";
export const GAME_TEMPLATES_URL = `${RELEASE}_export_templates.tpz`;

export type GameEngineTarget =
  | "darwin-arm64"
  | "darwin-x64"
  | "win32-x64"
  | "win32-arm64"
  | "linux-x64"
  | "linux-arm64";

export interface GameEditor {
  url: string;
  sha512: string;
  bytes: number;
  executable: string;
}

export interface GameTemplate {
  file: string;
  offset: number;
  compressedBytes: number;
  bytes: number;
  sha256: string;
}

const MAC_EXECUTABLE = "Godot.app/Contents/MacOS/Godot";

export const GAME_EDITORS: Record<GameEngineTarget, GameEditor> = {
  "darwin-arm64": {
    url: `${RELEASE}_macos.arm64.zip`,
    sha512:
      "3df1db4f3b3ecfaf9d759166e3129881a3cf88e3c2ad9190cbd6d7831c42826aa13aa468e71d83c27368c6fabd0f5689b6902ce3ce350e60a04ac081ae8991b5",
    bytes: 66_346_009,
    executable: MAC_EXECUTABLE,
  },
  "darwin-x64": {
    url: `${RELEASE}_macos.x86_64.zip`,
    sha512:
      "17bfb243272f764d2b29e3748f102ea9a4115b8f2dd40d88b951415b996d158b70dd79f9df3236bab06084ae06123e5374b098a4f84e6b070904f17c9e9eb5f8",
    bytes: 70_000_000,
    executable: MAC_EXECUTABLE,
  },
  "win32-x64": {
    url: `${RELEASE}_win64.exe.zip`,
    sha512:
      "77434f7784af1cdec189904028a8ba1fe491c101d95eed480f9fe09d960eb33c06bd1115b03f5ad70a644315973b869296eb1cc9b8be45940b0acce4a0dd9b7a",
    bytes: 70_000_000,
    executable: "Godot_v4.8-stable_win64_console.exe",
  },
  "win32-arm64": {
    url: `${RELEASE}_windows_arm64.exe.zip`,
    sha512:
      "70659cf711e03018328042e3f615d29d7b3bdac0077c482dac47c00057eec0d2e52a5c213f0b3e53edf79223b969ae0897ead6e2d4b35585ba2ec8c74bb88afc",
    bytes: 70_000_000,
    executable: "Godot_v4.8-stable_windows_arm64_console.exe",
  },
  "linux-x64": {
    url: `${RELEASE}_linux.x86_64.zip`,
    sha512:
      "3b56f9fe8f0ea24c9af9ed820d6f7897664aef4aa0fba5fa8cfc2ed6022782bba1a7a1ca69b940e680b0e942b3e154c651db1609c9eb9c96f31f2fad8352193b",
    bytes: 70_000_000,
    executable: "Godot_v4.8-stable_linux.x86_64",
  },
  "linux-arm64": {
    url: `${RELEASE}_linux.arm64.zip`,
    sha512:
      "c137be7214ece88592209cb92d9b6e23c841941a2ddd919469232cff6acd284d9122cdec958bc791277da62b0520d828c370894601cbffc087054bcfa90a289c",
    bytes: 70_000_000,
    executable: "Godot_v4.8-stable_linux.arm64",
  },
};

export const GAME_WEB_TEMPLATES = {
  web: {
    file: "web_nothreads_release.zip",
    offset: 1_123_487_587,
    compressedBytes: 9_688_851,
    bytes: 9_705_503,
    sha256: "db4f4b1b66353f7e33e0f190dc2e608e50970a1995e8ad9628e8d2852e57105a",
  },
  webTest: {
    file: "web_nothreads_debug.zip",
    offset: 1_113_809_433,
    compressedBytes: 9_678_061,
    bytes: 9_694_392,
    sha256: "f258622429b6a5ad361297094655dd1169b5b5137e440c68b9f7536098358bf5",
  },
} as const satisfies Record<string, GameTemplate>;

const MAC_APP: GameTemplate = {
  file: "macos.zip",
  offset: 848_789_161,
  compressedBytes: 118_214_458,
  bytes: 118_562_250,
  sha256: "f96640cbbf5c126cd32f021459a08635e184aa04a7d98aabf10cbaec97946197",
};

export const GAME_APP_TEMPLATES: Record<GameEngineTarget, GameTemplate> = {
  "darwin-arm64": MAC_APP,
  "darwin-x64": MAC_APP,
  "win32-x64": {
    file: "windows_release_x86_64.exe",
    offset: 1_313_683_759,
    compressedBytes: 37_350_836,
    bytes: 104_544_768,
    sha256: "582330ed96d4981bc408e6db5cf2c46033c5e46c43254f229a6ab1ee1711f9eb",
  },
  "win32-arm64": {
    file: "windows_release_arm64.exe",
    offset: 1_244_106_655,
    compressedBytes: 29_889_289,
    bytes: 92_601_856,
    sha256: "e5a08c5ad5b1c604f32c2d346d81c09166fca5808f2eadfe3b60c6cda0565582",
  },
  "linux-x64": {
    file: "linux_release.x86_64",
    offset: 818_517_778,
    compressedBytes: 30_271_306,
    bytes: 75_827_976,
    sha256: "b82e14a8372e07ac58abf333459175bbe2c156e2c66258390dcc7adb4900a535",
  },
  "linux-arm64": {
    file: "linux_release.arm64",
    offset: 761_864_453,
    compressedBytes: 28_392_688,
    bytes: 68_216_816,
    sha256: "db7d7d06119746bfc039cf647f54cf751326271d172c1a9c668e74eaac99d15b",
  },
};

function isGameEngineTarget(target: string): target is GameEngineTarget {
  return Object.hasOwn(GAME_EDITORS, target);
}

export function gameEngineTarget(platform: string, architecture: string): GameEngineTarget | null {
  const target = `${platform}-${architecture}`;
  return isGameEngineTarget(target) ? target : null;
}
