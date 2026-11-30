import { describe, expect, it } from "vitest";
import { classifyExpressions } from "./layers";

const noBindings = { emotions: {}, motions: {}, idleGroup: "", tapGroup: "" };

describe("live2d expression layers", () => {
  it("按名字分成表情、姿势、外观三层", () => {
    expect(
      classifyExpressions(["Smile", "星星眼", "眼镜", "拿刀", "脸红", "吐舌"], null, noBindings)
    ).toEqual({
      face: ["Smile"],
      pose: ["星星眼", "脸红", "吐舌"],
      appearance: ["眼镜", "拿刀"]
    });
  });

  it("黑眼按道具处理，不会当成姿势", () => {
    const layers = classifyExpressions(["黑眼", "白眼"], null, noBindings);
    expect(layers.appearance).toEqual(["黑眼"]);
    expect(layers.pose).toEqual(["白眼"]);
  });

  it("显式配置优先，情绪绑定强制留脸层", () => {
    const layers = classifyExpressions(
      ["Star", "Glass", "Normal", "Unknown"],
      { layers: { appearance: ["Glass"], pose: ["Star"], face: ["Normal"], idleGroup: ["Unknown"] } },
      { ...noBindings, emotions: { happy: "Star" } }
    );
    expect(layers).toEqual({
      face: ["Star", "Normal", "Unknown"],
      pose: [],
      appearance: ["Glass"]
    });
  });

  it("表达式中不存在的名字被忽略", () => {
    expect(
      classifyExpressions(["Smile"], { layers: { pose: ["不存在"] } }, noBindings)
    ).toEqual({ face: ["Smile"], pose: [], appearance: [] });
  });
});
