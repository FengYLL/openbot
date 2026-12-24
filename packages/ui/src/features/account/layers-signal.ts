import {
  type Block,
  chance,
  clamp,
  drawMarks,
  easeOut,
  easeSmooth,
  easeTravel,
  type Frame,
  ink,
  LIGHTS_MS,
  type LookPlan,
  marksOf,
  mix,
  type Spot,
  span,
  spot,
  traceBox,
  wash,
} from "./layers-frame";

const PULSE_MS = 2400;
const TRAVEL_SHARE = 0.55;
const GLOW_SHARE = 0.07;
const BUS_MS = 5200;

interface Trace {
  points: Spot[];
  color: string;
  z: number;
  target: Block;
  nth: number;
}

function chamfer(points: readonly Spot[], cut: number): Spot[] {
  return points.flatMap((point, index) => {
    const before = points[index - 1];
    const after = points[index + 1];
    if (!before || !after) return [point];
    const toward = (other: Spot): Spot => {
      const length = Math.hypot(other.x - point.x, other.y - point.y);
      const share = length ? Math.min(cut, length / 2) / length : 0;
      return { x: mix(point.x, other.x, share), y: mix(point.y, other.y, share) };
    };
    return [toward(before), toward(after)];
  });
}

function findTraces({ blocks, view, inks }: Frame): Trace[] {
  const colors = [inks.indigo, inks.mint, inks.violet];
  const agents = blocks.filter((block) => block.sheet.name === "agent");
  const chat = blocks.find((block) => block.sheet.name === "chat");
  const rail = blocks.find((block) => block.sheet.name === "rail");
  const sidebar = blocks.find((block) => block.sheet.name === "sidebar");
  const talks = blocks.filter((block) => ["asked", "answer", "composer"].includes(block.sheet.name));
  const icons = rail ? marksOf(rail).filter((mark) => mark.name === "icon") : [];
  const traces: Trace[] = [];
  const join = (
    from: { x: number; y: number; z: number },
    lane: { x: number; z: number; drop: number; rise: number },
    target: Block,
    color: string,
  ) => {
    const end = target.box.y + target.box.height / 2;
    const flat = chamfer(
      [
        { x: lane.drop, y: from.y },
        { x: lane.x, y: from.y },
        { x: lane.x, y: end },
        { x: lane.rise, y: end },
      ],
      16,
    );
    traces.push({
      points: [
        spot(view, from.x, from.y, from.z),
        spot(view, lane.drop, from.y, from.z),
        ...flat.map((point) => spot(view, point.x, point.y, lane.z)),
        spot(view, lane.rise, end, target.top),
        spot(view, target.box.x, end, target.top),
      ],
      color,
      z: lane.z,
      target,
      nth: traces.length,
    });
  };
  if (rail) {
    const goals = agents.length ? agents.slice(0, 4) : talks;
    const edge = sidebar?.box.x ?? chat?.box.x ?? rail.box.x + rail.box.width;
    for (const [index, target] of goals.entries()) {
      const place = icons[Math.min(icons.length - 1, index * 2 + 1)]?.box;
      if (!place) continue;
      const from = { x: place.x + place.width, y: place.y + place.height / 2, z: rail.top };
      const lane = { drop: from.x + 3, x: edge - 4 - index * 3, rise: edge - 2, z: rail.top };
      join(from, lane, target, colors[index % 3] ?? inks.indigo);
    }
  }
  if (chat && agents.length) {
    for (const [index, target] of talks.entries()) {
      const agent = agents[index % agents.length];
      if (!agent) continue;
      const right = agent.box.x + agent.box.width;
      const from = { x: right, y: agent.box.y + agent.box.height * (0.35 + (index % 3) * 0.15), z: agent.top };
      const lane = {
        drop: Math.max(right, chat.box.x) + 10,
        x: chat.box.x + 30 + ((talks.length - index) % 6) * 14,
        rise: target.box.x - 14,
        z: agent.top,
      };
      lane.x = Math.min(lane.x, lane.rise);
      lane.drop = Math.min(lane.drop, lane.x);
      join(from, lane, target, colors[(index % agents.length) % 3] ?? inks.indigo);
    }
  }
  return traces;
}

function followLine(pen: CanvasRenderingContext2D, points: readonly Spot[]): number {
  let length = 0;
  let last: Spot | undefined;
  pen.beginPath();
  for (const point of points) {
    if (last) length += Math.hypot(point.x - last.x, point.y - last.y);
    pen.lineTo(point.x, point.y);
    last = point;
  }
  return length;
}

function dot(frame: Frame, at: Spot | undefined, size: number, color: string, alpha: number): void {
  if (!at) return;
  frame.pen.beginPath();
  frame.pen.arc(at.x, at.y, size, 0, Math.PI * 2);
  wash(frame, color, alpha);
}

function pulseOf(nth: number, time: number): { travel: number; arrived: number } {
  const since = time - LIGHTS_MS - nth * 330;
  if (since < 0) return { travel: 0, arrived: 0 };
  const phase = (since % PULSE_MS) / PULSE_MS;
  const travel = phase < TRAVEL_SHARE ? phase / TRAVEL_SHARE : 0;
  const arrived = span(phase, TRAVEL_SHARE, GLOW_SHARE) * (1 - span(phase, TRAVEL_SHARE + GLOW_SHARE, 0.34));
  return { travel, arrived };
}

