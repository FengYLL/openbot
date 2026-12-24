import {
  type Block,
  clamp,
  drawMarks,
  easeOut,
  type Frame,
  type FrontEdge,
  frontFits,
  ink,
  inkOf,
  LIGHTS_MS,
  type LookPlan,
  mix,
  RISE_MS,
  span,
  traceBox,
  traceFrontBand,
  traceFrontLine,
  type View,
  wash,
} from "./layers-frame";

const SLICE = 11;
const COVER = 0.94;
const STACK_COVER = 0.997;
const RIM_STEPS = 2;
const RIM_SPARE = 3;
const ROUND_SHARE = 0.3;

interface Slice {
  block: Block;
  up: number;
  high: number;
  z: number;
  roof: boolean;
  next: Slice | undefined;
}

interface Covered {
  view: View;
  calm: number;
  block: Block;
  z: number;
  spread: number;
  next: Slice;
}

function spreadOf(up: number, calm: number): number {
  return 26 * (1 - up) ** 2.4 * (1 - calm);
}

function frontOf({ view, calm, block, z, spread, next }: Covered): FrontEdge | undefined {
  const sine = view.lift / view.scale;
  const shift = ((next.z - z) * sine) / Math.sqrt(1 - sine ** 2);
  const wider = spread - spreadOf(next.up, calm);
  if (wider * view.scale >= shift * Math.min(view.a, -view.c)) return undefined;
  const { box, corners } = block;
  const depth = shift * RIM_STEPS + (Math.max(...corners) + spread) * ROUND_SHARE + RIM_SPARE / view.scale;
  const front = { box, corners, z, grow: spread, depth };
  return frontFits(front) ? front : undefined;
}

function coverOf(one: number, two: number): number {
  return 1 - (1 - one) * (1 - two);
}

const blends = new Map<string, string>();

function blendOf({ pen, inks }: Frame, share: number): string {
  const blend = `color-mix(in srgb, ${inks.indigo} ${share}%, ${inks.lilac})`;
  const known = blends.get(blend);
  if (known) return known;
  pen.strokeStyle = blend;
  const resolved = String(pen.strokeStyle);
  blends.set(blend, resolved);
  return resolved;
}

function drawContour(frame: Frame): void {
  const { pen, view, blocks, time, calm, slab, inks } = frame;
  const highest = Math.max(...blocks.map((block) => block.top), 1);
  const tallest = Math.max(...blocks.map((block) => block.height), 1);
  const lowest = -slab * (1 - calm);
  const level = mix(lowest, highest + 40, easeOut(span(time, 80, RISE_MS - 100)));
  const wave = mix(lowest - 60, highest + 260, ((Math.max(0, time - LIGHTS_MS) / 2800) % 1) ** 0.9);
  const slices = blocks.flatMap((block) => {
    const foot = block.parent?.height ?? (block.sheet.name === "window" ? -slab : 0);
    const tall = block.height - foot;
    const count = Math.max(1, Math.round(tall / SLICE));
    const stack: Slice[] = [];
    for (let nth = count - 1; nth >= 0; nth -= 1) {
      const up = (nth + 1) / count;
      const high = clamp((mix(foot, block.height, up) + slab) / (tallest + slab));
      stack.push({ block, up, high, z: mix(block.floor, block.top, up), roof: nth === count - 1, next: stack.at(-1) });
    }
    return stack;
  });
  slices.sort((one, two) => one.high - two.high || one.block.index - two.block.index);
  for (const { block, up, high, z, roof, next } of slices) {
    const kept = roof ? 1 : 1 - span(calm, 0.6, 0.35);
    const born = (calm > 0 ? 1 : span(level - z, 0, 26)) * kept;
    if (born <= 0) continue;
    frame.veil = block.shown;
    const own = block.sheet.name === "asked" || block.sheet.name === "composer";
    const spread = spreadOf(up, calm);
    const covered = next && calm === 0 && level - next.z >= 26;
    const front = covered ? frontOf({ view, calm, block, z, spread, next }) : undefined;
    const fresh = (1 - span(level - z, 0, 90)) * (1 - span(calm, 0, 0.5)) * kept;
    const near = time > LIGHTS_MS ? Math.max(0, 1 - Math.abs(z - wave) / 46) : 0;
    const shine = Math.max(fresh, near * (1 - calm));
    if (front) traceFrontBand(frame, front);
    else traceBox(frame, block.box, z, block.corners, spread);
    wash(frame, inks.paper, born * (roof && calm === 0 ? STACK_COVER : COVER));
    if (block.sheet.name === "asked") wash(frame, inks.asked, born * (roof ? 0.5 : 0.12));
    if (front) traceFrontLine(frame, front);
    const low = born * mix(0.4, 0.8, high);
    if (own) ink(frame, inkOf(block, inks), low, roof ? 1.5 : 1);
    else {
      const over = born * high * 0.7;
      const both = coverOf(low, over);
      const share = Math.round((over / both) * 100);
      ink(frame, blendOf(frame, share), both, roof ? 1.5 : 1);
    }
    pen.stroke();
    if (shine > 0) {
      ink(frame, inks.text, shine * 0.8, roof ? 2 : 1.3);
      pen.stroke();
    }
    if (roof) drawMarks(frame, block, inks.text, 0.55, born);
  }
}

export const CONTOUR: LookPlan = {
  draw: drawContour,
  start: { tip: 60, turn: 14 },
  rest: { tip: 57, turn: 40 },
  sway: { tip: 61, turn: 52 },
  stretch: 1.15,
  slab: 66,
  composer: 0.62,
  share: { width: 0.76, height: 0.8 },
  fillsRoom: false,
  raised: () => 1,
};
