import {
  IPC_ENDPOINTS,
  SELECTION_POPUP_BUTTON_SIZE,
  SELECTION_POPUP_GROWTH,
  SELECTION_POPUP_WIDTH,
  type SelectionPopupAction,
  type SelectionPopupState,
} from "@openbot/contracts/ipc";
import type { BrowserWindow, Point, Rectangle, Screen } from "electron";
import { setX11InputShape } from "./linux-x11-input-shape";
import { sendToRenderer } from "./renderer-ipc";
import type { SelectionAnchor } from "./selected-text";

const PLAYER_HEIGHT = SELECTION_POPUP_BUTTON_SIZE + SELECTION_POPUP_GROWTH.height;
const GAP = 8;
const CLOSE_TIMEOUT_MS = 600;

export interface SelectionPopupOptions {
  screen: Pick<Screen, "getCursorScreenPoint" | "getDisplayNearestPoint">;
  createWindow: (bounds: Rectangle) => BrowserWindow;
  loadWindow: (window: BrowserWindow) => Promise<void>;
  watch: (changed: (anchor: SelectionAnchor | null) => void) => () => void;
}

interface VisiblePopup {
  anchor: SelectionAnchor;
  pointer: Point;
  state: SelectionPopupState;
}

function popupPlacement(
  screen: SelectionPopupOptions["screen"],
  { anchor, pointer, state }: VisiblePopup,
  width: number,
) {
  const rect = anchor.bounds ?? { ...pointer, width: 0, height: 0 };
  const near =
    pointer.x >= rect.x - GAP &&
    pointer.x <= rect.x + rect.width + GAP &&
    pointer.y >= rect.y - GAP &&
    pointer.y <= rect.y + rect.height + GAP;
  const center = near ? pointer.x : rect.x + rect.width / 2;
  const area = screen.getDisplayNearestPoint({ x: Math.round(center), y: Math.round(rect.y) }).workArea;
  const bottom = rect.y + rect.height + GAP;
  const spaceAbove = rect.y - GAP - area.y;
  const below = spaceAbove < PLAYER_HEIGHT + GAP && area.y + area.height - bottom > spaceAbove;
  const fitToScreen = (width: number, height: number) => ({
    x: Math.round(Math.max(area.x + GAP, Math.min(center - width / 2, area.x + area.width - width - GAP))),
    y: Math.round(
      Math.max(area.y + GAP, Math.min(below ? bottom : rect.y - GAP - height, area.y + area.height - height - GAP)),
    ),
    width,
    height,
  });
  const compact = fitToScreen(width, SELECTION_POPUP_BUTTON_SIZE);
  const bounds = fitToScreen(width + SELECTION_POPUP_GROWTH.width, PLAYER_HEIGHT);
  const origin = { x: compact.x - bounds.x, y: compact.y - bounds.y };
  return { bounds, state: { ...state, origin }, compact: { ...compact, ...origin } };
}

function contains(rect: Rectangle, point: Point): boolean {
  return point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height;
}

function isFar(from: Rectangle, to: Rectangle): boolean {
  return Math.hypot(from.x - to.x, from.y - to.y) > SELECTION_POPUP_WIDTH;
}

export class SelectionSpeechPopup {
  readonly #options: SelectionPopupOptions;
  #window: BrowserWindow | null = null;
  #width = 0;
  #nextId = 0;
  #lastKey: string | null = null;
  #playback: "idle" | "waiting" | "active" = "idle";
  #visible: VisiblePopup | null = null;
  #closing: { id: number; timer: ReturnType<typeof setTimeout> } | null = null;
  #drawn: Pick<SelectionPopupState, "reading"> | null = null;
  #inputShapeTimer: ReturnType<typeof setTimeout> | undefined;
  #unwatch: (() => void) | null = null;

  constructor(options: SelectionPopupOptions) {
    this.#options = options;
  }

  get rendererId(): number | undefined {
    return this.#window?.webContents.id;
  }

  enable(): void {
    this.#unwatch ??= this.#options.watch((anchor) => this.#update(anchor));
  }

  disable(): void {
    this.#unwatch?.();
    this.#unwatch = null;
    this.#lastKey = null;
    this.#playback = "idle";
    this.#visible = null;
    this.#cancelClose();
    this.#drawn = null;
    this.#window?.destroy();
    this.#window = null;
    this.#width = 0;
  }

