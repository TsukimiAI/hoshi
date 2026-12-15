import { describe, expect, it } from "vitest";
import { allowRendererReload } from "./rendererCrash";

describe("renderer reload", () => {
  it("正常关窗和退出中不刷新", () => {
    expect(allowRendererReload([], 0, "clean-exit", false, true)).toBe(false);
    expect(allowRendererReload([], 0, "killed", false, true)).toBe(false);
    expect(allowRendererReload([], 0, "crashed", true, true)).toBe(false);
    expect(allowRendererReload([], 0, "crashed", false, false)).toBe(false);
  });

  it("崩溃才刷新，短时间连续三次后停止", () => {
    const times: number[] = [];
    expect(allowRendererReload(times, 1_000, "crashed", false, true)).toBe(true);
    expect(allowRendererReload(times, 1_100, "oom", false, true)).toBe(true);
    expect(allowRendererReload(times, 1_200, "abnormal-exit", false, true)).toBe(true);
    expect(allowRendererReload(times, 1_300, "launch-failed", false, true)).toBe(false);
    expect(allowRendererReload(times, 40_000, "crashed", false, true)).toBe(true);
  });
});
