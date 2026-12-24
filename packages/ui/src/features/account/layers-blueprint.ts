import {
  type Block,
  drawAvatar,
  easeOut,
  easeTravel,
  type Frame,
  ink,
  isAvatar,
  LIGHTS_MS,
  type LookPlan,
  marksOf,
  span,
  spot,
  traceBox,
  type View,
  wash,
} from "./layers-frame";
import type { DrawingBox } from "./window-drawing";

function drawGuides(frame: Frame, { box, top }: Block, alpha: number): void {
  const { pen, view, inks } = frame;
  if (top < 1 || alpha <= 0) return;
  pen.beginPath();
  for (const x of [box.x + 6, box.x + box.width - 6]) {
    for (const y of [box.y + 6, box.y + box.height - 6]) {
      const head = spot(view, x, y, top);
      const foot = spot(view, x, y, 0);
      pen.moveTo(head.x, head.y);
      pen.lineTo(foot.x, foot.y);
    }
  }
  pen.setLineDash([4, 4]);
  ink(frame, inks.lilac, alpha * 0.45, 1);
  pen.stroke();
  pen.setLineDash([]);
}

function edgeLength(view: View, { x, y, width, height }: DrawingBox): number {
  const corner = spot(view, x, y, 0);
  const across = spot(view, x + width, y, 0);
  const down = spot(view, x, y + height, 0);
  return 2 * (Math.hypot(across.x - corner.x, across.y - corner.y) + Math.hypot(down.x - corner.x, down.y - corner.y));
}

function drawBlueprint(frame: Frame): void {
  const { pen, view, blocks, time, calm, inks } = frame;
  const loose = 1 - calm;
  for (const block of [...blocks].sort((one, two) => one.height - two.height || one.index - two.index)) {
    const { sheet, box, top, corners, index } = block;
    frame.veil = block.shown;
    const begun = Math.min(520, index * 38);
    const drawn = easeTravel(span(time, begun, 620));
    if (drawn <= 0) continue;
    const filled = span(time, begun + 260, 360);
    const color = sheet.name === "asked" || sheet.name === "composer" ? inks.askedTop : inks.lilac;
    if (sheet.name !== "window" && sheet.name !== "card") {
      drawGuides(frame, block, span(time, 640 + index * 12, 300) * (1 - span(calm, 0, 0.3)));
    }
    traceBox(frame, box, top, corners);
    wash(frame, inks.paper, filled * 0.78);
    if (sheet.name === "asked") wash(frame, inks.asked, filled * 0.26);
    const length = edgeLength(view, box);
    pen.setLineDash(drawn < 1 ? [length * drawn, length * 2] : []);
    ink(frame, color, 1, 1.5);
    pen.stroke();
    const since = time - LIGHTS_MS - index * 140;
    const lap = sheet.name === "window" ? 3600 : 2600;
    if (since > 0 && loose > 0) {
      const tail = length * 0.07;
      pen.lineCap = "round";
      pen.setLineDash([tail, length * 3]);
      pen.lineDashOffset = tail - ((since % lap) / lap) * (length + tail);
      ink(frame, inks.text, 1 - span(calm, 0, 0.35), 2.8);
      pen.stroke();
      pen.lineDashOffset = 0;
    }
    pen.setLineDash([]);
    for (const mark of marksOf(block)) {
      if (isAvatar(mark)) {
        drawAvatar(frame, block, mark, filled * mark.shown);
        continue;
      }
      traceBox(frame, mark.box, top, mark.name === "icon" ? 4 : mark.box.height / 2);
      ink(frame, color, 0.8 * filled * mark.shown, 1.2);
      pen.stroke();
    }
  }
}

export const BLUEPRINT: LookPlan = {
  draw: drawBlueprint,
  start: { tip: 0, turn: 0 },
  rest: { tip: 56, turn: -45 },
  sway: { tip: 52, turn: -38 },
  stretch: 1.15,
  slab: 0,
  composer: 1,
  share: { width: 0.72, height: 0.8 },
  fillsRoom: false,
  raised: (index, time) => easeOut(span(time, 520 + index * 12, 900)),
};
