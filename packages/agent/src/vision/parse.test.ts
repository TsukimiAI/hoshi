import { describe, expect, it } from "vitest";
import { EMPTY_ATTRS, type VisionIdentifyResult } from "./types";
import {
  appearanceQuery,
  buildVisionNote,
  evidenceConfirms,
  noteResult,
  parseVisionResult,
  VISION_CONFIDENT
} from "./parse";

function visionJson(input: {
  name?: string;
  work?: string;
  kind?: "anime" | "other";
  confidence?: number;
  attrs?: Partial<typeof EMPTY_ATTRS>;
}): string {
  return JSON.stringify({
    desc: "金发紫瞳的少女，戴着白色宽檐帽",
    text: "",
    attrs: { ...EMPTY_ATTRS, ...input.attrs },
    kind: input.kind ?? "anime",
    candidates: [],
    name: input.name ?? "",
    work: input.work ?? "",
    confidence: input.confidence ?? 0.4
  });
}

const PHOEBE_ATTRS = {
  hairColor: "金色长发",
  eyeColor: "紫色",
  hairStyle: "披发",
  headwear: "白色宽檐帽",
  outfit: "深色高领",
  accessories: "胸前徽章"
};

function phoebe(overrides: Partial<VisionIdentifyResult> = {}): VisionIdentifyResult {
  return {
    desc: "金发紫瞳的少女",
    text: "",
    name: "菲比",
    work: "鸣潮",
    alt: "",
    confidence: 0.8,
    attrs: { ...EMPTY_ATTRS, ...PHOEBE_ATTRS },
    kind: "anime",
    ...overrides
  };
}

describe("parseVisionResult", () => {
  it("解析结构化外观与 kind", () => {
    const parsed = parseVisionResult(visionJson({ name: "菲比", attrs: PHOEBE_ATTRS, confidence: 0.8 }));
    expect(parsed?.name).toBe("菲比");
    expect(parsed?.kind).toBe("anime");
    expect(parsed?.attrs.eyeColor).toBe("紫色");
  });

  it("name 留空时用第一个候选兜底", () => {
    const raw = JSON.stringify({
      desc: "金发",
      text: "",
      attrs: PHOEBE_ATTRS,
      kind: "anime",
      candidates: [{ name: "菲比", work: "鸣潮" }],
      name: "",
      work: "",
      confidence: 0.3
    });
    expect(parseVisionResult(raw)?.name).toBe("菲比");
  });

  it("kind 为 other 时不报名字", () => {
    expect(parseVisionResult(visionJson({ name: "菲比", kind: "other" }))?.name).toBe("");
  });

  it("半截 JSON 也能补全", () => {
    const parsed = parseVisionResult('{"desc":"金发少女","text":"登录"');
    expect(parsed?.desc).toContain("金发");
    expect(parsed?.text).toBe("登录");
  });
});

describe("evidenceConfirms", () => {
  it("资料复述外貌时要求两项对得上", () => {
    const evidence = "菲比是《鸣潮》的角色，金色长发，紫色瞳孔，常戴白色宽檐帽。";
    expect(evidenceConfirms(phoebe(), evidence, "菲比")).toBe(true);
  });

  it("资料只给身份时按名字与作品采信", () => {
    const evidence =
      "## 关于「阿尔托莉雅·潘德拉贡」的角色信息 首次登场：《Fate/stay night》（2004年） 配音：川澄绫子";
    expect(
      evidenceConfirms(phoebe({ name: "阿尔托莉雅·潘德拉贡", work: "Fate系列" }), evidence, "阿尔托莉雅·潘德拉贡")
    ).toBe(true);
  });

  it("资料提到的外观对不上时不采信", () => {
    const evidence = "伊蕾娜是《魔女之旅》的主角：银灰长发、蓝紫色瞳孔、黑色魔女帽。";
    expect(evidenceConfirms(phoebe({ name: "伊蕾娜", work: "魔女之旅" }), evidence, "伊蕾娜")).toBe(false);
  });

  it("资料没提到这个名字不采信", () => {
    expect(evidenceConfirms(phoebe(), "鸣潮 2.0 版本更新公告。", "菲比")).toBe(false);
  });
});

describe("appearanceQuery", () => {
  it("用结构化外观拼词，带候选名与作品", () => {
    const query = appearanceQuery(phoebe());
    expect(query).toContain("菲比");
    expect(query).toContain("鸣潮");
    expect(query).toContain("紫色");
    expect(query).toContain("白色宽檐帽");
  });

  it("kind 为 other 时不反查", () => {
    expect(appearanceQuery(phoebe({ kind: "other" }))).toBe("");
  });
});

describe("buildVisionNote", () => {
  it("核实过时写明检索核对", () => {
    expect(buildVisionNote(phoebe(), true)).toContain("核对");
  });

  it("未核实时要标明可能认错", () => {
    expect(buildVisionNote(phoebe(), false)).toContain("可能认错");
  });
});

describe("noteResult", () => {
  it("未核实的身份结论会追加提示，并要求保留原图", () => {
    const result = noteResult(phoebe({ confidence: 0.8 }), false);
    expect(result.note).toContain("名字可能不准");
    expect(result.keepImage).toBe(true);
    expect(result.hasIdentity).toBe(true);
  });

  it("核实过的角色图不必再交给主模型", () => {
    const result = noteResult(phoebe(), true);
    expect(result.keepImage).toBe(false);
    expect(result.confidence).toBeLessThan(VISION_CONFIDENT);
  });
});
