import { describe, expect, it } from "vitest";
import "./live2dLayer";

type LayerBlend = "add" | "multiply" | "overwrite";
type Parsed = {
  parameters: Array<{ id: string; value: number; blend: LayerBlend }>;
  fadeIn: number;
  fadeOut: number;
};
type Layer = {
  play(name: string, parsed: Parsed): void;
  release(): void;
  setConstant(items: Array<{ name: string; parsed: Parsed }>): void;
  playing(): string[];
  beforeUpdate(core: unknown, delta: number): void;
};

const lib = (
  globalThis as unknown as {
    hoshiLive2dLayer: {
      parseExpressionJson: (value: unknown) => Parsed | null;
      createExpressionLayer: () => Layer;
    };
  }
).hoshiLive2dLayer;

function mockCore(ids: string[], initial: Record<string, number> = {}) {
  const base = Object.entries(initial);
  const values = new Map<string, number>(base);
  const core = {
    getParameterIndex: (id: string) => ids.indexOf(id),
    getParameterMinimumValue: () => -100,
    getParameterMaximumValue: () => 100,
    getParameterDefaultValue: () => 0,
    getParameterValueById: (id: string) => values.get(id) ?? 0,
    setParameterValueById: (id: string, value: number) => {
      values.set(id, value);
    },
    addParameterValueById: (id: string, value: number) => {
      values.set(id, (values.get(id) ?? 0) + value);
    },
    multiplyParameterValueById: (id: string, value: number) => {
      values.set(id, (values.get(id) ?? 0) * value);
    },
    getDrawableMaskCounts: () => [],
    getDrawableMasks: () => [],
    _parameterIds: ids
  };
  // 真实 Cubism 每帧从 loadParameters 恢复默认值，测试也每帧复位。
  const reset = (): void => {
    values.clear();
    for (const [key, value] of base) {
      values.set(key, value);
    }
  };
  return { core, values, reset };
}

function parsed(id: string, value: number, blend: LayerBlend = "add", fadeIn = 1): Parsed {
  return { parameters: [{ id, value, blend }], fadeIn, fadeOut: 1 };
}

