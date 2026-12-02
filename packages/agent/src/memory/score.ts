import type { MemoryImportance, MemoryKind } from "@hoshi/shared";

export const MEMORY_HALF_LIFE_BASE_DAYS = 30;
export const MEMORY_HALF_LIFE_IMPORTANCE = 2;
export const MEMORY_EMOTION_HALF_LIFE_DAYS = 7;
export const MEMORY_SCORE_ACTIVITY_WEIGHT = 0.15;
export const MEMORY_SCORE_EMOTION_WEIGHT = 0.1;

const ARCHIVE_ACTIVITY_KINDS = new Set<MemoryKind>(["identity", "agreement"]);

export function defaultImportance(kind: MemoryKind): MemoryImportance {
  if (kind === "identity" || kind === "agreement") {
    return 1;
  }
  if (kind === "preference" || kind === "habit") {
    return 0.5;
  }
  return 0;
}

export function activityHalfLifeDays(importance: MemoryImportance): number {
  return MEMORY_HALF_LIFE_BASE_DAYS * (1 + MEMORY_HALF_LIFE_IMPORTANCE * importance);
}

function normalizeAgeDays(ageDays: number): number {
  return Number.isFinite(ageDays) && ageDays > 0 ? ageDays : 0;
}

function decay(value: number, ageDays: number, halfLifeDays: number): number {
  if (!(halfLifeDays > 0)) {
    return 1;
  }
  return value * 2 ** (-normalizeAgeDays(ageDays) / halfLifeDays);
}

export function activityAt(input: {
  kind: MemoryKind;
  importance: MemoryImportance;
  ageDays: number;
}): number {
  if (ARCHIVE_ACTIVITY_KINDS.has(input.kind)) {
    return 1;
  }
  return decay(1, input.ageDays, activityHalfLifeDays(input.importance));
}

export function emotionAt(input: { intensity: number | null; ageDays: number }): number {
  const intensity = input.intensity;
  if (intensity === null || !Number.isFinite(intensity) || intensity <= 0) {
    return 0;
  }
  return decay(Math.min(1, intensity), input.ageDays, MEMORY_EMOTION_HALF_LIFE_DAYS);
}

export function memoryScore(input: {
  similarity: number;
  kind: MemoryKind;
  importance: MemoryImportance;
  ageDays: number;
  emotion?: number | null;
}): number {
  const activity = activityAt(input);
  const emotion = emotionAt({ intensity: input.emotion ?? null, ageDays: input.ageDays });
  return (
    input.similarity +
    MEMORY_SCORE_ACTIVITY_WEIGHT * activity +
    MEMORY_SCORE_EMOTION_WEIGHT * emotion
  );
}
