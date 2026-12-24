import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { CHAT_VISUAL_PAGE_LIMIT, PAGE_FILE_LIMIT } from "@openbot/contracts/chat-visual";
import {
  GAME_STUDIO_PROFILE,
  type GameEngineStatus,
  IDLE_GAME_ENGINE,
  WEB_GAME_FILE,
} from "@openbot/contracts/game-studio";
import { translateFor } from "@openbot/i18n";
import { redactText } from "@openbot/logging";
import { Effect } from "effect";
import { app, protocol } from "electron";
import { z } from "zod";
import { gameProject } from "../src/backend/agent/game-build";
import { playtestGame } from "../src/backend/agent/game-playtest";
import { GameBuilder } from "../src/main/game-builder";
import { GameEngine } from "../src/main/game-engine";
import { GAME_TEMPLATES_URL, GAME_WEB_TEMPLATES, gameEngineTarget } from "../src/main/game-engine-files";
import { GAME_ENGINE_SCHEME } from "../src/main/game-engine-protocol";
import { GameWebTest } from "../src/main/game-web-test";
import { configureLinuxGpu } from "../src/main/linux-gpu-mode";
import { THREE_LIBRARY_FILE } from "../src/main/three-game-library";
import { argument, fixturePaths, fixtureProgress, launchFixture, writeFixtureReport } from "./browser-electron-fixture";

const { fixtureRoot, reportPath } = fixturePaths();
const runId = argument("run-id");
const sourceSha = argument("source-sha");
const { cases, recordCases, phase, currentPhase } = fixtureProgress(runId);
const workspacePath = join(fixtureRoot, "workspace");
const saved = join(fixtureRoot, "saved");
const page = join(workspacePath, WEB_GAME_FILE);
const agent = { workspacePath, id: "studio", description: GAME_STUDIO_PROFILE };
const project = gameProject(agent);
const engineCache = join(reportPath, "..", "engine");
const engineLicense = resolve("build/licenses/Godot-LICENSE");
const threeLibrary = join(fixtureRoot, THREE_LIBRARY_FILE);
const observed = z.object({
  states: z.array(z.object({ printed: z.array(z.string()).default([]) })),
  issues: z.array(z.string()),
});

const PROJECT = `config_version=5

[application]
config/name="Fixture"
run/main_scene="res://main.tscn"
`;
const SCENE = `[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://main.gd" id="1"]

[node name="Main" type="Node2D"]
script = ExtResource("1")
`;

function script(broken: boolean) {
  return `extends Node2D

var stars := 0

func _ready() -> void:
	print("stars 0")
	if DisplayServer.get_name() == "headless":
		get_tree().quit()

func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventKey and event.pressed and not event.echo and event.keycode == KEY_SPACE:
		${broken ? 'get_node("Missing").collect()' : "stars += 1"}
		print("stars ", stars)
		queue_redraw()

func _draw() -> void:
	draw_circle(Vector2(200, 200), 60.0 + stars * 60.0, Color.GOLD)
`;
}

function requestedRange(init?: RequestInit) {
  const range = /bytes=(\d+)-(\d+)/u.exec(new Headers(init?.headers).get("range") ?? "");
  return range ? { start: Number(range[1]), end: Number(range[2]) + 1 } : undefined;
}

function interrupted(bytes: Uint8Array<ArrayBuffer>, cause: Error) {
  let sent = false;
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      if (sent) {
        await new Promise((done) => setTimeout(done, 100));
        return controller.error(cause);
      }
      sent = true;
      controller.enqueue(bytes);
    },
  });
}

async function webTemplate(path: string) {
  if (!existsSync(path)) {
    const { offset, compressedBytes } = GAME_WEB_TEMPLATES.web;
    const headers = { Range: `bytes=${offset}-${offset + compressedBytes - 1}` };
    const response = await fetch(GAME_TEMPLATES_URL, { headers });
    assert.equal(response.status, 206);
    await writeFile(path, Buffer.from(await response.arrayBuffer()));
  }
  return new Uint8Array(await readFile(path));
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: GAME_ENGINE_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);
app.commandLine.appendSwitch("use-mock-keychain");
configureLinuxGpu({
  userDataPath: join(fixtureRoot, "profile"),
  ownsInstance: false,
  server: process.env.OPENBOT_GODOT_TEST_SERVER === "1",
  movedForSoftwareRendering: false,
});
app.on("window-all-closed", () => undefined);

