import { describe, expect, it } from "vitest";
import { mouthAt, mouthOpen, mouthWindows } from "./mouth";

describe("mouthOpen", () => {
  it("静音和门限为 0", () => {
    expect(mouthOpen(0)).toBe(0);
    expect(mouthOpen(0.012)).toBe(0);
    expect(mouthOpen(Number.NaN)).toBe(0);
  });

  it("线性张开并截断到 1", () => {
    expect(mouthOpen(0.052)).toBeCloseTo(0.5);
    expect(mouthOpen(0.092)).toBe(1);
    expect(mouthOpen(0.5)).toBe(1);
  });
});

describe("mouthWindows", () => {
  it("按 50ms 分窗并对齐起点", () => {
    const samples = new Float32Array(100);
    samples.fill(0.052, 0, 50);
    const windows = mouthWindows(samples, 1000, 1000);
    expect(windows).toHaveLength(2);
    expect(windows[0]).toMatchObject({ startMs: 1000, endMs: 1050 });
    expect(windows[0]?.open).toBeCloseTo(0.5);
    expect(windows[1]?.open).toBe(0);
    expect(windows[1]?.endMs).toBe(1100);
  });

  it("空样本或非法采样率没有窗", () => {
    expect(mouthWindows(new Float32Array(), 22050, 0)).toEqual([]);
    expect(mouthWindows(new Float32Array([0.2]), 0, 0)).toEqual([]);
  });

  it("当前窗给开合，已过去的窗为 0", () => {
    const windows = mouthWindows(new Float32Array(100).fill(0.052), 1000, 0);
    expect(mouthAt(windows, 10)).toBeCloseTo(0.5);
    expect(mouthAt(windows, -1)).toBe(0);
    expect(mouthAt(windows, 1000)).toBe(0);
  });
});
