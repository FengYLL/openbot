import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

const effortsByHome = new Map<string, Map<string, string>>();

export function noteListedEffort(home: string, model: string, item: DynamicRecord): void {
  const efforts = effortsByHome.get(home) ?? new Map<string, string>();
  effortsByHome.set(home, efforts);
  const levels = item.supportedReasoningEfforts;
  if (Array.isArray(levels) && levels.length === 0 && isString(item.defaultReasoningEffort))
    efforts.set(model, item.defaultReasoningEffort);
  else efforts.delete(model);
}

export function listedFixedEffort(home: string, model: string): string | undefined {
  return effortsByHome.get(home)?.get(model);
}

export function sentEffort(params: DynamicRecord): string | null {
  if (isString(params.effort)) return params.effort;
  const effort = isDynamicRecord(params.config) ? params.config.model_reasoning_effort : null;
  return isString(effort) ? effort : null;
}

export function withoutEffort({ effort: _effort, ...params }: DynamicRecord): DynamicRecord {
  if (!isDynamicRecord(params.config)) return params;
  const { model_reasoning_effort: _configEffort, ...config } = params.config;
  return { ...params, config };
}