void launchFixture(fixtureRoot, async () => {
  await app.whenReady();
  await mkdir(workspacePath);
  await mkdir(saved);
  const target = gameEngineTarget(process.platform, process.arch);
  assert.ok(target, "This computer has no Godot engine build.");
  const engine = new GameEngine({ directory: engineCache, target });
  const builder = new GameBuilder({ engine, engineLicense, threeLibrary, translate: translateFor("en") });
  const runner = new GameWebTest(engine);
  const build = () => Effect.runPromise(builder.build(project));
  const play = async (args: unknown) => {
    const result = await Effect.runPromise(
      playtestGame({ play: runner.run, build: builder }, agent, args, (text) => text),
    );
    const [text, ...images] = result.contentItems;
    assert.ok(text?.type === "inputText");
    assert.ok(result.success, text.text);
    return { ...observed.parse(JSON.parse(text.text)), frames: images };
  };
  const printed = (states: { printed: string[] }[]) => states.flatMap((state) => state.printed);
  try {
    phase("damaged download");
    const damaged = new GameEngine({
      directory: join(fixtureRoot, "damaged"),
      target,
      retryWaits: [],
      fetch: async (_input, init) => {
        const range = requestedRange(init);
        const size = range ? range.end - range.start : 1000;
        return new Response(new Uint8Array(size), {
          status: range ? 206 : 200,
          headers: { "content-length": String(size) },
        });
      },
    });
    assert.equal((await Effect.runPromiseExit(damaged.prepare()))._tag, "Failure");
    await Effect.runPromise(damaged.dispose());
    assert.deepEqual(await readdir(join(fixtureRoot, "damaged", "4.8")), []);
    assert.deepEqual(damaged.status(), IDLE_GAME_ENGINE);
    recordCases("A damaged download is refused and leaves no files.");

    phase("engine only for Godot games");
    const plain = { id: "plain", workspace: join(fixtureRoot, "plain-app"), excludedFolders: [] };
    const later = { id: "later", workspace: join(fixtureRoot, "later-game"), excludedFolders: [] };
    for (const { workspace } of [plain, later]) await mkdir(workspace);
    await writeFile(join(plain.workspace, WEB_GAME_FILE), "<p>Timer</p>");
    let engineRequests = 0;
    const unused = new GameEngine({
      directory: join(fixtureRoot, "unused"),
      target,
      retryWaits: [],
      fetch: async () => {
        engineRequests += 1;
        throw new TypeError("fetch failed");
      },
    });
    const chooser = new GameBuilder({ engine: unused, engineLicense, threeLibrary, translate: translateFor("en") });
    await Effect.runPromise(chooser.prepare(plain));
    const choice = Effect.runPromise(chooser.prepare(later));
    await Effect.runPromise(chooser.prepare(later));
    assert.equal(engineRequests, 0);
    await writeFile(join(later.workspace, "project.godot"), PROJECT);
    await choice;
    assert.ok(engineRequests > 0);
    assert.deepEqual(unused.status().problems, { later: "offline" });
    await Effect.runPromise(unused.dispose());
    recordCases("An app that is not a game never gets the engine. A project gets it when it becomes a Godot game.");

    phase("no internet and full disk");
    const godotProject = join(fixtureRoot, "blocked-project");
    await mkdir(godotProject);
    await writeFile(join(godotProject, "project.godot"), PROJECT);
    const blocked = { id: "blocked", workspace: godotProject, excludedFolders: [] };
    for (const [problem, cause] of [
      ["offline", new TypeError("fetch failed")],
      ["space", Object.assign(new Error("write"), { code: "ENOSPC" })],
    ] as const) {
      let requests = 0;
      const stopped = new GameEngine({
        directory: join(fixtureRoot, problem),
        target,
        retryWaits: [1, 1],
        fetch: async () => {
          requests += 1;
          throw cause;
        },
      });
      const maker = new GameBuilder({ engine: stopped, engineLicense, threeLibrary, translate: translateFor("en") });
      assert.equal(maker.ready(blocked), false);
      assert.equal(maker.ready(project), true);
      await Effect.runPromise(maker.prepare(blocked));
      assert.deepEqual(stopped.status(), { ...IDLE_GAME_ENGINE, problems: { blocked: problem } });
      assert.equal(requests, problem === "offline" ? 9 : 3);
      const kept = await Effect.runPromise(maker.saveApp(blocked, "Blocked", saved));
      assert.deepEqual(kept.result, { kind: "failed", problem });
      assert.deepEqual(await readdir(saved), []);
      await Effect.runPromise(stopped.dispose());
    }
    recordCases("No internet and a full disk each give their own reason. Only the internet case is tried again.");

    phase("download");
    const first = !existsSync(join(engineCache, "4.8", "editor"));
    const progress: GameEngineStatus[] = [];
    engine.on("status", (status) => progress.push(status));
    await Effect.runPromise(engine.prepare());
    const shown = progress.flatMap(({ downloading }) => (downloading === null ? [] : [downloading]));
    if (first) assert.ok(shown.length > 10 && shown.every((value) => value >= 0 && value <= 1));
    else assert.deepEqual(shown, []);
    assert.equal(engine.status().downloading, null);
    recordCases("The engine downloads once, matches its checksums and reports its progress.");

    phase("continued download");
    const template = await webTemplate(join(engineCache, "web-template.bin"));
    const { offset } = GAME_WEB_TEMPLATES.web;
    const starts: number[] = [];
    const slow = (retryWaits: number[]) =>
      new GameEngine({
        directory: join(fixtureRoot, "continued"),
        target,
        retryWaits,
        fetch: async (_input, init) => {
          const range = requestedRange(init);
          assert.ok(range);
          starts.push(range.start - offset);
          const rest = template.slice(range.start - offset, range.end - offset);
          const part = rest.slice(0, 4_000_000);
          return new Response(part.length < rest.length ? interrupted(part, new Error("connection lost")) : part, {
            status: 206,
          });
        },
      });
    const closed = slow([]);
    assert.equal((await Effect.runPromiseExit(closed.webFile("web", "godot.wasm")))._tag, "Failure");
    await Effect.runPromise(closed.dispose());
    const reopened = slow([1]);
    assert.ok((await Effect.runPromise(reopened.webFile("web", "godot.wasm"))).length > 1_000_000);
    await Effect.runPromise(reopened.dispose());
    assert.deepEqual(starts, [0, 4_000_000, 8_000_000]);
    assert.deepEqual(await readdir(join(fixtureRoot, "continued", "4.8")), ["web"]);
    recordCases("A download that stops continues at the same place, also after OpenBot starts again.");

    phase("web game");
    await writeFile(page, "<!doctype html><p>Old web game</p>");
    assert.deepEqual(await build(), []);
    assert.match(await readFile(page, "utf8"), /Old web game/u);
    recordCases("A web game without a Godot project stays as it is.");

    phase("reproduce");
    await writeFile(join(workspacePath, "project.godot"), PROJECT);
    await writeFile(join(workspacePath, "main.tscn"), SCENE);
    await writeFile(join(workspacePath, "main.gd"), script(true));
    const steps = [{ action: "press", key: "Space", ms: 120 }];
    const broken = await play({ steps });
    assert.ok(
      broken.issues.some((issue) => issue.includes("Missing")),
      JSON.stringify(broken.issues),
    );
    recordCases("The test returns a script error to the agent.");

    phase("retest");
    await writeFile(join(workspacePath, "main.gd"), script(false));
    const fixed = await play({ steps });
    assert.deepEqual(fixed.issues, []);
    assert.deepEqual(printed(fixed.states), ["stars 0", "stars 1"]);
    assert.notDeepEqual(fixed.frames[0], fixed.frames[1]);
    recordCases("After a fix, a key press changes the printed state and the picture.");

    phase("no graphics");
    const built = await readFile(page, "utf8");
    const html = built.replace(
      "<canvas",
      "<script>HTMLCanvasElement.prototype.getContext = () => null</script><canvas",
    );
    const refused = await Effect.runPromise(Effect.flip(runner.run({ html, width: 1280, height: 720, steps: [] })));
    assert.match(refused.reason, /WebGL 2 is off\. Do not change the game/u);
    recordCases("On a computer without graphics, the agent learns that the game itself is not broken.");

    phase("big game");
    const pictures = join(workspacePath, "pictures.txt");
    await writeFile(pictures, randomBytes(10_000_000).toString("base64"));
    const big = await play({ steps });
    assert.deepEqual(big.issues, []);
    assert.deepEqual(printed(big.states), ["stars 0", "stars 1"]);
    const bigPage = await stat(page);
    assert.ok(bigPage.size > CHAT_VISUAL_PAGE_LIMIT && bigPage.size < PAGE_FILE_LIMIT, String(bigPage.size));
    await writeFile(pictures, randomBytes(24_000_000).toString("base64"));
    assert.equal((await Effect.runPromiseExit(builder.build(project)))._tag, "Failure");
    assert.equal((await stat(page)).mtimeMs, bigPage.mtimeMs);
    await rm(pictures);
    assert.deepEqual(await build(), []);
    recordCases("A game with 10 MB of files plays. A game that is too large is refused and keeps the older game.");

    phase("rebuild");
    const before = await stat(page);
    assert.deepEqual(await build(), []);
    assert.equal((await stat(page)).mtimeMs, before.mtimeMs);
    assert.deepEqual((await readdir(workspacePath)).sort(), [WEB_GAME_FILE, "main.gd", "main.tscn", "project.godot"]);
    recordCases("A build without changes is skipped. A build adds no engine files to the game folder.");

    phase("broken change");
    const good = { "project.godot": PROJECT, "main.tscn": SCENE, "main.gd": script(false) };
    for (const [file, content] of [
      ["main.gd", "extends Node2D\n\nfunc _ready( -> void:\n"],
      ["main.tscn", "[gd_scene load_steps=2 format=3]\n[node name="],
      ["project.godot", PROJECT.replace("main.tscn", "missing.tscn")],
    ] as const) {
      await writeFile(join(workspacePath, file), content);
      assert.equal((await Effect.runPromiseExit(builder.build(project)))._tag, "Failure", file);
      assert.deepEqual(engine.status(), { ...IDLE_GAME_ENGINE, problems: { studio: "broken" } });
      assert.equal((await stat(page)).mtimeMs, before.mtimeMs);
      await writeFile(join(workspacePath, file), good[file]);
      assert.deepEqual(await build(), []);
      assert.deepEqual(engine.status(), IDLE_GAME_ENGINE);
    }
    recordCases("A change that does not work is shown and keeps the older game. A fix clears it.");

    phase("engine scripts");
    const outside = join(fixtureRoot, "outside.txt");
    const writeOutside = `FileAccess.open(${JSON.stringify(outside)}, FileAccess.WRITE)`;
    const autoload = join(workspacePath, "autoload.gd");
    const writeAutoload = (content: string) => writeFile(autoload, content);
    await writeFile(join(workspacePath, "project.godot"), `${PROJECT}\n[autoload]\nHelper="*res://autoload.gd"\n`);
    await writeAutoload(`@tool\nextends Node\n\nfunc _init() -> void:\n\t${writeOutside}\n`);
    const refusedScript = await Effect.runPromise(Effect.flip(builder.build(project)));
    assert.match(refusedScript.reason, /autoload\.gd .*@tool/u);
    await writeAutoload("extends Node\n");
    for (const source of ["@tool", "@t\\ool", "\\u0040tool", "@t\\u006Fol"]) {
      const scene = `${SCENE}\n[sub_resource type="GDScript" id="2"]\nscript/source = "${source}\nextends Node\n"\n`;
      await writeFile(join(workspacePath, "main.tscn"), scene);
      assert.match(
        (await Effect.runPromise(Effect.flip(builder.build(project)))).reason,
        /main\.tscn .*@tool/u,
        source,
      );
    }
    await writeFile(join(workspacePath, "main.tscn"), SCENE);
    await writeAutoload(
      `extends Node\n\nstatic var file := ${writeOutside}\n\nfunc _init() -> void:\n\t${writeOutside}\n`,
    );
    assert.deepEqual(await build(), []);
    assert.equal(existsSync(outside), false);
    await rm(autoload);
    await writeFile(join(workspacePath, "project.godot"), PROJECT);
    assert.deepEqual(await build(), []);
    recordCases("A game script cannot run in the engine while OpenBot builds the game.");

    phase("save");
    const save = (title: string) => Effect.runPromise(builder.saveApp(project, title, saved));
    const native = await save("Star: Game");
    assert.ok(native.result.kind === "saved" && native.path, JSON.stringify(native.result));
    const executable =
      process.platform === "darwin"
        ? join(native.path, "Contents", "MacOS", (await readdir(join(native.path, "Contents", "MacOS")))[0] ?? "")
        : native.path;
    const { stdout } = await promisify(execFile)(executable, ["--headless"], {
      timeout: 30_000,
      env: { ...process.env, HOME: fixtureRoot, XDG_DATA_HOME: fixtureRoot, APPDATA: fixtureRoot },
    });
    assert.match(stdout, /stars 0/u);
    const files = await readdir(native.path, { recursive: true, withFileTypes: true }).catch(() => []);
    const parts = files.length
      ? files.filter((file) => file.isFile()).map((file) => join(file.parentPath, file.name))
      : [native.path];
    const contents = await Promise.all(parts.map((file) => readFile(file)));
    assert.ok(contents.some((content) => content.includes("Copyright (c) 2007-2014 Juan Linietsky")));
    recordCases("The saved app contains the Godot licence text.");
    const second = await save("Star: Game");
    assert.ok(second.path && second.path !== native.path);
    recordCases("The saved app starts without OpenBot. A second save does not replace the first.");
    await rm(join(workspacePath, "project.godot"));
    const web = await save("Web");
    assert.ok(web.path?.endsWith(".html"));
    await rm(page);
    assert.equal((await save("Empty")).result.kind, "empty");
    recordCases("A web game is saved as a page. A project without a game saves nothing.");
    await writeFixtureReport(reportPath, { status: "passed", runId, sourceSha, cases, target });
  } catch (error) {
    await writeFixtureReport(reportPath, {
      status: "failed",
      runId,
      sourceSha,
      cases,
      phase: currentPhase(),
      reason: redactText(String(error)),
    });
    process.exitCode = 1;
  } finally {
    await Effect.runPromise(engine.dispose());
    app.exit(Number(process.exitCode ?? 0));
  }
});
