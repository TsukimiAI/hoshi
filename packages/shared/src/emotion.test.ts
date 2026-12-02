import { describe, expect, it } from "vitest";
import { EMOTIONS, isEmotion, pickAvailableEmotion } from "./emotion";

describe("emotion helpers", () => {
  it("包含 18 个预定义情绪", () => {
    expect(EMOTIONS.length).toBe(18);
  });

  it("识别合法情绪", () => {
    expect(isEmotion("normal")).toBe(true);
    expect(isEmotion("very-happy")).toBe(true);
  });

  it("拒绝非法情绪", () => {
    expect(isEmotion("foo")).toBe(false);
  });

  it("情绪就近回落", () => {
    const available = new Set(["normal", "happy"]);
    expect(pickAvailableEmotion("happy", available)).toBe("happy");
    expect(pickAvailableEmotion("very-happy", available)).toBe("happy");
    expect(pickAvailableEmotion("like", available)).toBe("happy");
    expect(pickAvailableEmotion("sad", available)).toBe("normal");
    expect(pickAvailableEmotion("yandere", available)).toBe("normal");
    expect(pickAvailableEmotion("shock", new Set(["sad"]), "sad")).toBe("sad");
    expect(pickAvailableEmotion("shock", new Set())).toBe("normal");
  });
});
