import { describe, expect, it } from "vitest";
import { stripWakeKeyword } from "./voice";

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
