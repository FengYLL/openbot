import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { CuaDriverActionTap } from "../src/main/cua-driver-action-tap";
import { parseAnswerLine } from "../src/main/cua-driver-structured-text";

const OUT = resolve(import.meta.dirname, "../.openbot-build/computer-use-locked-screen-e2e");
const APP_WINDOW = { pid: 4242, window_id: 131_842 };
const SCREEN_PNG = Buffer.from("lock screen pixels").toString("base64");
const APP_PNG = Buffer.from("app pixels").toString("base64");
const ZOOM_JPEG = Buffer.from("zoomed pixels").toString("base64");
const DESKTOP_PNG = Buffer.from("desktop pixels").toString("base64");
const TREE = '- [0] Window "Orders"\n  - [1] Button "Refresh"';
const FILE = "C:\\captures\\orders.png";
const ZOOM_TEXT = "✅ Zoomed region captured at native resolution. To click a target in this image, use `click`.";

type LockDuringCall = "locked" | "unlocked" | "locks" | "unlocks";

interface Case {
  name: string;
  tool: string;
  args: DynamicRecord;
  lock: LockDuringCall;
  pictures: string[];
  notes: number;
  isError: boolean;
}

const text = (value: string) => ({ type: "text", text: value });
const image = (data: string, mimeType = "image/png") => ({ type: "image", data, mimeType });

function windowRead(args: DynamicRecord): { content: DynamicRecord[]; structuredContent: DynamicRecord } {
  const composited = args.own_pixels !== true;
  const file = typeof args.screenshot_out_file === "string" ? args.screenshot_out_file : null;
  const tree = args.include_accessibility_tree === false ? null : TREE;
  if (args.include_screenshot === false)
    return {
      content: [text(TREE)],
      structuredContent: { ...APP_WINDOW, snapshot_id: "s0000000b", tree_markdown: TREE },
    };
  const picture = file
    ? text(`window_id=${APP_WINDOW.window_id} pid=${APP_WINDOW.pid} size=1280x800 screenshot written to ${file}`)
    : image(composited ? SCREEN_PNG : APP_PNG);
  return {
    content: [...(tree ? [text(tree)] : []), picture],
    structuredContent: {
      pid: APP_WINDOW.pid,
      window_id: typeof args.window_id === "number" ? args.window_id : APP_WINDOW.window_id,
      ...(tree ? { snapshot_id: "s0000000a", tree_markdown: tree } : {}),
      window_title: "Orders",
      screenshot_width: 1280,
      screenshot_height: 800,
      screenshot_original_width: 2560,
      screenshot_frame_valid: true,
      screenshot_mime_type: "image/png",
      frame_scale: 0.5,
      ...(file ? { screenshot_file_path: file } : {}),
      ...(composited ? { screenshot_composited: true } : {}),
    },
  };
}

function driverResult(tool: unknown, args: DynamicRecord): DynamicRecord {
  if (tool === "get_window_state") return windowRead(args);
  if (tool === "zoom")
    return {
      content: [image(ZOOM_JPEG, "image/jpeg"), text(ZOOM_TEXT)],
      structuredContent: { width: 400, height: 200, format: "jpeg", mime_type: "image/jpeg" },
    };
  if (tool === "verify_state")
    return {
      content: [
        text("verify_state: satisfied after 2 sample(s) in 210 ms"),
        ...(args.include_screenshot === true ? [image(SCREEN_PNG)] : []),
      ],
      structuredContent: { status: "satisfied", stable: true, samples: 2 },
    };
  if (tool === "run_script")
    return {
      content: [
        text('run_script: ok in 90 ms, 2 driver call(s)\nreturn value: {"orders":3}'),
        ...(String(args.script).includes("getState()") ? [image(SCREEN_PNG), image(APP_PNG)] : []),
      ],
      structuredContent: { ok: true, value: { orders: 3 }, driver_calls: 2 },
    };
  if (tool === "get_desktop_state")
    return { content: [text("desktop"), image(DESKTOP_PNG)], structuredContent: { screenshot_width: 1920 } };
  if (tool === "run_steps") {
    const read = windowRead(isDynamicRecord(args.observe) ? args.observe : {});
    return {
      content: [
        text("1 step ok\nobservation: get_window_state ok (below)"),
        ...read.content,
        image(ZOOM_JPEG, "image/jpeg"),
        text(ZOOM_TEXT),
        image(DESKTOP_PNG),
      ],
      structuredContent: {
        steps: [{ tool: "press_key", ok: true }],
        observation: { ok: true, tool: "get_window_state", state: read.structuredContent },
      },
      isError: isDynamicRecord(args.observe) && args.observe.include_accessibility_tree === false,
    };
  }
  return { content: [text("clicked")], structuredContent: { effect: "confirmed" } };
}

