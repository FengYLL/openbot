import { stillFacesEnabled } from "../../document-rendering";
import { BLUEPRINT } from "./layers-blueprint";
import { CONTOUR } from "./layers-contour";
import {
  type Aim,
  type Angle,
  type Block,
  type Corners,
  clamp,
  cornerSize,
  easeOut,
  easeSmooth,
  type Frame,
  type Inks,
  type LayersPicture,
  type LookPlan,
  mix,
  RISE_MS,
  type Spot,
  span,
  spot,
  type View,
  viewOf,
} from "./layers-frame";
import type { LayersLook } from "./layers-looks";
import { startPace } from "./layers-pace";
import type { LayersSeat } from "./layers-run";
import { SIGNAL } from "./layers-signal";
import { SKETCH } from "./layers-sketch";
import type { DrawingBox, DrawingMark, FoundWindow, WindowDrawing } from "./window-drawing";

const TRAVEL_MS = 840;
const VANISH_MS = 400;
const SWAP_MS = 520;
const GONE_DELAY_MS = 780;
const GONE_MS = 300;
const APPEAR_MS = 360;
const SWAY_MS = 7000;
const STILL_AT_MS = 4300;
const SHARPEST = 2;
const STEADY_GAP_MS = 34;
const STEADY_FRAMES = 2;
const STEADY_LIMIT_MS = 250;
const AREA_MARGIN = 32;
const AREA_STEPS = 6;
const AREA_GRID = 4;
const FLAT: Aim = { tip: 0, turn: 0, scale: 1, x: 0, y: 0 };
const PLANS: Record<LayersLook, LookPlan> = {
  blueprint: BLUEPRINT,
  signal: SIGNAL,
  sketch: SKETCH,
  contour: CONTOUR,
};

export { RISE_MS };
export const LAND_MS = GONE_DELAY_MS + GONE_MS;

export interface LayersStage {
  root: HTMLElement;
  room: HTMLElement;
  canvas: HTMLCanvasElement;
}

export interface LayersMotion {
  still: () => boolean;
  risen: () => Promise<void>;
  land: (found: FoundWindow) => Promise<void>;
  stop: () => void;
}

interface Landing {
  at: number;
  from: Aim;
}

interface WantedLanding {
  found: FoundWindow;
  since: number;
}

export function sameMarks(one: readonly DrawingMark[], two: readonly DrawingMark[]): boolean {
  if (one.length !== two.length) return false;
  return one.every((mark, index) => {
    const other = two[index];
    return (
      other?.name === mark.name &&
      other.box.x === mark.box.x &&
      other.box.y === mark.box.y &&
      other.box.width === mark.box.width
    );
  });
}

function readCorners(corner: string, box: DrawingBox): Corners {
  const size = Math.min(box.width, box.height);
  const sizes = (corner.split("/")[0] ?? "").trim().split(/\s+/);
  const topLeft = cornerSize(sizes[0], size);
  const topRight = sizes[1] ? cornerSize(sizes[1], size) : topLeft;
  const bottomRight = sizes[2] ? cornerSize(sizes[2], size) : topLeft;
  const bottomLeft = sizes[3] ? cornerSize(sizes[3], size) : topRight;
  return [topLeft, topRight, bottomRight, bottomLeft];
}

function planBlocks(plan: LookPlan, drawing: WindowDrawing): Block[] {
  const blocks: Block[] = [];
  for (const [index, sheet] of drawing.sheets.entries()) {
    const board = sheet.name === "window";
    const parent = sheet.above === undefined ? undefined : blocks[sheet.above];
    const stretch = plan.stretch * (sheet.name === "composer" ? plan.composer : 1);
    const from = { ...sheet.box, x: sheet.box.x - drawing.width / 2, y: sheet.box.y - drawing.height / 2 };
    const corners = readCorners(sheet.corner, sheet.box);
    blocks.push({
      sheet,
      nth: blocks.filter((other) => other.sheet.name === sheet.name).length,
      index,
      parent: board ? undefined : (parent ?? blocks.find((other) => other.sheet.name === "window")),
      from,
      to: undefined,
      fromCorners: corners,
      toCorners: corners,
      height: board ? 0 : Math.max(sheet.height * stretch, (parent?.height ?? 0) + 24),
      realMarks: undefined,
      swapped: 0,
      shown: 1,
      box: from,
      corners,
      floor: 0,
      top: 0,
    });
  }
  return blocks;
}