  ready(width: number): void {
    if (this.#width === width && this.#window?.isVisible()) return;
    this.#width = width;
    this.#present();
  }

  action({ id, action }: SelectionPopupAction): SelectionAnchor | null {
    if (action === "dismiss" && id === this.#closing?.id) {
      this.#finishClose();
      return null;
    }
    const current = this.#visible;
    if (!current || current.state.id !== id || !this.#window?.isVisible()) return null;
    if (action === "enter" || action === "leave") {
      if (!current.state.reading && !this.#closing) this.#letClicksThrough(this.#window, action === "leave");
      return null;
    }
    if (action === "settings" || action === "dismiss") {
      this.#hide();
      return action === "settings" ? current.anchor : null;
    }
    if (current.state.reading !== (action === "stop")) return null;
    return current.anchor;
  }

  reading(): void {
    this.#playback = this.#visible ? "active" : "waiting";
    if (!this.#visible) return;
    this.#visible.state = { ...this.#visible.state, id: ++this.#nextId, reading: true };
    this.#present();
  }

  publishLevel(level: number): boolean {
    if (!this.#visible?.state.reading) return this.#playback === "waiting";
    if (!this.#window?.isVisible()) return true;
    return sendToRenderer(this.#window, IPC_ENDPOINTS.selectionSpeech.popup, { ...this.#visible.state, level });
  }

  finished(): void {
    this.#playback = "idle";
    if (this.#visible?.state.reading) this.#hide();
  }

  #hide(): void {
    if (!this.#visible) return;
    this.#visible = null;
    if (this.#window?.isVisible()) this.#startClose(this.#window);
  }

  #startClose(window: BrowserWindow): void {
    if (this.#closing) return;
    const id = ++this.#nextId;
    const reading = this.#drawn?.reading === true;
    this.#closing = { id, timer: setTimeout(() => this.#finishClose(), CLOSE_TIMEOUT_MS) };
    window.setIgnoreMouseEvents(true);
    if (!sendToRenderer(window, IPC_ENDPOINTS.selectionSpeech.popup, { id, reading, closing: true }))
      this.#finishClose();
  }

  #cancelClose(): void {
    if (this.#closing) clearTimeout(this.#closing.timer);
    this.#closing = null;
  }

  #finishClose(): void {
    this.#cancelClose();
    this.#drawn = null;
    if (this.#visible) this.#present();
    else this.#window?.hide();
  }

  #letClicksThrough(window: BrowserWindow, through: boolean): void {
    if (process.platform === "darwin") window.setIgnoreMouseEvents(through, { forward: true });
  }

  #limitClicks(window: BrowserWindow, bounds: Rectangle, compact: Rectangle, reading: boolean): void {
    if (process.platform === "darwin") {
      const cursor = this.#options.screen.getCursorScreenPoint();
      const button = { ...compact, x: bounds.x + compact.x, y: bounds.y + compact.y };
      this.#letClicksThrough(window, !reading && !contains(button, cursor));
      return;
    }
    const shape = [reading ? { ...bounds, x: 0, y: 0 } : compact];
    window.setIgnoreMouseEvents(false);
    window.setShape(shape);
    if (process.platform !== "linux") return;
    const { scaleFactor } = this.#options.screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y });
    clearTimeout(this.#inputShapeTimer);
    this.#inputShapeTimer = setTimeout(() => {
      if (!window.isDestroyed() && window === this.#window) setX11InputShape(window, shape, scaleFactor);
    }, 0);
  }

  #update(anchor: SelectionAnchor | null): void {
    const sameSelection = anchor?.key === this.#lastKey;
    this.#lastKey = anchor?.key ?? null;
    if (this.#playback === "active") return;
    if (!anchor) {
      this.#hide();
      return;
    }
    if (sameSelection && this.#playback === "idle") {
      if (!this.#visible) return;
      const previous = this.#visible.anchor.bounds;
      const next = anchor.bounds;
      if (
        previous?.x === next?.x &&
        previous?.y === next?.y &&
        previous?.width === next?.width &&
        previous?.height === next?.height
      )
        return;
      this.#visible.anchor = anchor;
      this.#present();
      return;
    }
    const reading = this.#playback === "waiting";
    if (reading) this.#playback = "active";
    this.#visible = {
      anchor,
      pointer: this.#options.screen.getCursorScreenPoint(),
      state: { id: ++this.#nextId, reading },
    };
    if (this.#window) {
      this.#present();
      return;
    }
    const window = this.#options.createWindow(
      popupPlacement(this.#options.screen, this.#visible, SELECTION_POPUP_WIDTH).bounds,
    );
    this.#window = window;
    window.once("closed", () => {
      if (this.#window !== window) return;
      this.#window = null;
      this.#cancelClose();
      this.#drawn = null;
      this.#width = 0;
      this.#visible = null;
      this.#lastKey = null;
    });
    window.webContents.once("render-process-gone", () => window.destroy());
    void this.#options.loadWindow(window).then(
      () => {
        if (window === this.#window && !window.isVisible()) this.#present();
      },
      () => {
        if (!window.isDestroyed()) window.destroy();
      },
    );
  }

  #present(): void {
    const window = this.#window;
    if (!window || !this.#visible || !this.#width) return;
    const { bounds, state, compact } = popupPlacement(this.#options.screen, this.#visible, this.#width);
    if (this.#drawn && window.isVisible() && isFar(window.getBounds(), bounds)) {
      this.#startClose(window);
      return;
    }
    this.#cancelClose();
    window.setBounds(bounds, false);
    if (!sendToRenderer(window, IPC_ENDPOINTS.selectionSpeech.popup, state)) return;
    this.#drawn = state;
    this.#limitClicks(window, bounds, compact, state.reading);
    if (!window.isVisible()) window.showInactive();
  }
}
