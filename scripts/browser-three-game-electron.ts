import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  GAME_STUDIO_PROFILE,
  GODOT_PROJECT_FILE,
  THREE_GAME_FILE,
  WEB_GAME_FILE,
} from "@openbot/contracts/game-studio";
import { DEFAULT_AGENT_DEFAULTS } from "@openbot/contracts/ipc";
import { redactText, registerSecretValue } from "@openbot/logging";
import { Effect, Result } from "effect";
import { app, nativeImage } from "electron";
import { z } from "zod";
import { gameProject } from "../src/backend/agent/game-build";
import { playtestGame } from "../src/backend/agent/game-playtest";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { GameWebTest } from "../src/main/game-web-test";
import { HostedSiteFailure } from "../src/main/hosted-site-service";
import { SHARED_GAMES_FILE, SharedGamesStore } from "../src/main/shared-games-store";
import { StudioGameSharing } from "../src/main/studio-game-sharing";
import { threeGameHost } from "../src/main/three-game-builder";
import { THREE_LIBRARY_FILE } from "../src/main/three-game-library";
import { argument, fixturePaths, fixtureProgress, launchFixture, writeFixtureReport } from "./browser-electron-fixture";

const { fixtureRoot, reportPath } = fixturePaths();
const runId = argument("run-id");
const sourceSha = argument("source-sha");
const { cases, recordCases, phase, currentPhase } = fixtureProgress(runId);
const output = dirname(reportPath);
const software = process.env.OPENBOT_THREE_TEST_SOFTWARE === "1";
const observed = z.object({
  states: z.array(z.object({ text: z.string(), canvases: z.array(z.string()) })),
  issues: z.array(z.string()),
});
const TOKEN = "three-game-saved-secret-581903";

app.commandLine.appendSwitch("use-mock-keychain");
if (software) {
  app.commandLine.appendSwitch("enable-unsafe-swiftshader");
  app.commandLine.appendSwitch("disable-gpu-compositing");
  app.commandLine.appendSwitch("use-gl", "angle");
  app.commandLine.appendSwitch("use-angle", "swiftshader-webgl");
}
app.on("window-all-closed", () => undefined);

function picture(red: number, green: number, blue: number) {
  const pixels = Buffer.alloc(16 * 16 * 4);
  for (let offset = 0; offset < pixels.length; offset += 4) pixels.set([blue, green, red, 255], offset);
  return nativeImage.createFromBitmap(pixels, { width: 16, height: 16 }).toPNG();
}

function padded(bytes: Buffer, fill: number) {
  return Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4, fill)]);
}

function chunk(type: string, bytes: Buffer) {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(bytes.length, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, bytes]);
}

function texturedModel(image: Buffer) {
  const corners = Buffer.from(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]).buffer);
  const places = Buffer.from(new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]).buffer);
  const faces = Buffer.from(new Uint16Array([0, 1, 2, 0, 2, 3]).buffer);
  const parts = [corners, places, faces, image].map((part) => padded(part, 0));
  let byteOffset = 0;
  const bufferViews = parts.map((part) => {
    const view = { buffer: 0, byteOffset, byteLength: part.length };
    byteOffset += part.length;
    return view;
  });
  const scene = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 } }],
    extensionsUsed: ["KHR_materials_unlit"],
    textures: [{ source: 0 }],
    images: [{ bufferView: 3, mimeType: "image/png" }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [-1, -1, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 4, type: "VEC2" },
      { bufferView: 2, componentType: 5123, count: 6, type: "SCALAR" },
    ],
    bufferViews,
    buffers: [{ byteLength: byteOffset }],
  };
  Object.assign(scene.materials[0] ?? {}, { extensions: { KHR_materials_unlit: {} } });
  const body = Buffer.concat([
    chunk("JSON", padded(Buffer.from(JSON.stringify(scene)), 32)),
    chunk("BIN\0", Buffer.concat(parts)),
  ]);
  const head = Buffer.alloc(12);
  head.write("glTF", 0, "latin1");
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(head.length + body.length, 8);
  return Buffer.concat([head, body]);
}