interface Extent {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function extentOf(plan: LookPlan, view: View, blocks: readonly Block[]): Extent {
  const seen = blocks.flatMap(({ from, height, sheet }) =>
    [from.x, from.x + from.width].flatMap((x) =>
      [from.y, from.y + from.height].flatMap((y) => [
        spot(view, x, y, height),
        spot(view, x, y, sheet.name === "window" ? -plan.slab : height),
      ]),
    ),
  );
  return {
    left: Math.min(...seen.map((point) => point.x)),
    right: Math.max(...seen.map((point) => point.x)),
    top: Math.min(...seen.map((point) => point.y)),
    bottom: Math.max(...seen.map((point) => point.y)),
  };
}

function aimAt(plan: LookPlan, angle: Angle, room: HTMLElement, blocks: readonly Block[]): Aim {
  const { left, right, top, bottom } = extentOf(plan, viewOf({ ...FLAT, ...angle }, { x: 0, y: 0 }), blocks);
  const scale = Math.min(
    (room.clientWidth * plan.share.width) / (right - left),
    (room.clientHeight * plan.share.height) / (bottom - top),
  );
  return { ...angle, scale, x: (-(left + right) / 2) * scale, y: (-(top + bottom) / 2) * scale };
}

function mixAim(one: Aim, two: Aim, progress: number): Aim {
  return {
    tip: mix(one.tip, two.tip, progress),
    turn: mix(one.turn, two.turn, progress),
    scale: mix(one.scale, two.scale, progress),
    x: mix(one.x, two.x, progress),
    y: mix(one.y, two.y, progress),
  };
}

function areaOf(plan: LookPlan, blocks: readonly Block[], moves: readonly (readonly [Aim, Aim])[]): Extent {
  const extents = moves.flatMap(([one, two]) =>
    Array.from({ length: AREA_STEPS + 1 }, (_, step) =>
      extentOf(plan, viewOf(mixAim(one, two, step / AREA_STEPS), { x: 0, y: 0 }), blocks),
    ),
  );
  return {
    left: Math.min(...extents.map((extent) => extent.left)) - AREA_MARGIN,
    right: Math.max(...extents.map((extent) => extent.right)) + AREA_MARGIN,
    top: Math.min(...extents.map((extent) => extent.top)) - AREA_MARGIN,
    bottom: Math.max(...extents.map((extent) => extent.bottom)) + AREA_MARGIN,
  };
}

function areaIn(room: Extent, middle: Spot, area: Extent): Extent {
  const before = (edge: number): number => Math.floor(edge / AREA_GRID) * AREA_GRID;
  const after = (edge: number): number => Math.ceil(edge / AREA_GRID) * AREA_GRID;
  return {
    left: Math.max(room.left, before(middle.x + area.left)),
    right: Math.min(room.right, after(middle.x + area.right)),
    top: Math.max(room.top, before(middle.y + area.top)),
    bottom: Math.min(room.bottom, after(middle.y + area.bottom)),
  };
}

function mixBox(one: DrawingBox, two: DrawingBox, progress: number): DrawingBox {
  return {
    x: mix(one.x, two.x, progress),
    y: mix(one.y, two.y, progress),
    width: mix(one.width, two.width, progress),
    height: mix(one.height, two.height, progress),
  };
}

function mixCorners(one: Corners, two: Corners, progress: number): Corners {
  return [
    mix(one[0], two[0], progress),
    mix(one[1], two[1], progress),
    mix(one[2], two[2], progress),
    mix(one[3], two[3], progress),
  ];
}

function readInks(root: HTMLElement): Inks {
  const probe = document.createElement("span");
  root.appendChild(probe);
  const read = (token: string, deeper = 0): string => {
    probe.style.color = `color-mix(in srgb, var(--openbot-text-primary) ${deeper}%, var(${token}))`;
    return getComputedStyle(probe).color;
  };
  const inks = {
    text: read("--openbot-text-primary"),
    paper: read("--openbot-bg-frame"),
    lilac: read("--openbot-splash-lilac", 18),
    asked: read("--openbot-splash-asked"),
    askedTop: read("--openbot-splash-asked-top", 18),
    indigo: read("--openbot-splash-indigo-top", 18),
    mint: read("--openbot-splash-mint-top", 32),
    violet: read("--openbot-splash-violet-top", 18),
  };
  probe.remove();
  return inks;
}

function loadPictures(pictures: Map<string, LayersPicture>, marks: readonly DrawingMark[]): Promise<void> {
  const loads = marks.map(({ picture: source }) => {
    if (!source) return undefined;
    const known = pictures.get(source);
    if (known) return known.decoded;
    const image = new Image();
    image.src = source;
    const decoded = image.decode();
    pictures.set(source, { image, decoded, shownAt: undefined });
    return decoded;
  });
  return Promise.allSettled(loads).then(() => undefined);
}

function showLoaded(pictures: ReadonlyMap<string, LayersPicture>, time: number, still: boolean): void {
  for (const picture of pictures.values()) {
    if ((still || picture.shownAt === undefined) && picture.image.complete && picture.image.naturalWidth > 0) {
      picture.shownAt = still ? Number.NEGATIVE_INFINITY : time;
    }
  }
}

function moment(): { reached: Promise<void>; reach: () => void } {
  let reach = (): void => {};
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  return { reached, reach };
}

export function startLayers({ root, room, canvas }: LayersStage, seat: LayersSeat, startsStill: boolean): LayersMotion {
  const { drawing, pictures } = seat;
  const plan = PLANS[seat.look];
  const pen = canvas.getContext("2d");
  const blocks = planBlocks(plan, drawing);
  const middle = { x: room.clientWidth / 2, y: room.clientHeight / 2 };
  const rest = aimAt(plan, plan.rest, room, blocks);
  const sway = aimAt(plan, plan.sway, room, blocks);
  const start = { ...aimAt(plan, plan.start, room, blocks), scale: rest.scale * 0.94 };
  const wholeRoom: Extent = { left: 0, right: room.clientWidth, top: 0, bottom: room.clientHeight };
  const area = plan.fillsRoom
    ? wholeRoom
    : areaIn(
        wholeRoom,
        middle,
        areaOf(plan, blocks, [
          [start, rest],
          [rest, sway],
        ]),
      );
  const pace = startPace();
  const risen = moment();
  const landed = moment();
  let inks = readInks(root);
  let landing: Landing | undefined;
  let wanted: WantedLanding | undefined;
  let steady = 0;
  let last = performance.now();
  let request = 0;
  let still = startsStill || seat.restedAt() !== undefined;
  let stillAt = seat.restedAt() ?? STILL_AT_MS;
  let stopped = false;

  function aimNow(time: number): Aim {
    if (time < RISE_MS) return mixAim(start, rest, easeSmooth(time / RISE_MS));
    return mixAim(rest, sway, (1 - Math.cos((Math.PI * (time - RISE_MS)) / SWAY_MS)) / 2);
  }

  function moveBlocks(time: number, calm: number): void {
    const since = landing ? time - landing.at : 0;
    for (const block of blocks) {
      const grown = plan.raised(block.index, time) * (1 - calm);
      block.box = block.to ? mixBox(block.from, block.to, calm) : block.from;
      block.corners = mixCorners(block.fromCorners, block.toCorners, calm);
      block.top = block.height * grown;
      block.floor = block.sheet.name === "window" ? -plan.slab * grown : (block.parent?.top ?? 0);
      block.swapped = span(since, 0, SWAP_MS);
      block.shown = landing && !block.to ? 1 - span(since, 0, VANISH_MS) : 1;
    }
  }

  function sizeCanvas(density: number): Spot {
    const { left, right, top, bottom } = landing ? wholeRoom : area;
    const width = Math.round((right - left) * density);
    const height = Math.round((bottom - top) * density);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    canvas.style.translate = `${left}px ${top}px`;
    canvas.style.width = `${right - left}px`;
    canvas.style.height = `${bottom - top}px`;
    return { x: left, y: top };
  }

  function paint(time: number): void {
    if (!pen) return;
    const density = Math.min(SHARPEST, window.devicePixelRatio || 1);
    const corner = sizeCanvas(density);
    const calm = landing ? easeSmooth(span(time, landing.at, TRAVEL_MS)) : 0;
    moveBlocks(time, calm);
    showLoaded(pictures, time, still);
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.globalAlpha = 1;
    pen.clearRect(0, 0, canvas.width, canvas.height);
    pen.setTransform(density, 0, 0, density, 0, 0);
    const view = viewOf(landing ? mixAim(landing.from, FLAT, calm) : aimNow(time), {
      x: middle.x - corner.x,
      y: middle.y - corner.y,
    });
    const frame: Frame = { pen, density, view, blocks, time, calm, slab: plan.slab, veil: 1, inks, pictures };
    plan.draw(frame);
  }

  function run(now: number): void {
    const time = seat.animationTime(now);
    steady = now - last <= STEADY_GAP_MS ? steady + 1 : 0;
    last = now;
    if (wanted && (steady >= STEADY_FRAMES || now - wanted.since >= STEADY_LIMIT_MS)) startLanding(wanted.found, time);
    if (time >= RISE_MS && !landing && !wanted && pace.tooHeavy()) {
      seat.rest(time);
      holdStill(time);
      return;
    }
    const gone = landing ? span(time, landing.at + GONE_DELAY_MS, GONE_MS) : 0;
    if (pace.due(now) || gone === 1) {
      paint(time);
      room.style.opacity = String(easeOut(clamp(time / APPEAR_MS)));
      if (landing) root.style.opacity = String(1 - easeSmooth(gone));
    }
    if (time >= RISE_MS) risen.reach();
    if (gone === 1) {
      landed.reach();
      return;
    }
    request = requestAnimationFrame(run);
  }

  function holdStill(at: number): void {
    still = true;
    stillAt = at;
    cancelAnimationFrame(request);
    pace.stop();
    room.style.opacity = "1";
    paint(stillAt);
    risen.reach();
  }

  function goTo(block: Block, found: FoundWindow, origin: Spot): void {
    const place = found.sheets.filter((sheet) => sheet.name === block.sheet.name)[block.nth];
    if (!place) return;
    block.to = {
      ...place.box,
      x: place.box.x + found.left - origin.x,
      y: place.box.y + found.top - origin.y,
    };
    block.toCorners = readCorners(place.corner, place.box);
    if (sameMarks(block.sheet.marks, place.marks)) return;
    block.realMarks = place.marks.map((mark) => ({ ...mark }));
    void loadPictures(pictures, block.realMarks);
  }

  function startLanding(found: FoundWindow, time: number): void {
    wanted = undefined;
    const { left, top } = room.getBoundingClientRect();
    for (const block of blocks) goTo(block, found, { x: left + middle.x, y: top + middle.y });
    landing = { at: time, from: aimNow(time) };
  }

  function land(found: FoundWindow): Promise<void> {
    if (still) return Promise.resolve();
    wanted = { found, since: performance.now() };
    return landed.reached;
  }

  const theme = new MutationObserver(() => {
    inks = readInks(root);
    if (!still && !wanted && !landing && stillFacesEnabled()) holdStill(STILL_AT_MS);
    else if (still) paint(stillAt);
  });

  function stop(): void {
    stopped = true;
    cancelAnimationFrame(request);
    pace.stop();
    theme.disconnect();
    risen.reach();
    landed.reach();
  }

  const loaded = loadPictures(
    pictures,
    drawing.sheets.flatMap((sheet) => sheet.marks),
  );
  theme.observe(document.documentElement, { attributes: true });
  if (still) holdStill(stillAt);
  else run(performance.now());
  void loaded.then(() => {
    if (still && !stopped) paint(stillAt);
  });
  root.dataset.shown = "";
  return { still: () => still, risen: () => risen.reached, land, stop };
}
