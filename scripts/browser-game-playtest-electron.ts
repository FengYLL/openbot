import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { mkdir, rename, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { join } from "node:path";
import { GAME_STUDIO_PROFILE, WEB_GAME_FILE } from "@openbot/contracts/game-studio";
import { redactText, registerSecretValue } from "@openbot/logging";
import { Effect, Fiber } from "effect";
import { app, BrowserWindow, nativeImage } from "electron";
import { z } from "zod";
import { GamePlaytestFailed, playtestGame } from "../src/backend/agent/game-playtest";
import { GameWebTest } from "../src/main/game-web-test";
import {
  argument,
  fixturePaths,
  fixtureProgress,
  launchFixture,
  listenOnLoopback,
  writeFixtureReport,
} from "./browser-electron-fixture";

const { fixtureRoot, reportPath } = fixturePaths();
const runId = argument("run-id");
const sourceSha = argument("source-sha");
const { cases, recordCases, phase, currentPhase } = fixtureProgress(runId);
const workspacePath = join(fixtureRoot, "workspace");
const index = join(workspacePath, WEB_GAME_FILE);
const testAgent = { workspacePath, id: "studio", description: GAME_STUDIO_PROFILE };
const secret = "private-playtest-value-794260";
const state = z.object({
  states: z.array(z.object({ text: z.string(), canvases: z.array(z.string()) })),
  issues: z.array(z.string()),
});

app.commandLine.appendSwitch("use-mock-keychain");
app.on("window-all-closed", () => undefined);

function game(broken: boolean) {
  return `<!doctype html><style>body{margin:0}canvas{display:block;width:100vw;height:80vh}output{color:white}</style>
  <canvas width="800" height="360"></canvas><output></output>
  <script>
    const canvas=document.querySelector("canvas"), output=document.querySelector("output");
    const context=canvas.getContext("2d");
    const pressed=new Set();
    let x=0, score=0, moved=false;
    function draw(){
      context.fillStyle="#101e37";context.fillRect(0,0,800,360);
      context.fillStyle=score?"#ffc04a":"#edeaff";context.fillRect(80+x,140,80,80);
      output.textContent="Score "+score;
      canvas.setAttribute("aria-label","x="+x+" moved="+moved);
    }
    onkeydown=event=>{
      pressed.add(event.code);
      if(event.code==="ArrowRight")x+=50;
      if(event.code==="Space"&&pressed.has("KeyW"))score+=2;
      if(event.code==="KeyR"){score=0;x=0}
      draw();
    };
    onkeyup=event=>pressed.delete(event.code);
    canvas.onpointermove=event=>{if(event.clientX===90)moved=true;draw()};
    canvas.onclick=()=>{${broken ? 'throw new Error("Cannot collect the star")' : "score++;draw()"}};
    draw();
  </script>`;
}

void launchFixture(fixtureRoot, async () => {
  await app.whenReady();
  await mkdir(workspacePath);
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    response.end("external");
  });
  const port = await listenOnLoopback(server);
  const runner = new GameWebTest();
  const test = (args: unknown, agent = testAgent) =>
    playtestGame({ play: runner.run }, agent, args, (text) => text.replaceAll("mcp-fixture-token", "private"));
  const run = (args: unknown, agent = testAgent) => Effect.runPromise(test(args, agent));
  const click = { action: "click", x: 400, y: 140 };
  const original = BrowserWindow.getAllWindows().length;
  try {
    phase("permissions");
    assert.equal((await run({})).success, false);
    await writeFile(index, game(true));
    assert.equal((await run({}, { ...testAgent, description: "Regular chat" })).success, false);
    recordCases("Only App Studio can read a test game.");
    if (process.platform !== "win32") {
      const outside = join(fixtureRoot, "other.html");
      await rename(index, outside);
      await symlink(outside, index);
      assert.equal((await run({})).success, false);
      await rename(index, join(fixtureRoot, "link.html"));
      await rename(outside, index);
    }
    recordCases("Missing files and links outside the game folder are rejected.");
    for (const input of [
      { path: "../other.html" },
      { steps: [{ action: "press", key: "Meta" }] },
      { steps: [{ action: "click", x: 800, y: 20 }] },
      { steps: [{ action: "drag", x: 0, y: 0, toX: 250, toY: 450, ms: 200 }] },
      { steps: Array.from({ length: 3 }, () => ({ action: "wait", ms: 3000 })) },
      { steps: Array.from({ length: 21 }, () => click) },
      { steps: [{ action: "eval", script: "1" }] },
    ])
      assert.equal((await run(input)).success, false);
    recordCases("Extra fields, OS keys, invalid coordinates and excessive inputs fail before launch.");
    const unstarted = await Effect.runPromise(
      playtestGame(
        { play: () => Effect.fail(new GamePlaytestFailed({ reason: "The app did not start: mcp-fixture-token" })) },
        testAgent,
        {},
        (text) => text.replaceAll("mcp-fixture-token", "private"),
      ),
    );
    assert.equal(unstarted.success, false);
    assert.match(JSON.stringify(unstarted), /did not start: private/u);
    recordCases("A failed start keeps a saved secret out of the test result.");
    phase("reproduce");
    const broken = await run({ steps: [click] });
    const decode = (result: typeof broken) => {
      const [text, ...images] = result.contentItems;
      assert.ok(text?.type === "inputText");
      assert.ok(result.success, text.text);
      return {
        data: state.parse(JSON.parse(text.text)),
        frames: images.map((image) => {
          assert.ok(image.type === "inputImage");
          return image.imageUrl;
        }),
      };
    };
    const failed = decode(broken);
    const line =
      game(true)
        .split("\n")
        .findIndex((text) => text.includes("Cannot collect the star")) + 1;
    const issue = failed.data.issues.find((text) => text.includes("Cannot collect the star"));
    assert.ok(issue?.includes(`step 1 in index.html:${line}:`), issue);
    assert.equal(failed.data.states.at(-1)?.text, "Score 0");
    recordCases("A click reports the broken step and the source line. The score stays at zero.");
    phase("retest");
    await writeFile(index, game(false));
    const fixed = decode(await run({ steps: [click] }));
    assert.equal(fixed.data.states.at(-1)?.text, "Score 1");
    assert.deepEqual(fixed.data.issues, []);
    assert.equal(fixed.frames.length, 2);
    assert.notEqual(fixed.frames[0], fixed.frames[1]);
    for (const frame of fixed.frames)
      assert.deepEqual(nativeImage.createFromDataURL(frame).getSize(), { width: 800, height: 450 });
    recordCases("The same click after an edit changes the score and the screen. Frames match input coordinates.");
    phase("controls");
    const controlled = decode(
      await run({
        steps: [
          { action: "move", x: 90, y: 100 },
          { action: "press", key: "ArrowRight", ms: 120 },
          { action: "press", key: "Space", withKey: "w" },
          { action: "wait", ms: 30 },
          { action: "press", key: "r" },
        ],
      }),
    );
    assert.deepEqual(
      controlled.data.states.map((item) => item.text),
      ["Score 0", "Score 0", "Score 0", "Score 2", "Score 2", "Score 0"],
    );
    assert.deepEqual(controlled.data.states[2]?.canvases, ["x=50 moved=true"]);
    recordCases("The agent can move, hold two controls, wait and restart without taking desktop focus.");
    phase("drag");
    await writeFile(
      index,
      `<!doctype html><body>Start<script>
      let moved=false;
      onpointermove=e=>{if(e.buttons===1&&e.clientX>60&&e.clientX<300)moved=true};
      onpointerup=e=>{if(moved&&e.buttons===0)document.body.textContent=e.clientX+","+e.clientY};
    </script>`,
    );
    const dragged = decode(await run({ steps: [{ action: "drag", x: 60, y: 80, toX: 300, toY: 120, ms: 200 }] }));
    assert.equal(dragged.data.states.at(-1)?.text, "300,120");
    recordCases("A drag holds the pointer across the game and releases it at the requested position.");
    phase("isolation");
    registerSecretValue(secret);
    const url = `http://127.0.0.1:${port}/private`;
    await writeFile(
      index,
      `<!doctype html><body><img src="${url}"><script>
      document.body.append("Bridge "+typeof window.openbot+" Node "+typeof require+" Popup "+String(open("${url}")));
      fetch("${url}").catch(()=>{});
      console.error("Game diagnostic ${secret} mcp-fixture-token");
    </script>`,
    );
    const isolated = decode(await run({ width: 420, height: 320, steps: [{ action: "wait", ms: 160 }] }));
    assert.match(isolated.data.states[0]?.text ?? "", /Bridge undefined Node undefined Popup null/u);
    assert.equal(requests, 0);
    assert.equal(BrowserWindow.getAllWindows().length, original);
    recordCases("The test cannot open a popup, request a server, access Node or call the app.");
    assert.ok(isolated.data.issues.some((line) => line.includes("Game diagnostic")));
    assert.ok(!JSON.stringify(isolated.data).includes(secret));
    assert.ok(!JSON.stringify(isolated.data).includes("mcp-fixture-token"));
    recordCases("Saved secrets and MCP values are masked in error reports.");
    phase("calls");
    let packets = 0;
    const udp = createSocket("udp4").on("message", () => packets++);
    udp.bind(0, "127.0.0.1");
    await once(udp, "listening");
    const tcp = createTcpServer((socket) => {
      packets++;
      socket.destroy();
    });
    const tcpPort = await listenOnLoopback(tcp);
    const callPage = `<!doctype html><body>Calling<script>
      const call=new RTCPeerConnection({iceServers:[
        {urls:"stun:127.0.0.1:${udp.address().port}"},
        {urls:"turn:127.0.0.1:${udp.address().port}?transport=udp",username:"a",credential:"b"},
        {urls:"turn:127.0.0.1:${tcpPort}?transport=tcp",username:"a",credential:"b"}
      ]});
      call.createDataChannel("game");
      call.onicegatheringstatechange=()=>{if(call.iceGatheringState==="gathering")document.body.textContent="Gathering"};
      call.createOffer().then(offer=>call.setLocalDescription(offer));
    </script>`;
    try {
      await writeFile(index, callPage);
      const called = decode(await run({ steps: [{ action: "wait", ms: 1500 }] }));
      assert.equal(called.data.states.at(-1)?.text, "Gathering");
      assert.equal(packets, 0);
      const open = new BrowserWindow({ show: false, webPreferences: { sandbox: true, partition: "open-call" } });
      const received = Promise.race([once(udp, "message"), once(tcp, "connection")]);
      await open.loadURL(`data:text/html,${encodeURIComponent(callPage)}`);
      await received;
      open.destroy();
    } finally {
      udp.close();
      tcp.close();
    }
    recordCases("The test cannot send data with a peer connection. The same page in an open window can.");
    phase("cancel");
    await writeFile(index, game(false));
    const loaded = new Promise<BrowserWindow>((resolve) => {
      app.once("browser-window-created", (_event, window) =>
        window.webContents.once("did-finish-load", () => resolve(window)),
      );
    });
    const running = Effect.runFork(test({ steps: [{ action: "wait", ms: 3000 }] }));
    const hidden = await loaded;
    assert.equal(hidden.isVisible(), false);
    assert.equal(hidden.isFocused(), false);
    await Effect.runPromise(Fiber.interrupt(running));
    assert.equal(hidden.isDestroyed(), true);
    assert.equal(BrowserWindow.getAllWindows().length, original);
    recordCases("Cancelling a test destroys the hidden window and releases the next test.");
    phase("cleanup");
    const fresh = decode(await run({}));
    assert.equal(fresh.data.states[0]?.text, "Score 0");
    assert.equal(fresh.frames.length, 1);
    assert.deepEqual(fresh.data.issues, []);
    assert.equal(BrowserWindow.getAllWindows().length, original);
    recordCases("Each run starts from disk and closes its window.");
    await writeFixtureReport(reportPath, {
      status: "passed",
      runId,
      sourceSha,
      cases,
      requests,
      electron: process.versions.electron,
    });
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
    server.close();
    app.exit(Number(process.exitCode ?? 0));
  }
});