const GAME = `<!doctype html>
<html><head><meta charset="utf-8"><title>Fixture</title>
<style>body{margin:0;overflow:hidden}canvas{display:block}</style></head>
<body><output>Ready</output>
<script src="openbot-three.js"></script>
<script src="parts/hero.js"></script>
<script>
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
document.body.append(renderer.domElement);
document.querySelector("output").style.position = "absolute";
const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-4, 4, 2.25, -2.25, 0.1, 20);
camera.position.z = 10;
const sun = new THREE.DirectionalLight("white", 2);
sun.castShadow = true;
scene.add(sun, new THREE.AmbientLight("white", 1));
const composer = new THREE.EffectComposer(renderer);
composer.addPass(new THREE.RenderPass(scene, camera));
composer.addPass(new THREE.UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.05, 0, 0.95));
composer.addPass(new THREE.OutputPass());
const hero = makeHero();
scene.add(hero);
const map = new THREE.TextureLoader().load(ART["level/tile.png"]);
map.colorSpace = THREE.SRGBColorSpace;
const tile = new THREE.Mesh(
  THREE.mergeGeometries([new THREE.PlaneGeometry(1.5, 1.5)]),
  new THREE.MeshBasicMaterial({ map }),
);
tile.position.x = 3;
scene.add(tile);
let model = "loading";
new THREE.GLTFLoader().load(ART["badge.glb"], (loaded) => {
  loaded.scene.position.x = -3;
  loaded.scene.scale.setScalar(0.75);
  scene.add(loaded.scene);
  model = "ready";
});
const sound = new Audio(ART["jump.wav"]);
addEventListener("keydown", (event) => {
  if (event.code === "ArrowUp") hero.position.y += 1;
  if (event.code === "KeyB") breakHero();
  if (event.code === "KeyG") missingInGame();
});
renderer.setAnimationLoop(() => {
  composer.render();
  renderer.domElement.setAttribute("aria-label", "y=" + hero.position.y + " model=" + model + " sound=" + sound.src.slice(0, 14));
});
</script></body></html>
`;
const HERO = `function makeHero() {
  const material = new THREE.MeshStandardMaterial({ color: "#ffffff" });
  return new THREE.Mesh(new THREE.RoundedBoxGeometry(1, 1, 1, 3, 0.1), material);
}

function breakHero() {
  missingInHero();
}
`;