class LineClient {
  readonly #socket: Socket;
  readonly #waiting: Array<(answer: DynamicRecord) => void> = [];

  constructor(address: string) {
    this.#socket = connect(address);
    createInterface({ input: this.#socket }).on("line", (line) => {
      const answer = parseAnswerLine(line);
      assert.ok(answer);
      this.#waiting.shift()?.(answer);
    });
  }

  call(name: string, args: DynamicRecord): Promise<DynamicRecord> {
    return new Promise((resolveAnswer) => {
      this.#waiting.push(resolveAnswer);
      this.#socket.write(`${JSON.stringify({ method: "call", name, args, session_id: "e2e" })}\n`);
    });
  }

  close(): void {
    this.#socket.destroy();
  }
}

const AGENT = "agent";
const PICTURE_ONLY = { include_accessibility_tree: false, include_screenshot: true };

async function checkRecoveryReads(
  windowsClient: LineClient,
  otherClient: LineClient,
  batches: DynamicRecord[],
): Promise<DynamicRecord[]> {
  const results: DynamicRecord[] = [];
  const click = { tool: "click", args: { ...APP_WINDOW, x: 300, y: 200 } };
  const check = async (name: string, client: LineClient, args: DynamicRecord, observe: unknown) => {
    await client.call("run_steps", args);
    const sent = batches.at(-1);
    assert.deepEqual(sent, observe === undefined ? args : { ...args, observe }, name);
    results.push({ name });
  };
  const session = (label: string) => ({ session: label });

  await check("a click with no picture gets a picture only", windowsClient, { steps: [click] }, PICTURE_ONLY);
  await check("the picture of that read is known", windowsClient, { steps: [click] }, undefined);
  await check("another session has no picture", windowsClient, { ...session("b"), steps: [click] }, PICTURE_ONLY);
  await check("another platform stays as it is", otherClient, { steps: [click] }, undefined);

  await windowsClient.call("get_window_state", { ...APP_WINDOW, ...session("c") });
  await check("a read with a picture is enough", windowsClient, { ...session("c"), steps: [click] }, undefined);
  await windowsClient.call("get_window_state", { ...APP_WINDOW, ...session("c"), include_screenshot: false });
  await check("a read with no picture drops it", windowsClient, { ...session("c"), steps: [click] }, PICTURE_ONLY);
  await windowsClient.call("end_session", session("c"));
  await check("an ended session has no picture", windowsClient, { ...session("c"), steps: [click] }, PICTURE_ONLY);

  const inherited = { ...session("d"), ...APP_WINDOW, steps: [{ press_key: { key: "a" } }, { click: { x: 1, y: 2 } }] };
  await check("a step takes the window of the batch", windowsClient, inherited, PICTURE_ONLY);
  const drag = { drag: { ...APP_WINDOW, from_x: 1, from_y: 2, to_x: 3, to_y: 4 } };
  await check("a drag needs a picture", windowsClient, { ...session("e"), steps: [drag] }, PICTURE_ONLY);
  await check(
    "a refused observe is no observe",
    windowsClient,
    { ...session("f"), steps: [click], observe: false },
    PICTURE_ONLY,
  );

  const unchanged: Array<[string, DynamicRecord]> = [
    ["an own observe stays", { steps: [click], observe: { query: "Save" } }],
    ["a key press needs no picture", { steps: [{ press_key: { ...APP_WINDOW, key: "a" } }] }],
    ["a desktop click needs no window picture", { steps: [{ click: { x: 1, y: 2, scope: "desktop" } }] }],
    ["a click in a zoom stays", { steps: [{ click: { ...click.args, from_zoom: true } }] }],
    ["a named element stays", { steps: [{ click: { ...APP_WINDOW, name: "Save" } }, click] }],
    ["a check stays", { steps: [{ ...click, expect: [{ text: "Saved" }] }] }],
    ["a read step stays", { steps: [click, { tool: "get_window_state", args: APP_WINDOW }] }],
  ];
  for (const [name, args] of unchanged) await check(name, windowsClient, { ...session(name), ...args }, undefined);
  return results;
}