function drawTrace(frame: Frame, { points, color, nth }: Trace): void {
  const { pen, time, calm } = frame;
  frame.veil = 1;
  const shown = easeTravel(span(time, 760 + nth * 70, 620));
  const bright = 1 - span(calm, 0, 0.3);
  if (shown <= 0 || bright <= 0) return;
  pen.lineCap = "round";
  pen.lineJoin = "round";
  const length = followLine(pen, points);
  pen.setLineDash([length * shown, length * 2]);
  ink(frame, color, 0.8 * bright, 1.6);
  pen.stroke();
  const { travel } = pulseOf(nth, time);
  if (travel > 0) {
    const tail = Math.min(90, length * 0.4);
    pen.setLineDash([tail, length * 3]);
    pen.lineDashOffset = tail - travel * (length + tail);
    for (const [width, alpha] of [
      [11, 0.12],
      [6, 0.28],
      [2.6, 1],
    ] as const) {
      ink(frame, color, alpha * bright, width);
      pen.stroke();
    }
    pen.lineDashOffset = 0;
  }
  pen.setLineDash([]);
  dot(frame, points[0], 3, color, bright * clamp(shown * 4));
  dot(frame, points.at(-1), 3, color, bright * span(shown, 0.8, 0.2));
}

function drawBus(frame: Frame, board: Block): void {
  const { pen, view, time, calm, inks } = frame;
  const shown = easeOut(span(time, 500, 900)) * (1 - span(calm, 0, 0.3));
  if (shown <= 0) return;
  const { box } = board;
  const reach = 620;
  for (let nth = 0; nth < 22; nth += 1) {
    const side = nth % 2 === 0 ? 1 : -1;
    const lane = Math.floor(nth / 2);
    const x = box.x + box.width * (0.12 + lane * 0.017 + (lane > 5 ? 0.52 : 0));
    const edge = side === 1 ? box.y + box.height : box.y;
    const bend = 60 + lane * 16;
    const path = [
      spot(view, x, edge, board.top),
      spot(view, x, edge + side * bend, board.top),
      spot(view, x + side * 90, edge + side * (bend + 90), board.top),
      spot(view, x + side * 90, edge + side * reach, board.top),
    ];
    const first = path[0];
    const last = path[3];
    if (!first || !last) continue;
    const fade = pen.createLinearGradient(first.x, first.y, last.x, last.y);
    fade.addColorStop(0, inks.lilac);
    fade.addColorStop(1, "transparent");
    const length = followLine(pen, path);
    pen.lineJoin = "round";
    pen.setLineDash([length * shown, length * 2]);
    pen.strokeStyle = fade;
    pen.globalAlpha = 0.65;
    pen.lineWidth = 1;
    pen.stroke();
    const since = time - LIGHTS_MS - chance(nth) * BUS_MS;
    const phase = (since % BUS_MS) / 1500;
    if (since > 0 && phase < 1) {
      pen.setLineDash([46, length * 3]);
      pen.lineDashOffset = 46 - (1 - phase) * (length + 46);
      pen.globalAlpha = shown;
      pen.lineWidth = 2;
      pen.stroke();
      pen.lineDashOffset = 0;
    }
    pen.setLineDash([]);
    dot(frame, first, 2.4, inks.lilac, 0.7 * shown);
  }
}

function drawSignal(frame: Frame): void {
  const { pen, blocks, time, calm, inks } = frame;
  const traces = findTraces(frame);
  const waiting = [...traces].sort((one, two) => one.z - two.z);
  const board = blocks[0];
  if (board) drawBus(frame, board);
  const plates = [...blocks].sort((one, two) => one.height - two.height || one.index - two.index);
  for (const block of plates) {
    while (waiting[0] && waiting[0].z < block.top - 0.5) {
      const trace = waiting.shift();
      if (trace) drawTrace(frame, trace);
    }
    const shown = easeSmooth(span(time, Math.min(620, block.index * 45), 520));
    if (shown <= 0) continue;
    frame.veil = block.shown;
    const arrivals = traces.filter((trace) => trace.target === block);
    const plain = block.sheet.name === "asked" ? inks.askedTop : inks.lilac;
    traceBox(frame, block.box, block.top, block.corners);
    wash(frame, inks.paper, shown * 0.86);
    wash(
      frame,
      block.sheet.name === "asked" ? inks.asked : inks.lilac,
      shown * (block.sheet.name === "asked" ? 0.4 : 0.05),
    );
    ink(frame, plain, shown * 0.55, 1.2);
    pen.stroke();
    for (const trace of arrivals) {
      const { arrived } = pulseOf(trace.nth, time);
      const glow = arrived * (1 - calm);
      if (glow <= 0) continue;
      wash(frame, trace.color, glow * 0.26);
      ink(frame, trace.color, glow * 0.2, 8);
      pen.stroke();
      ink(frame, trace.color, glow, 2);
      pen.stroke();
    }
    drawMarks(frame, block, inks.text, 0.42, span(time, 300 + block.index * 45, 520));
  }
  for (const trace of waiting) drawTrace(frame, trace);
}

export const SIGNAL: LookPlan = {
  draw: drawSignal,
  start: { tip: 0, turn: 0 },
  rest: { tip: 50, turn: -18 },
  sway: { tip: 46, turn: -8 },
  stretch: 0.8,
  slab: 0,
  composer: 1,
  share: { width: 0.7, height: 0.72 },
  fillsRoom: true,
  raised: (index, time) => easeOut(span(time, 420 + index * 18, 900)),
};
