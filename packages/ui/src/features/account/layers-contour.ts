import {
  clamp,
  drawMarks,
  easeOut,
  type Frame,
  ink,
  inkOf,
  LIGHTS_MS,
  type LookPlan,
  mix,
  RISE_MS,
  span,
  traceBox,
  wash,
} from "./layers-frame";

const SLICE = 11;

function drawContour(frame: Frame): void {
  const { pen, blocks, time, calm, slab, inks } = frame;
  const highest = Math.max(...blocks.map((block) => block.top), 1);
  const tallest = Math.max(...blocks.map((block) => block.height), 1);
  const lowest = -slab * (1 - calm);
  const level = mix(lowest, highest + 40, easeOut(span(time, 80, RISE_MS - 100)));
  const wave = mix(lowest - 60, highest + 260, ((Math.max(0, time - LIGHTS_MS) / 2800) % 1) ** 0.9);
  const slices = blocks.flatMap((block) => {
    const foot = block.parent?.height ?? (block.sheet.name === "window" ? -slab : 0);
    const tall = block.height - foot;
    const count = Math.max(1, Math.round(tall / SLICE));
    return Array.from({ length: count }, (_, nth) => {
      const up = (nth + 1) / count;
      const high = clamp((mix(foot, block.height, up) + slab) / (tallest + slab));
      return { block, up, high, z: mix(block.floor, block.top, up), roof: nth === count - 1 };
    });
  });
  slices.sort((one, two) => one.high - two.high || one.block.index - two.block.index);
  for (const { block, up, high, z, roof } of slices) {
    const kept = roof ? 1 : 1 - span(calm, 0.6, 0.35);
    const born = (calm > 0 ? 1 : span(level - z, 0, 26)) * kept;
    if (born <= 0) continue;
    frame.veil = block.shown;
    const own = block.sheet.name === "asked" || block.sheet.name === "composer";
    const spread = 26 * (1 - up) ** 2.4 * (1 - calm);
    const fresh = (1 - span(level - z, 0, 90)) * (1 - span(calm, 0, 0.5)) * kept;
    const near = time > LIGHTS_MS ? Math.max(0, 1 - Math.abs(z - wave) / 46) : 0;
    const shine = Math.max(fresh, near * (1 - calm));
    traceBox(frame, block.box, z, block.corners, spread);
    wash(frame, inks.paper, born * 0.94);
    if (block.sheet.name === "asked") wash(frame, inks.asked, born * (roof ? 0.5 : 0.12));
    const low = own ? inkOf(block, inks) : inks.lilac;
    ink(frame, low, born * mix(0.4, 0.8, high), roof ? 1.5 : 1);
    pen.stroke();
    if (!own) {
      ink(frame, inks.indigo, born * high * 0.7, roof ? 1.5 : 1);
      pen.stroke();
    }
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
  raised: () => 1,
};