async function checkLateReadAfterStop(
  tap: CuaDriverActionTap,
  client: LineClient,
  batches: DynamicRecord[],
  holdRead: () => { held: Promise<void>; release: () => void },
): Promise<DynamicRecord> {
  const name = "a read that ends after a stop gives no picture to the next session";
  const steps = [{ tool: "click", args: { ...APP_WINDOW, x: 300, y: 200 } }];
  tap.turnStarted(AGENT, "thread");
  const { held, release } = holdRead();
  const read = client.call("get_window_state", APP_WINDOW);
  await held;
  await Effect.runPromise(tap.stopAgent(AGENT));
  release();
  await read;
  tap.turnEnded(AGENT, "thread");
  await client.call("run_steps", { steps });
  assert.deepEqual(batches.at(-1), { steps, observe: PICTURE_ONLY }, name);
  return { name };
}

const READ = { ...APP_WINDOW };
const CASES: Case[] = [
  {
    name: "unlocked read keeps a screen copy",
    tool: "get_window_state",
    args: READ,
    lock: "unlocked",
    pictures: [SCREEN_PNG],
    notes: 0,
    isError: false,
  },
  {
    name: "locked read drops a screen copy",
    tool: "get_window_state",
    args: READ,
    lock: "locked",
    pictures: [],
    notes: 1,
    isError: false,
  },
  {
    name: "lock that starts during the read",
    tool: "get_window_state",
    args: READ,
    lock: "locks",
    pictures: [],
    notes: 1,
    isError: false,
  },
  {
    name: "lock that ends during the read",
    tool: "get_window_state",
    args: READ,
    lock: "unlocks",
    pictures: [],
    notes: 1,
    isError: false,
  },
  {
    name: "locked read keeps the app's own pixels",
    tool: "get_window_state",
    args: { ...READ, own_pixels: true },
    lock: "locked",
    pictures: [APP_PNG],
    notes: 0,
    isError: false,
  },
  {
    name: "locked picture-only read is an error",
    tool: "get_window_state",
    args: { ...READ, include_accessibility_tree: false },
    lock: "locked",
    pictures: [],
    notes: 1,
    isError: true,
  },
  {
    name: "locked read to a file names no file",
    tool: "get_window_state",
    args: { ...READ, screenshot_out_file: FILE },
    lock: "locked",
    pictures: [],
    notes: 1,
    isError: false,
  },
  {
    name: "locked picture-only read to a file is an error",
    tool: "get_window_state",
    args: { ...READ, include_accessibility_tree: false, screenshot_out_file: FILE },
    lock: "locked",
    pictures: [],
    notes: 1,
    isError: true,
  },
  {
    name: "locked batch drops the end read and the zoom only",
    tool: "run_steps",
    args: { ...READ, steps: [], observe: {} },
    lock: "locked",
    pictures: [DESKTOP_PNG],
    notes: 1,
    isError: false,
  },
  {
    name: "locked batch keeps the app's own pixels and drops the zoom",
    tool: "run_steps",
    args: { ...READ, steps: [], observe: { own_pixels: true } },
    lock: "locked",
    pictures: [APP_PNG, DESKTOP_PNG],
    notes: 1,
    isError: false,
  },
  {
    name: "unlocked batch keeps all pictures",
    tool: "run_steps",
    args: { ...READ, steps: [], observe: {} },
    lock: "unlocked",
    pictures: [SCREEN_PNG, ZOOM_JPEG, DESKTOP_PNG],
    notes: 0,
    isError: false,
  },
  {
    name: "locked zoom is refused",
    tool: "zoom",
    args: READ,
    lock: "locked",
    pictures: [],
    notes: 1,
    isError: true,
  },
  {
    name: "unlocked zoom passes",
    tool: "zoom",
    args: READ,
    lock: "unlocked",
    pictures: [ZOOM_JPEG],
    notes: 0,
    isError: false,
  },
  {
    name: "locked check with a picture keeps its result only",
    tool: "verify_state",
    args: { ...READ, expect: [], include_screenshot: true },
    lock: "locked",
    pictures: [],
    notes: 1,
    isError: false,
  },
  {
    name: "locked check with no picture has no note",
    tool: "verify_state",
    args: { ...READ, expect: [] },
    lock: "locked",
    pictures: [],
    notes: 0,
    isError: false,
  },
  {
    name: "unlocked check keeps its picture",
    tool: "verify_state",
    args: { ...READ, expect: [], include_screenshot: true },
    lock: "unlocked",
    pictures: [SCREEN_PNG],
    notes: 0,
    isError: false,
  },
  {
    name: "locked script keeps its result only",
    tool: "run_script",
    args: { script: "const s = await app.getState(); return { orders: 3 }" },
    lock: "locked",
    pictures: [],
    notes: 1,
    isError: false,
  },
  {
    name: "locked script that saves a picture gets the note",
    tool: "run_script",
    args: { script: "await app.getState({ screenshot_out_file: path })" },
    lock: "locked",
    pictures: [],
    notes: 1,
    isError: false,
  },
  {
    name: "locked script with no picture has no note",
    tool: "run_script",
    args: { script: "return await app.query({ role: 'button' })" },
    lock: "locked",
    pictures: [],
    notes: 0,
    isError: false,
  },
  {
    name: "unlocked script keeps its pictures",
    tool: "run_script",
    args: { script: "await app.getState()" },
    lock: "unlocked",
    pictures: [SCREEN_PNG, APP_PNG],
    notes: 0,
    isError: false,
  },
  {
    name: "locked desktop picture passes",
    tool: "get_desktop_state",
    args: {},
    lock: "locked",
    pictures: [DESKTOP_PNG],
    notes: 0,
    isError: false,
  },
  {
    name: "locked click passes",
    tool: "click",
    args: { ...READ, x: 10, y: 10 },
    lock: "locked",
    pictures: [],
    notes: 0,
    isError: false,
  },
];

