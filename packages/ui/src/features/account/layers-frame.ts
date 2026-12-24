import type { DrawingBox, DrawingSheet, FoundMark } from "./window-drawing";

export const RISE_MS = 1500;
export const LIGHTS_MS = RISE_MS + 500;

const PICTURE_FADE_MS = 200;
const RADIANS = Math.PI / 180;

export interface Angle {
  tip: number;
  turn: number;
}

export interface Aim extends Angle {
  scale: number;
  x: number;
  y: number;
}

export interface Spot {
  x: number;
  y: number;
}

export type Corners = readonly [number, number, number, number];

export interface Block {
  sheet: DrawingSheet;
  nth: number;
  index: number;
  parent: Block | undefined;
  from: DrawingBox;
  to: DrawingBox | undefined;
  fromCorners: Corners;
  toCorners: Corners;
  height: number;
  realMarks: readonly FoundMark[] | undefined;
  swapped: number;
  shown: number;
  box: DrawingBox;
  corners: Corners;
  floor: number;
  top: number;
}

export interface Inks {
  text: string;
  paper: string;
  lilac: string;
  asked: string;
  askedTop: string;
  indigo: string;
  mint: string;
  violet: string;
}

export interface View {
  a: number;
  b: number;
  c: number;
  d: number;
  x: number;
  y: number;
  lift: number;
  scale: number;
}

export interface LayersPicture {
  image: HTMLImageElement;
  decoded: Promise<void>;
  shownAt: number | undefined;
}

export interface Frame {
  pen: CanvasRenderingContext2D;
  density: number;
  view: View;
  blocks: readonly Block[];
  time: number;
  calm: number;
  slab: number;
  veil: number;
  inks: Inks;
  pictures: ReadonlyMap<string, LayersPicture>;
}

export interface LookPlan {
  draw: (frame: Frame) => void;
  start: Angle;
  rest: Angle;
  sway: Angle;
  stretch: number;
  slab: number;
  composer: number;
  share: { width: number; height: number };
  fillsRoom: boolean;
  raised: (index: number, time: number) => number;
}

export interface ShownMark {
  name: FoundMark["name"];
  nth: number;
  box: DrawingBox;
  tint: number;
  picture: string | undefined;
  corner: string | undefined;
  shown: number;
}

export function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function span(time: number, delay: number, duration: number): number {
  return clamp((time - delay) / duration);
}

export function easeOut(progress: number): number {
  return 1 - (1 - progress) ** 4;
}

export function easeTravel(progress: number): number {
  return progress < 0.5 ? 8 * progress ** 4 : 1 - (-2 * progress + 2) ** 4 / 2;
}

export function easeSmooth(progress: number): number {
  return progress ** 3 * (progress * (progress * 6 - 15) + 10);
}

export function mix(one: number, two: number, progress: number): number {
  return one + (two - one) * progress;
}

export function chance(seed: number): number {
  const value = Math.sin(seed * 127.1 + 11.7) * 43758.5453;
  return value - Math.floor(value);
}

export function viewOf(aim: Aim, middle: Spot): View {
  const cosTurn = Math.cos(aim.turn * RADIANS);
  const sinTurn = Math.sin(aim.turn * RADIANS);
  const cosTip = Math.cos(aim.tip * RADIANS);
  return {
    a: aim.scale * cosTurn,
    b: aim.scale * sinTurn * cosTip,
    c: -aim.scale * sinTurn,
    d: aim.scale * cosTurn * cosTip,
    x: middle.x + aim.x,
    y: middle.y + aim.y,
    lift: aim.scale * Math.sin(aim.tip * RADIANS),
    scale: aim.scale,
  };
}

export function spot(view: View, x: number, y: number, z: number): Spot {
  return { x: view.a * x + view.c * y + view.x, y: view.b * x + view.d * y + view.y - z * view.lift };
}

function onPlane({ pen, view, density }: Frame, z: number, trace: () => void): void {
  pen.setTransform(
    view.a * density,
    view.b * density,
    view.c * density,
    view.d * density,
    view.x * density,
    (view.y - z * view.lift) * density,
  );
  trace();
  pen.setTransform(density, 0, 0, density, 0, 0);
}

export function traceBox(frame: Frame, box: DrawingBox, z: number, corners: number | Corners, grow = 0): void {
  frame.pen.beginPath();
  onPlane(frame, z, () =>
    frame.pen.roundRect(
      box.x - grow,
      box.y - grow,
      Math.max(0, box.width + grow * 2),
      Math.max(0, box.height + grow * 2),
      typeof corners === "number" ? corners + grow : corners.map((corner) => corner + grow),
    ),
  );
}

export interface FrontEdge {
  box: DrawingBox;
  corners: Corners;
  z: number;
  grow: number;
  depth: number;
}

export function frontFits({ box, corners, grow, depth }: FrontEdge): boolean {
  const [, topRight, bottomRight, bottomLeft] = corners;
  const room = Math.min(box.width, box.height) + grow * 2;
  return room > depth * 2 + (Math.max(topRight, bottomRight, bottomLeft) + grow) * 2;
}

function addFrontLine(pen: CanvasRenderingContext2D, { box, corners, grow, depth }: FrontEdge): void {
  const [, topRight, bottomRight, bottomLeft] = corners;
  const left = box.x - grow;
  const top = box.y - grow;
  const right = box.x + box.width + grow;
  const bottom = box.y + box.height + grow;
  pen.moveTo(right - topRight - grow - depth, top);
  pen.arcTo(right, top, right, bottom, topRight + grow);
  pen.arcTo(right, bottom, left, bottom, bottomRight + grow);
  pen.arcTo(left, bottom, left, top, bottomLeft + grow);
  pen.lineTo(left, bottom - bottomLeft - grow - depth);
}