async function save(workspace: string, files: Record<string, string | Buffer>) {
  for (const [path, content] of Object.entries(files)) {
    const file = join(workspace, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
}

function colorAt(address: string, x: number, y: number) {
  const image = nativeImage.createFromDataURL(address);
  const { width } = image.getSize();
  const [blue = 0, green = 0, red = 0] = image.toBitmap().subarray((y * width + x) * 4);
  return { red, green, blue };
}

void launchFixture(fixtureRoot, async () => {
  await app.whenReady();
  const host = threeGameHost(join(output, THREE_LIBRARY_FILE));
  const runner = new GameWebTest();
  const profile = join(fixtureRoot, "agents");
  const store = new AgentStore(
    profile,
    join(fixtureRoot, "home"),
    new OpenBotDatabase(profile),
    () => DEFAULT_AGENT_DEFAULTS,
  );
  const makeGame = async (name: string, files: Record<string, string | Buffer>) => {
    const agent = await runCauseEffect(
      store.createAgent({ name, description: GAME_STUDIO_PROFILE, avatarSeed: "game", avatarHue: null }),
    );
    await save(agent.workspacePath, files);
    return agent;
  };
  type Game = Awaited<ReturnType<typeof makeGame>>;
  const build = (game: Game) => Effect.runPromise(host.build(gameProject(game)).pipe(Effect.result));
  const reason = async (game: Game) => {
    const built = await build(game);
    return Result.isFailure(built) ? built.failure.reason : "";
  };
  const page = (game: Game) => join(game.workspacePath, WEB_GAME_FILE);
  const play = async (game: Game, steps: unknown[]) => {
    const started = performance.now();
    const result = await Effect.runPromise(
      playtestGame({ play: runner.run, build: host }, game, { steps }, (text) => text),
    );
    const [text, ...images] = result.contentItems;
    assert.ok(text?.type === "inputText");
    assert.ok(result.success, text.text);
    const frames = images.map((image) => {
      assert.ok(image.type === "inputImage");
      return image.imageUrl;
    });
    return { ...observed.parse(JSON.parse(text.text)), frames, ms: Math.round(performance.now() - started) };
  };
  try {
    await runCauseEffect(store.initialize());
    const art = {
      "art/level/tile.png": picture(20, 200, 40),
      "art/badge.glb": texturedModel(picture(220, 30, 30)),
      "art/jump.wav": Buffer.from("RIFF"),
    };
    const game = await makeGame("Fixture", { [THREE_GAME_FILE]: GAME, "parts/hero.js": HERO, ...art });

    phase("one page");
    const started = performance.now();
    assert.equal(await reason(game), "");
    const buildMs = Math.round(performance.now() - started);
    const html = await readFile(page(game), "utf8");
    assert.equal(html.split("\n").length, GAME.split("\n").length);
    assert.ok(html.includes("Copyright © 2010-2026 three.js authors"));
    assert.ok(!html.includes('src="openbot-three.js"') && !html.includes('src="parts/hero.js"'));
    recordCases("The game, its parts, its art and Three.js go into one page, with the same line numbers.");

    phase("no needless write");
    const first = await stat(page(game));
    assert.equal(await reason(game), "");
    assert.equal((await stat(page(game))).ino, first.ino);
    await writeFile(page(game), "damaged");
    assert.equal(await reason(game), "");
    assert.equal(await readFile(page(game), "utf8"), html);
    recordCases("A game with no change is not written again, and a damaged page is repaired.");

    phase("play");
    const played = await play(game, [
      { action: "wait", ms: 700 },
      { action: "press", key: "ArrowUp" },
    ]);
    const [before = "", after = ""] = played.frames;
    await writeFile(join(output, "before.jpg"), nativeImage.createFromDataURL(before).toJPEG(90));
    await writeFile(join(output, "after.jpg"), nativeImage.createFromDataURL(after).toJPEG(90));
    assert.deepEqual(played.issues, []);
    assert.equal(played.states.at(-1)?.canvases[0], "y=1 model=ready sound=data:audio/wav");
    const tile = colorAt(after, 700, 225);
    const badge = colorAt(after, 100, 225);
    const hero = colorAt(after, 400, 125);
    assert.ok(tile.green > 150 && tile.green - tile.red > 80 && tile.green - tile.blue > 80, JSON.stringify(tile));
    assert.ok(badge.red > 150 && badge.red - badge.green > 80, JSON.stringify(badge));
    assert.ok(hero.red > 90 && hero.green > 90, JSON.stringify(hero));
    recordCases("A 3D game draws its shapes, a picture and a model with a picture, and reacts to a key.");

    phase("errors");
    const broken = await play(game, [
      { action: "press", key: "B" },
      { action: "press", key: "G" },
    ]);
    const lineOf = (source: string, text: string) => source.split("\n").findIndex((line) => line.includes(text)) + 1;
    const issues = broken.issues.join("\n");
    assert.ok(issues.includes(`in parts/hero.js:${lineOf(HERO, "missingInHero")}: `), issues);
    assert.ok(issues.includes(`in ${THREE_GAME_FILE}:${lineOf(GAME, "missingInGame")}: `), issues);
    await writeFile(join(game.workspacePath, THREE_GAME_FILE), GAME.replaceAll("hero.js", "fox.js"));
    assert.match(await reason(game), /parts\/fox\.js/u);
    assert.equal(await readFile(page(game), "utf8"), html);
    recordCases("An error names the file and the line that the agent wrote, and a missing part keeps the last page.");

    phase("large art");
    await save(game.workspacePath, { [THREE_GAME_FILE]: GAME, "art/huge.wav": Buffer.alloc(18 * 1024 * 1024) });
    assert.match(await reason(game), /too large/u);
    assert.equal(await readFile(page(game), "utf8"), html);
    await rm(join(game.workspacePath, "art/huge.wav"));
    recordCases("A game with too much art gives a clear reason and keeps the last page.");

    phase("other games");
    const flat = "<!doctype html><canvas></canvas>";
    const simple = await makeGame("Simple", { [WEB_GAME_FILE]: flat, [THREE_GAME_FILE]: "<p>My notes</p>" });
    const godot = await makeGame("Godot", { [THREE_GAME_FILE]: GAME, [GODOT_PROJECT_FILE]: "config_version=5" });
    assert.equal(await reason(simple), "");
    assert.equal(await reason(godot), "");
    assert.equal(await readFile(page(simple), "utf8"), flat);
    assert.equal(existsSync(page(godot)), false);
    recordCases("A 2D browser game and a Godot project stay as they are.");

    phase("share");
    const shared = new SharedGamesStore(join(fixtureRoot, SHARED_GAMES_FILE));
    await runCauseEffect(shared.initialize());
    let published = 0;
    const refuse = () => {
      published += 1;
      return Effect.fail(new HostedSiteFailure({ cause: new Error("offline") }));
    };
    const sites = { publish: refuse, replace: refuse, delete: refuse };
    const sharing = new StudioGameSharing({
      store: shared,
      sites,
      folder: join(fixtureRoot, "shared"),
      signedIn: () => true,
    });
    const share = () => runCauseEffect(sharing.request({ kind: "share", agentId: game.id }, game));
    assert.equal(await reason(game), "");
    assert.deepEqual(await share(), { kind: "refused", problem: "failed" });
    assert.equal(published, 1);
    registerSecretValue(TOKEN);
    await save(game.workspacePath, { "parts/hero.js": `${HERO}const saved = "${TOKEN}";\n` });
    assert.equal(await reason(game), "");
    assert.ok(!(await readFile(page(game), "utf8")).includes(TOKEN));
    assert.deepEqual(await share(), { kind: "refused", problem: "secret" });
    assert.equal(published, 1);
    recordCases("A game with a saved secret in a part cannot be shared.");
    await writeFixtureReport(reportPath, {
      status: "passed",
      runId,
      sourceSha,
      cases,
      software,
      pageBytes: Buffer.byteLength(html),
      buildMs,
      playMs: played.ms,
      electron: process.versions.electron,
    });
  } catch (error) {
    await writeFixtureReport(reportPath, {
      status: "failed",
      runId,
      sourceSha,
      cases,
      phase: currentPhase(),
      reason: redactText(error instanceof Error ? (error.stack ?? error.message) : String(error)),
    });
    process.exitCode = 1;
  } finally {
    app.exit(Number(process.exitCode ?? 0));
  }
});
