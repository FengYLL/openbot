import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { THREE_LIBRARY_FILE } from "../src/main/three-game-library";
import { runBrowserFixture } from "./browser-fixture";
import { threeGameLibrary } from "./three-game-library-vite-plugin";

const output = resolve(".openbot-build/browser-three-game-e2e");
await mkdir(output, { recursive: true });
await writeFile(join(output, THREE_LIBRARY_FILE), await threeGameLibrary(resolve(".")));
await runBrowserFixture({ name: "three-game", title: "App Studio 3D browser game", cases: { exact: 7 } });
