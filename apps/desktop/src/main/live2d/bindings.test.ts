import { describe, expect, it } from "vitest";
import { DEFAULT_FOCUS, guessEmotions, guessMotions, pickIdle, pickTap, readDefaults, readFocus, resolveBindings } from "./bindings";

describe("live2d bindings", () => {
  it("白名单命中即停，不补齐、不轮询", () => {
    const map = guessEmotions(["Smile", "Smile2", "Blushing", "f01"]);
    expect(map.happy).toBe("Smile");
    expect(map["very-happy"]).toBe("Smile");
    expect(map.shy).toBe("Blushing");
    expect(map.sad).toBeUndefined();
    expect(map.normal).toBeUndefined();
  });

  it("不把非情绪名当动作", () => {
    expect(guessMotions(["Idle", "Tap", "Flick"], ["Idle", "Tap"])).toEqual({});
    expect(guessMotions(["Idle", "Tap", "Happy"], ["Idle", "Tap"]).happy).toBe("Happy");
  });

  it("idle/tap 的选择顺序", () => {
    expect(pickIdle(["Idle", "Wave"], null)).toBe("Idle");
    expect(pickIdle(["Wave", "idle_2"], null)).toBe("idle_2");
    expect(pickTap(["Idle", "Tap", "Wave"], "Idle", null)).toBe("Tap");
    expect(pickTap(["Idle", "TapBody"], "Idle", null)).toBe("TapBody");
    expect(pickTap(["Idle", "Wave"], "Idle", null)).toBe("");
    expect(pickTap(["Idle", "Wave"], "Idle", { tapGroup: "Wave" })).toBe("Wave");
    expect(pickIdle(["Idle"], { idleGroup: "Nope" })).toBe("Idle");
  });

  it("显式绑定优先，且不覆盖成 idle", () => {
    const resolved = resolveBindings(
      ["Smile", "Sad"],
      ["Idle", "Wave", "Tap"],
      { emotions: { sad: "Smile", happy: "Missing" }, motions: { sad: "Idle", happy: "Wave" } }
    );
    expect(resolved.bindings.emotions).toEqual({ sad: "Smile" });
    expect(resolved.bindings.motions).toEqual({ happy: "Wave" });
    expect(resolved.bindings.idleGroup).toBe("Idle");
    expect(resolved.bindings.tapGroup).toBe("Tap");
    expect(resolved.suggested.emotions.happy).toBe("Smile");
  });

  it("无显式配置时用推测结果", () => {
    const resolved = resolveBindings(["Surprised"], ["Idle"], null);
    expect(resolved.bindings).toEqual(resolved.suggested);
    expect(resolved.bindings.emotions.shock).toBe("Surprised");
    expect(resolved.bindings.motions).toEqual({});
  });

  it("focus 与 defaults 只认合法值", () => {
    expect(readFocus({ angleX: "AngleX", eyeX: 3, bodyX: "  " })).toEqual({
      ...DEFAULT_FOCUS,
      angleX: "AngleX"
    });
    expect(readDefaults({ Clothes1: 0, key1: "1", key2: Number.NaN })).toEqual({ Clothes1: 0 });
  });
});
