import {
  type Angle,
  type Block,
  chance,
  clamp,
  drawAvatar,
  easeOut,
  easeTravel,
  type Frame,
  ink,
  inkOf,
  isAvatar,
  type LookPlan,
  marksOf,
  mix,
  type Spot,
  span,
  spot,
  traceBox,
  wash,
} from "./layers-frame";
import type { DrawingBox } from "./window-drawing";

const REST: Angle = { tip: 52, turn: -28 };
const USUAL_SCALE = 0.7;

function behindFirst(turn: number) {
  return (one: Block, two: Block): number => {
    if (one.from.y + one.from.height <= two.from.y + 1) return -1;
    if (two.from.y + two.from.height <= one.from.y + 1) return 1;
    return turn < 0 ? two.from.x - one.from.x : one.from.x - two.from.x;
  };
}

function standingOrder(blocks: readonly Block[], turn: number): Block[] {
  const family = (parent: Block | undefined): Block[] =>
    blocks
      .filter((block) => block.parent === parent)
      .sort(behindFirst(turn))
      .flatMap((block) => [block, ...family(block)]);
  return family(undefined);
}

function handLine(frame: Frame, from: Spot, to: Spot, long: number, seed: number, drawn: number): void {
  const { pen, calm } = frame;
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  if (length < 1 || drawn <= 0) return;
  const loose = 1 - calm;
  const over = 7 * loose * chance(seed + 3) * span(length, 30, 60);
  const along = { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
  const steps = Math.max(2, Math.ceil((long * USUAL_SCALE) / 70));
  const full = length + over * 2;
  pen.beginPath();
  let last: Spot | undefined;
  for (let step = 0; step <= steps; step += 1) {
    const at = (step / steps) * full * drawn - over;
    const shake = (chance(seed + step * 5.3) - 0.5) * 2.6 * loose;
    const next = { x: from.x + along.x * at - along.y * shake, y: from.y + along.y * at + along.x * shake };
    if (!last) pen.moveTo(next.x, next.y);
    else pen.quadraticCurveTo(last.x, last.y, (last.x + next.x) / 2, (last.y + next.y) / 2);
    if (step === steps) pen.lineTo(next.x, next.y);
    last = next;
  }
  pen.stroke();
}

function handShape(
  frame: Frame,
  block: Block,
  corners: readonly Spot[],
  seed: number,
  drawn: number,
  color: string,
  alpha: number,
): void {
  for (const [index, from] of corners.entries()) {
    const to = corners[(index + 1) % corners.length];
    if (!to) continue;
    const long = index % 2 === 0 ? block.from.width : block.from.height;
    const part = clamp(drawn * corners.length - index);
    ink(frame, color, alpha, 1.5);
    handLine(frame, from, to, long, seed + index * 13, part);
    ink(frame, color, alpha * 0.45, 1);
    handLine(frame, from, to, long, seed + index * 13 + 400, part);
  }
}

function fillShape(frame: Frame, corners: readonly Spot[], alpha: number): void {
  frame.pen.beginPath();
  for (const corner of corners) frame.pen.lineTo(corner.x, corner.y);
  frame.pen.closePath();
  wash(frame, frame.inks.paper, alpha);
}

function hatch(
  frame: Frame,
  face: readonly [Spot, Spot, Spot, Spot],
  long: number,
  gap: number,
  seed: number,
  shown: number,
): void {
  const [topLeft, topRight, bottomRight, bottomLeft] = face;
  const length = Math.hypot(topRight.x - topLeft.x, topRight.y - topLeft.y);
  const count = Math.floor((long * USUAL_SCALE) / gap);
  const slant = 9 / Math.max(9, length);
  frame.pen.beginPath();
  for (let line = 1; line < count * shown; line += 1) {
    const at = (line + (chance(seed + line) - 0.5) * 0.7) / count;
    const end = clamp(at - slant);
    const reach = 0.72 + chance(seed + line * 3) * 0.28;
    const head = { x: mix(topLeft.x, topRight.x, at), y: mix(topLeft.y, topRight.y, at) };
    const foot = { x: mix(bottomLeft.x, bottomRight.x, end), y: mix(bottomLeft.y, bottomRight.y, end) };
    frame.pen.moveTo(head.x, head.y);
    frame.pen.lineTo(mix(head.x, foot.x, reach), mix(head.y, foot.y, reach));
  }
  frame.pen.stroke();
}

function crayon(frame: Frame, corners: readonly Spot[], color: string, seed: number, shown: number): void {
  const { pen } = frame;
  const left = Math.min(...corners.map((corner) => corner.x));
  const right = Math.max(...corners.map((corner) => corner.x));
  const top = Math.min(...corners.map((corner) => corner.y));
  const bottom = Math.max(...corners.map((corner) => corner.y));
  const tall = bottom - top;
  pen.save();
  pen.beginPath();
  for (const corner of corners) pen.lineTo(corner.x, corner.y);
  pen.closePath();
  pen.clip();
  pen.beginPath();
  pen.lineJoin = "round";
  const reach = left - tall + (right - left + tall * 2) * shown;
  let line = 0;
  for (let x = left - tall; x < reach; x += 8) {
    line += 1;
    pen.lineTo(x + chance(seed + line) * 3, bottom + 4);
    pen.lineTo(x + tall + chance(seed + line * 7) * 3, top - 4);
  }
  ink(frame, color, 0.75, 3);
  pen.stroke();
  pen.restore();
}

function squiggle(frame: Frame, box: DrawingBox, z: number, seed: number, shown: number): void {
  const { pen, view, calm } = frame;
  const middle = box.y + box.height / 2;
  const wide = Math.max(1, Math.round((box.width * USUAL_SCALE) / 5));
  const swing = Math.min(8, box.height * 0.6) * (1 - calm);
  pen.beginPath();
  for (let step = 0; step <= wide * shown; step += 1) {
    const side = step % 2 === 0 ? -1 : 1;
    const next = spot(view, box.x + (box.width * step) / wide, middle + side * swing * chance(seed + step), z);
    pen.lineTo(next.x, next.y);
  }
  pen.stroke();
}

function writeMarks(frame: Frame, block: Block, seed: number, written: number): void {
  const { view, inks } = frame;
  const { top } = block;
  for (const mark of marksOf(block)) {
    const { box, nth, shown } = mark;
    if (isAvatar(mark)) {
      drawAvatar(frame, block, mark, written * shown);
      continue;
    }
    ink(frame, inks.text, 0.7 * written * shown, 1.2);
    if (mark.name === "line") {
      squiggle(frame, box, top, seed + nth * 11, written);
      continue;
    }
    const right = box.x + box.width;
    const bottom = box.y + box.height;
    const corners = [
      spot(view, box.x, box.y, top),
      spot(view, right, box.y, top),
      spot(view, right, bottom, top),
      spot(view, box.x, bottom, top),
    ];
    for (const [side, corner] of corners.entries()) {
      const next = corners[(side + 1) % 4];
      if (next) handLine(frame, corner, next, box.width, seed + nth * 7 + side, written);
    }
  }
}

function drawSketch(frame: Frame): void {
  const { pen, view, time, calm, inks } = frame;
  const loose = 1 - calm;
  pen.lineCap = "round";
  for (const block of standingOrder(frame.blocks, REST.turn)) {
    const { box, from, floor, top, index } = block;
    const tall = block.height - (block.parent?.height ?? 0);
    frame.veil = block.shown;
    const seed = index * 57 + 5;
    const color = inkOf(block, inks);
    const start = Math.min(560, index * 40);
    const drawn = easeTravel(span(time, start, 640));
    if (drawn <= 0) continue;
    const shade = span(time, 860 + index * 25, 460);
    const right = box.x + box.width;
    const bottom = box.y + box.height;
    const roof = [
      spot(view, box.x, box.y, top),
      spot(view, right, box.y, top),
      spot(view, right, bottom, top),
      spot(view, box.x, bottom, top),
    ] as const;
    const west = spot(view, box.x, box.y, floor);
    const front = spot(view, box.x, bottom, floor);
    const east = spot(view, right, bottom, floor);
    if (top - floor > 1) {
      fillShape(frame, [roof[3], roof[2], east, front], drawn);
      fillShape(frame, [roof[0], roof[3], front, west], drawn);
      ink(frame, color, 0.34 * loose, 1);
      hatch(frame, [roof[3], roof[2], east, front], from.width, 9, seed, shade);
      ink(frame, color, 0.55 * loose, 1);
      hatch(frame, [roof[0], roof[3], front, west], from.height, 5, seed + 9, shade);
      ink(frame, color, 0.85 * loose, 1.4);
      handLine(frame, roof[3], front, tall, seed + 21, drawn);
      handLine(frame, roof[2], east, tall, seed + 22, drawn);
      handLine(frame, roof[0], west, tall, seed + 23, drawn);
      handLine(frame, front, east, from.width, seed + 24, drawn);
      handLine(frame, west, front, from.height, seed + 25, drawn);
    }
    fillShape(frame, roof, drawn);
    if (block.sheet.name === "asked") crayon(frame, roof, inks.asked, seed, shade);
    if (loose > 0.01) handShape(frame, block, roof, seed, drawn, color, 0.9 * loose);
    if (calm > 0.01) {
      traceBox(frame, box, top, block.corners);
      ink(frame, color, 0.5 * calm, 1);
      pen.stroke();
    }
    writeMarks(frame, block, seed, span(time, start + 420, 620));
  }
}

export const SKETCH: LookPlan = {
  draw: drawSketch,
  start: { tip: 14, turn: -4 },
  rest: REST,
  sway: { tip: 55, turn: -40 },
  stretch: 0.62,
  slab: 34,
  composer: 0.8,
  share: { width: 0.76, height: 0.78 },
  fillsRoom: false,
  raised: (index, time) => easeOut(span(time, 620 + index * 22, 760)),
};
