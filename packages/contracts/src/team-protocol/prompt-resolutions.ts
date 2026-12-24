import { type DynamicRecord, isDynamicRecord, isString } from "../runtime-values";

const MAXIMUM_DEPTH = 12;

type ResolutionVisitor = (messageId: string, resolution: DynamicRecord) => void;

export function eachPromptResolution(
  value: unknown,
  status: "answered" | "cancelled",
  visit: ResolutionVisitor,
  depth = 0,
): void {
  if (depth > MAXIMUM_DEPTH) return;
  if (Array.isArray(value)) {
    for (const item of value) eachPromptResolution(item, status, visit, depth + 1);
    return;
  }
  if (!isDynamicRecord(value)) return;
  if (isString(value.id) && isDynamicRecord(value.questionPrompt)) {
    const resolution = value.questionPrompt.resolution;
    if (isDynamicRecord(resolution) && resolution.status === status) visit(value.id, resolution);
  }
  for (const child of Object.values(value)) eachPromptResolution(child, status, visit, depth + 1);
}
