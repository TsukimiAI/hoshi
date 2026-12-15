import { describe, expect, it } from "vitest";
import { applyWakeHint, stripWakeKeyword } from "./voice";

describe("stripWakeKeyword", () => {
  it("只剥开头的唤醒词并去掉后随标点", () => {
    expect(stripWakeKeyword("星奈，讲个笑话", "星奈")).toBe("讲个笑话");
    expect(stripWakeKeyword("星奈 讲个笑话", "星奈")).toBe("讲个笑话");
    expect(stripWakeKeyword("  星奈。今天天气怎么样", "星奈")).toBe("今天天气怎么样");
  });

  it("剥完只剩标点返回空串", () => {
    expect(stripWakeKeyword("星奈", "星奈")).toBe("");
    expect(stripWakeKeyword("星奈？！", "星奈")).toBe("");
  });

  it("唤醒词不在开头时不剥", () => {
    expect(stripWakeKeyword("我刚刚叫了星奈", "星奈")).toBe("我刚刚叫了星奈");
    expect(stripWakeKeyword("喂喂星奈", "星奈")).toBe("喂喂星奈");
  });

  it("只剥一次", () => {
    expect(stripWakeKeyword("星奈星奈", "星奈")).toBe("星奈");
  });
});

describe("applyWakeHint", () => {
  const hint = { keyword: "星奈", seen: 0 };

  it("开头对上且还有话就剥掉并清掉", () => {
    expect(applyWakeHint("星奈，讲个笑话", hint)).toEqual({
      text: "讲个笑话",
      keyword: "",
      seen: 0,
      drop: false
    });
  });

  it("只喊名字不开轮，下一句还能剥", () => {
    const first = applyWakeHint("星奈", hint);
    expect(first).toEqual({ text: "", keyword: "星奈", seen: 1, drop: true });
    expect(applyWakeHint("星奈今天天气怎么样", first)).toEqual({
      text: "今天天气怎么样",
      keyword: "",
      seen: 0,
      drop: false
    });
  });

  it("第一句不是开头就留着，第二句再决定", () => {
    const first = applyWakeHint("有什麼罷了", hint);
    expect(first.keyword).toBe("星奈");
    expect(first.text).toBe("有什麼罷了");
    expect(applyWakeHint("星奈，今天天气", first).text).toBe("今天天气");
    const second = applyWakeHint("今天天气怎么样", first);
    expect(second.keyword).toBe("");
    expect(second.text).toBe("今天天气怎么样");
  });

  it("句子中间的名字不删", () => {
    expect(applyWakeHint("我刚刚叫了星奈", hint).text).toBe("我刚刚叫了星奈");
  });
});