export function traceFrontLine(frame: Frame, edge: FrontEdge): void {
  frame.pen.beginPath();
  onPlane(frame, edge.z, () => addFrontLine(frame.pen, edge));
}

export function traceFrontBand(frame: Frame, edge: FrontEdge): void {
  const { pen } = frame;
  const { box, corners, grow, depth } = edge;
  const [, topRight, , bottomLeft] = corners;
  const right = box.x + box.width + grow - depth;
  const bottom = box.y + box.height + grow - depth;
  pen.beginPath();
  onPlane(frame, edge.z, () => {
    addFrontLine(pen, edge);
    pen.lineTo(box.x + depth + bottomLeft, bottom);
    pen.lineTo(right, bottom);
    pen.lineTo(right, box.y + depth + topRight);
    pen.closePath();
  });
}

export function ink({ pen, veil }: Frame, color: string, alpha: number, width: number): void {
  pen.strokeStyle = color;
  pen.globalAlpha = alpha * veil;
  pen.lineWidth = width;
}

export function wash({ pen, veil }: Frame, color: string, alpha: number): void {
  pen.fillStyle = color;
  pen.globalAlpha = alpha * veil;
  pen.fill();
}

function placeMarks({ box }: Block, marks: readonly FoundMark[], shown: number): ShownMark[] {
  if (shown <= 0) return [];
  return marks.map((mark, nth) => {
    const own = mark.picture ? mark.box : (mark.bare ?? mark.box);
    return {
      name: mark.name,
      nth,
      box: { ...own, x: box.x + own.x, y: box.y + own.y },
      tint: mark.tint ?? 0,
      picture: mark.picture,
      corner: mark.corner,
      shown,
    };
  });
}

export function marksOf(block: Block): ShownMark[] {
  if (!block.realMarks) return placeMarks(block, block.sheet.marks, 1);
  return [
    ...placeMarks(block, block.sheet.marks, 1 - block.swapped),
    ...placeMarks(block, block.realMarks, block.swapped),
  ];
}

export function isAvatar(mark: ShownMark): boolean {
  return mark.name === "avatar" || mark.picture !== undefined;
}

export function cornerSize(corner: string | undefined, size: number): number {
  const value = Number.parseFloat(corner ?? "0") || 0;
  return corner?.endsWith("%") ? (value / 100) * size : value;
}

function reachesOut(inner: DrawingBox, outer: DrawingBox): boolean {
  return (
    inner.x < outer.x ||
    inner.y < outer.y ||
    inner.x + inner.width > outer.x + outer.width ||
    inner.y + inner.height > outer.y + outer.height
  );
}

function drawCovering(pen: CanvasRenderingContext2D, image: HTMLImageElement, box: DrawingBox): void {
  const { naturalWidth, naturalHeight } = image;
  const scale = Math.max(box.width / naturalWidth, box.height / naturalHeight);
  const width = box.width / scale;
  const height = box.height / scale;
  const left = (naturalWidth - width) / 2;
  const top = (naturalHeight - height) / 2;
  pen.drawImage(image, left, top, width, height, box.x, box.y, box.width, box.height);
}

function paintAvatar(frame: Frame, mark: ShownMark, z: number, alpha: number): void {
  const { pen, pictures, inks, time, veil } = frame;
  const { box, tint } = mark;
  const picture = mark.picture ? pictures.get(mark.picture) : undefined;
  if (!picture) {
    traceBox(frame, box, z, box.height / 2);
    wash(frame, [inks.indigo, inks.mint, inks.violet][tint % 3] ?? inks.indigo, alpha);
    return;
  }
  if (picture.shownAt === undefined) return;
  traceBox(frame, box, z, cornerSize(mark.corner, box.height));
  pen.clip();
  pen.globalAlpha = alpha * veil * span(time, picture.shownAt, PICTURE_FADE_MS);
  onPlane(frame, z, () => drawCovering(pen, picture.image, box));
}

export function drawAvatar(frame: Frame, block: Block, mark: ShownMark, alpha: number): void {
  const { pen } = frame;
  pen.save();
  if (reachesOut(mark.box, block.box)) {
    traceBox(frame, block.box, block.top, block.corners);
    pen.clip();
  }
  paintAvatar(frame, mark, block.top, alpha);
  pen.restore();
}

export function drawMarks(frame: Frame, block: Block, color: string, alpha: number, written: number): void {
  const { pen, view } = frame;
  if (written <= 0) return;
  pen.lineCap = "round";
  for (const mark of marksOf(block)) {
    const { box, shown } = mark;
    if (isAvatar(mark)) {
      drawAvatar(frame, block, mark, written * shown);
      continue;
    }
    if (mark.name === "icon") {
      traceBox(frame, box, block.top, 4);
      ink(frame, color, alpha * written * shown, 1);
      pen.stroke();
      continue;
    }
    const middle = box.y + box.height / 2;
    const from = spot(view, box.x, middle, block.top);
    const to = spot(view, box.x + box.width * written, middle, block.top);
    pen.beginPath();
    pen.moveTo(from.x, from.y);
    pen.lineTo(to.x, to.y);
    ink(frame, color, alpha * shown, Math.max(1, box.height * view.scale * 0.32));
    pen.stroke();
  }
}

export function inkOf(block: Block, inks: Inks): string {
  if (block.sheet.name === "asked") return inks.askedTop;
  if (block.sheet.name === "composer") return inks.mint;
  return inks.text;
}
