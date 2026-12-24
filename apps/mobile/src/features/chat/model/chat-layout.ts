export function chatContentIsVisible(
  contentHeight: number,
  viewportHeight: number,
  offset: number,
  obscuredHeight: number,
  tolerance = 8,
): boolean {
  "worklet";
  const bottomEdge = offset + viewportHeight - obscuredHeight;
  return bottomEdge + tolerance >= contentHeight;
}
