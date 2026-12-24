import { takeWorkSlot } from "../../scripts/work-slots";

export default async function setup(): Promise<() => void> {
  const slot = await takeWorkSlot("test");
  return () => slot.release();
}
