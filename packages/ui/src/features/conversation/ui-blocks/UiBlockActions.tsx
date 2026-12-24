import type { JSX } from "@solidjs/web";
import { children, createEffect, createSignal, onSettled } from "solid-js";

function innerWidth(element: HTMLElement): number {
  const style = getComputedStyle(element);
  return element.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
}

function rowOverflows(row: HTMLElement): boolean {
  const container = row.parentElement;
  if (!container?.clientWidth) return false;
  const stacked = row.hasAttribute("data-stacked");
  row.removeAttribute("data-stacked");
  const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
  const widths = Array.from(row.children, (child) => child.getBoundingClientRect().width);
  const needed = widths.reduce((total, width) => total + width, gap * (widths.length - 1));
  const available = innerWidth(container);
  row.toggleAttribute("data-stacked", stacked);
  return needed + 1 > available;
}

export function UiBlockActions(props: { skip?: JSX.Element; children?: JSX.Element }) {
  const skip = children(() => props.skip);
  const actions = children(() => props.children);
  const [stacked, setStacked] = createSignal(false);
  let row: HTMLSpanElement | undefined;

  function measure(): void {
    if (row) setStacked(rowOverflows(row));
  }

  createEffect(() => [...skip.toArray(), ...actions.toArray()], measure);

  onSettled(() => {
    const container = row?.parentElement;
    if (!container || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  });

  return (
    <span ref={(element) => (row = element)} class="ui-block-actions" data-stacked={stacked() ? "" : undefined}>
      {stacked() ? [...actions.toArray().toReversed(), ...skip.toArray()] : [...skip.toArray(), ...actions.toArray()]}
    </span>
  );
}
