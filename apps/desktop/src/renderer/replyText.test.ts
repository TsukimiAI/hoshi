import { describe, expect, it } from "vitest";
import "./helpers";

const { stripVisibleEmotionMarks, splitParenSegments } = globalThis as unknown as {
  stripVisibleEmotionMarks: (text: string) => string;
  splitParenSegments: (text: string) => Array<{ text: string; paren: boolean }>;
};

describe("stripVisibleEmotionMarks", () => {
  it("去掉气泡里的情绪标记", () => {
    expect(
      stripVisibleEmotionMarks("告诉我嘛～ ⟦expect⟧ 还是有问题。")
    ).toBe("告诉我嘛～ 还是有问题。");
    expect(stripVisibleEmotionMarks("看 is.has（happy）")).toBe("看 is.has");
    expect(stripVisibleEmotionMarks("引用 `⟦expect⟧` 就好。")).toBe("引用 `⟦expect⟧` 就好。");
  });
});

describe("splitParenSegments", () => {
  it("没有括号时整段是台词", () => {
    expect(splitParenSegments("老师好。")).toEqual([{ text: "老师好。", paren: false }]);
  });

  it("句首括号单独成段", () => {
    expect(splitParenSegments("（点头）老师好。")).toEqual([
      { text: "（点头）", paren: true },
      { text: "老师好。", paren: false }
    ]);
  });

  it("句中与多段括号都切开", () => {
    expect(splitParenSegments("（把书合上）老师好。（笑）")).toEqual([
      { text: "（把书合上）", paren: true },
      { text: "老师好。", paren: false },
      { text: "（笑）", paren: true }
    ]);
  });

  it("半角括号同样识别", () => {
    expect(splitParenSegments("(nod) hi")).toEqual([
      { text: "(nod)", paren: true },
      { text: " hi", paren: false }
    ]);
  });

  it("未闭合括号留在台词段", () => {
    expect(splitParenSegments("老师好。（她把书合上")).toEqual([
      { text: "老师好。（她把书合上", paren: false }
    ]);
  });

  it("空串没有段", () => {
    expect(splitParenSegments("")).toEqual([]);
  });
});