describe("live2d expression layer", () => {
  it("解析 blend 与淡入淡出时间", () => {
    expect(
      lib.parseExpressionJson({
        Parameters: [
          { Id: "A", Value: 1, Blend: "Multiply" },
          { Id: "B", Value: 0.5 }
        ],
        FadeInTime: 2
      })
    ).toEqual({
      parameters: [
        { id: "A", value: 1, blend: "multiply" },
        { id: "B", value: 0.5, blend: "add" }
      ],
      fadeIn: 2,
      fadeOut: 1
    });
    expect(lib.parseExpressionJson({ Parameters: [] })).toBeNull();
    expect(lib.parseExpressionJson(null)).toBeNull();
  });

  it("add 型参数按淡入权重叠加", () => {
    const { core, values, reset } = mockCore(["A"]);
    const layer = lib.createExpressionLayer();
    layer.play("s", parsed("A", 10));
    layer.beforeUpdate(core, 0.5);
    expect(values.get("A")).toBeCloseTo(5, 4);
    reset();
    layer.beforeUpdate(core, 0.5);
    expect(values.get("A")).toBeCloseTo(10, 4);
  });

  it("切换表情首帧旧表情保留，之后交叉淡出", () => {
    const { core, values, reset } = mockCore(["A", "B"]);
    const layer = lib.createExpressionLayer();
    layer.play("a", parsed("A", 10));
    layer.beforeUpdate(core, 1);
    reset();
    layer.play("b", parsed("B", 6));
    layer.beforeUpdate(core, 0.5);
    expect(values.get("A")).toBeCloseTo(10, 4);
    expect(values.get("B") ?? 0).toBe(0);
    reset();
    layer.beforeUpdate(core, 0.5);
    expect(values.get("A")).toBeCloseTo(5, 4);
    expect(values.get("B")).toBeCloseTo(3, 4);
    reset();
    layer.beforeUpdate(core, 1);
    expect(layer.playing()).toEqual(["b"]);
    expect(values.get("B")).toBeCloseTo(6, 4);
  });

  it("同参数连续切换时按权重归一化混合不叠加超调", () => {
    const { core, values, reset } = mockCore(["A"]);
    const layer = lib.createExpressionLayer();
    layer.play("a", parsed("A", 10));
    layer.beforeUpdate(core, 1);
    reset();
    layer.play("b", parsed("A", 4));
    layer.beforeUpdate(core, 0.25);
    const first = values.get("A") ?? 0;
    expect(first).toBeCloseTo(10, 4);
    reset();
    layer.beforeUpdate(core, 0.25);
    const second = values.get("A") ?? 0;
    expect(second).toBeGreaterThan(4);
    expect(second).toBeLessThan(first);
    reset();
    layer.beforeUpdate(core, 0.25);
    const third = values.get("A") ?? 0;
    expect(third).toBeLessThan(second);
    expect(third).toBeGreaterThan(4);
    reset();
    layer.beforeUpdate(core, 0.5);
    expect(layer.playing()).toEqual(["b"]);
    expect(values.get("A")).toBeCloseTo(4, 4);
  });

  it("同参数覆盖类 blend 平滑交接且不超调", () => {
    const { core, values, reset } = mockCore(["O"]);
    const layer = lib.createExpressionLayer();
    layer.play("a", parsed("O", 10, "overwrite"));
    layer.beforeUpdate(core, 1);
    reset();
    layer.play("b", parsed("O", 2, "overwrite"));
    layer.beforeUpdate(core, 0.25);
    expect(values.get("O")).toBeCloseTo(10, 4);
    reset();
    layer.beforeUpdate(core, 0.5);
    const mid = values.get("O") ?? 0;
    expect(mid).toBeLessThan(10);
    expect(mid).toBeGreaterThan(2);
    reset();
    layer.beforeUpdate(core, 1);
    expect(values.get("O")).toBeCloseTo(2, 4);
  });

  it("旧表情结束后才从 playing 移除", () => {
    const { core } = mockCore(["A", "B"]);
    const layer = lib.createExpressionLayer();
    layer.play("a", parsed("A", 10));
    layer.beforeUpdate(core, 1);
    layer.play("b", parsed("B", 6));
    layer.beforeUpdate(core, 0.25);
    expect(layer.playing()).toContain("a");
    expect(layer.playing()).toContain("b");
    layer.beforeUpdate(core, 0.25);
    expect(layer.playing()).toContain("a");
    layer.beforeUpdate(core, 1);
    expect(layer.playing()).toEqual(["b"]);
  });

  it("脸层与姿势层独立并行互不覆盖", () => {
    const { core, values, reset } = mockCore(["F", "P"]);
    const face = lib.createExpressionLayer();
    const pose = lib.createExpressionLayer();
    face.play("happy", { parameters: [{ id: "F", value: 10, blend: "add" }], fadeIn: 0, fadeOut: 1 });
    pose.play("heart", { parameters: [{ id: "P", value: 6, blend: "add" }], fadeIn: 0, fadeOut: 1 });
    face.beforeUpdate(core, 1);
    pose.beforeUpdate(core, 1);
    expect(values.get("F")).toBe(10);
    expect(values.get("P")).toBe(6);
    reset();
    face.play("sad", { parameters: [{ id: "F", value: 2, blend: "add" }], fadeIn: 0, fadeOut: 1 });
    face.beforeUpdate(core, 1);
    pose.beforeUpdate(core, 1);
    expect(values.get("F")).toBe(2);
    expect(values.get("P")).toBe(6);
  });

  it("multiply 与 overwrite 按权重插值", () => {
    const { core, values, reset } = mockCore(["M", "O"], { M: 2, O: 0 });
    const layer = lib.createExpressionLayer();
    layer.play("mul", parsed("M", 4, "multiply", 0));
    layer.beforeUpdate(core, 1);
    expect(values.get("M")).toBe(8);

    reset();
    layer.play("over", parsed("O", 10, "overwrite", 0));
    layer.beforeUpdate(core, 1);
    expect(values.get("O")).toBe(10);
  });

  it("模型没有的参数跳过写入", () => {
    const { core } = mockCore([]);
    const layer = lib.createExpressionLayer();
    layer.play("s", parsed("Missing", 1));
    expect(() => layer.beforeUpdate(core, 1)).not.toThrow();
  });

  it("常驻外观不被再次切换表情清掉", () => {
    const { core, values, reset } = mockCore(["A", "B", "G"], { G: 0 });
    const layer = lib.createExpressionLayer();
    layer.setConstant([{ name: "glass", parsed: parsed("G", 1, "add", 0) }]);
    layer.play("a", parsed("A", 3, "add", 0));
    layer.beforeUpdate(core, 1);
    expect(values.get("G")).toBe(1);
    reset();
    layer.play("b", parsed("B", 5, "add", 0));
    layer.beforeUpdate(core, 1);
    expect(values.get("G")).toBe(1);
    layer.setConstant([]);
    layer.beforeUpdate(core, 1);
    expect(layer.playing()).not.toContain("glass");
  });
});