function read(answer: DynamicRecord) {
  assert.ok(isDynamicRecord(answer.result) && Array.isArray(answer.result.content));
  const items = answer.result.content.filter(isDynamicRecord);
  const texts = items.flatMap((item) => (typeof item.text === "string" ? [item.text] : []));
  return {
    pictures: items.flatMap((item) => (item.type === "image" ? [String(item.data)] : [])),
    texts,
    notes: texts.filter((value) => value.startsWith("screenshot unavailable: Windows is locked")).length,
    isError: answer.result.isError === true,
    structured: isDynamicRecord(answer.result.structuredContent) ? answer.result.structuredContent : {},
  };
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const work = await mkdtemp(join(tmpdir(), "openbot-locked-screen-e2e-"));
  const address = (name: string) =>
    process.platform === "win32" ? `\\\\.\\pipe\\openbot-locked-${process.pid}-${name}` : join(work, `${name}.sock`);
  let locked = false;
  let lockAtAnswer = false;
  const batches: DynamicRecord[] = [];
  let heldRead: ((answer: () => void) => void) | null = null;
  const holdRead = () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((reached) => {
      heldRead = (answer) => {
        release = answer;
        reached();
      };
    });
    return { held, release: () => release() };
  };
  const driver = createServer((socket) => {
    socket.on("error", () => undefined);
    createInterface({ input: socket }).on("line", (line) => {
      const request = parseAnswerLine(line);
      assert.ok(request);
      locked = lockAtAnswer;
      const args = isDynamicRecord(request.args) ? request.args : {};
      if (request.name === "run_steps") batches.push(args);
      const answer = () => {
        socket.write(`${JSON.stringify({ ok: true, result: driverResult(request.name, args) })}\n`);
      };
      if (heldRead && request.name === "get_window_state") {
        heldRead(answer);
        heldRead = null;
      } else answer();
    });
  });
  const guarded = new CuaDriverActionTap(Date.now, undefined, null, false, process.platform, () => locked);
  const unguarded = new CuaDriverActionTap();
  const windowsTap = new CuaDriverActionTap(Date.now, undefined, null, false, "win32");
  const linuxTap = new CuaDriverActionTap(Date.now, undefined, null, false, "linux");
  const clients: LineClient[] = [];
  const results: DynamicRecord[] = [];
  let passed = false;
  try {
    await new Promise<void>((listening) => driver.listen(address("driver"), listening));
    await Effect.runPromise(guarded.listen({ upstream: address("driver"), tap: address("tap") }));
    await Effect.runPromise(unguarded.listen({ upstream: address("driver"), tap: address("plain-tap") }));
    await Effect.runPromise(
      windowsTap.listen({ upstream: address("driver"), tap: address("windows-tap"), agentAddress: address }),
    );
    await Effect.runPromise(linuxTap.listen({ upstream: address("driver"), tap: address("linux-tap") }));
    const windowsClient = new LineClient(address("windows-tap"));
    const linuxClient = new LineClient(address("linux-tap"));
    clients.push(windowsClient, linuxClient);
    results.push(...(await checkRecoveryReads(windowsClient, linuxClient, batches)));
    const agentAddress = windowsTap.addressFor(AGENT);
    assert.ok(agentAddress);
    while (!windowsTap.openAddresses().includes(agentAddress)) await new Promise(setImmediate);
    const agentClient = new LineClient(agentAddress);
    clients.push(agentClient);
    results.push(await checkLateReadAfterStop(windowsTap, agentClient, batches, holdRead));

    const client = new LineClient(address("tap"));
    const plainClient = new LineClient(address("plain-tap"));
    clients.push(client, plainClient);

    locked = true;
    lockAtAnswer = true;
    const before = read(await plainClient.call("get_window_state", READ));
    assert.deepEqual(before.pictures, [SCREEN_PNG], "without the lock check the wrong picture reaches the agent");
    results.push({ name: "no lock check: the screen copy reaches the agent", pictures: before.pictures.length });

    for (const { name, tool, args, lock, pictures, notes, isError } of CASES) {
      locked = lock === "locked" || lock === "unlocks";
      lockAtAnswer = lock === "locked" || lock === "locks";
      const answer = read(await client.call(tool, args));
      assert.deepEqual(answer.pictures, pictures, `${name}: pictures`);
      assert.equal(answer.notes, notes, `${name}: notes`);
      assert.equal(answer.isError, isError, `${name}: isError`);
      const serialized = JSON.stringify(answer);
      if (notes > 0 && !pictures.includes(APP_PNG)) {
        assert.ok(!serialized.includes("screenshot_width"), `${name}: no picture size`);
        assert.ok(!serialized.includes("orders.png"), `${name}: no picture file`);
      }
      if (tool === "get_window_state" && args.include_accessibility_tree !== false) {
        assert.ok(answer.texts.includes(TREE), `${name}: the window text stays`);
        assert.equal(answer.structured.snapshot_id, "s0000000a", `${name}: the snapshot stays`);
      }
      if (tool === "run_script") {
        assert.deepEqual(answer.structured.value, { orders: 3 }, `${name}: the script result stays`);
        const savesPicture = String(args.script).includes("screenshot_out_file");
        assert.equal(serialized.includes("The image file that this call wrote"), savesPicture, `${name}: file note`);
      }
      if (tool === "verify_state")
        assert.equal(answer.structured.status, "satisfied", `${name}: the check result stays`);
      results.push({ name, pictures: answer.pictures.length, notes: answer.notes, isError: answer.isError });
    }

    const fresh = { pid: 4242, window_id: 777 };
    locked = true;
    lockAtAnswer = true;
    await client.call("get_window_state", fresh);
    await client.call("click", { ...fresh, x: 1, y: 1 });
    assert.equal(guarded.lastPointer(60_000), null, "a removed picture places no cursor");
    await client.call("get_window_state", { ...fresh, own_pixels: true });
    await client.call("click", { ...fresh, x: 1, y: 1 });
    assert.equal(guarded.lastPointer(60_000)?.screenshotWidth, 1280, "the app's own picture places the cursor");
    results.push({ name: "only a kept picture places the cursor" });
    passed = true;
  } finally {
    for (const client of clients) client.close();
    await Effect.runPromise(guarded.close());
    await Effect.runPromise(unguarded.close());
    await Effect.runPromise(windowsTap.close());
    await Effect.runPromise(linuxTap.close());
    await new Promise<void>((closed) => driver.close(() => closed()));
    await rm(work, { recursive: true, force: true });
    writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ passed, results }, null, 2)}\n`);
  }
  process.stdout.write(`${results.length} checks passed. Report: ${join(OUT, "report.json")}\n`);
}

await main();
