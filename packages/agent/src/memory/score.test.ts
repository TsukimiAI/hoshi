import { describe, expect, it } from "vitest";
import {
  MEMORY_SCORE_ACTIVITY_WEIGHT,
  activityAt,
  activityHalfLifeDays,
  defaultImportance,
  emotionAt,
  memoryScore
} from "./score";

describe("defaultImportance", () => {
  it("档案类 1，偏好习惯 0.5，其他 0", () => {
    expect(defaultImportance("identity")).toBe(1);
    expect(defaultImportance("agreement")).toBe(1);
    expect(defaultImportance("preference")).toBe(0.5);
    expect(defaultImportance("habit")).toBe(0.5);
    expect(defaultImportance("other")).toBe(0);
  });
});

describe("activityAt", () => {
  it("半衰期随重要度拉长", () => {
    expect(activityHalfLifeDays(0)).toBe(30);
    expect(activityHalfLifeDays(0.5)).toBe(60);
    expect(activityHalfLifeDays(1)).toBe(90);
  });

  it("越旧越弱，重要度高的衰减慢", () => {
    const weak = activityAt({ kind: "other", importance: 0, ageDays: 30 });
    const strong = activityAt({ kind: "other", importance: 1, ageDays: 30 });
    expect(weak).toBeCloseTo(0.5, 6);
    expect(strong).toBeCloseTo(2 ** (-30 / 90), 6);
    expect(strong).toBeGreaterThan(weak);
  });

  it("当天为 1，档案类不衰减", () => {
    expect(activityAt({ kind: "other", importance: 0, ageDays: 0 })).toBe(1);
    expect(activityAt({ kind: "identity", importance: 1, ageDays: 900 })).toBe(1);
    expect(activityAt({ kind: "agreement", importance: 1, ageDays: 900 })).toBe(1);
  });

  it("负数与 NaN 按 0 天", () => {
    expect(activityAt({ kind: "other", importance: 0, ageDays: -5 })).toBe(1);
    expect(activityAt({ kind: "other", importance: 0, ageDays: Number.NaN })).toBe(1);
  });
});

describe("emotionAt", () => {
  it("7 天减半", () => {
    expect(emotionAt({ intensity: 1, ageDays: 7 })).toBeCloseTo(0.5, 6);
    expect(emotionAt({ intensity: 0.5, ageDays: 0 })).toBeCloseTo(0.5, 6);
  });

  it("无强度为 0", () => {
    expect(emotionAt({ intensity: null, ageDays: 0 })).toBe(0);
    expect(emotionAt({ intensity: 0, ageDays: 0 })).toBe(0);
  });
});

describe("memoryScore", () => {
  it("相似度相同，昨天压过三个月前", () => {
    const fresh = memoryScore({ similarity: 0.6, kind: "other", importance: 0, ageDays: 1 });
    const stale = memoryScore({ similarity: 0.6, kind: "other", importance: 0, ageDays: 120 });
    expect(fresh).toBeGreaterThan(stale);
  });

  it("活跃度权重是常数", () => {
    expect(
      memoryScore({ similarity: 0.5, kind: "other", importance: 0, ageDays: 0 })
    ).toBeCloseTo(0.5 + MEMORY_SCORE_ACTIVITY_WEIGHT, 6);
  });

  it("相似度差距大时旧记忆仍可能靠后", () => {
    const staleHigh = memoryScore({ similarity: 0.9, kind: "other", importance: 0, ageDays: 365 });
    const freshLow = memoryScore({ similarity: 0.7, kind: "other", importance: 0, ageDays: 0 });
    expect(staleHigh).toBeGreaterThan(freshLow);
  });
});
