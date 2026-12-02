import { describe, expect, it } from "vitest";
import { sanitizeTtsText, stripParenText } from "./ttsText";

describe("sanitizeTtsText", () => {
  it("数字区间和小数不被当成情绪标记", () => {
    expect(sanitizeTtsText("温度 36.5～37.2 度")).toBe("温度 36.5～37.2 度");
    expect(sanitizeTtsText("大概 3.5 秒")).toBe("大概 3.5 秒");
  });

  it("中文情绪标记照样剥掉", () => {
    expect(sanitizeTtsText("～害羞 今天好热")).toBe("今天好热");
    expect(sanitizeTtsText("⟦happy⟧ 今天好热")).toBe("今天好热");
  });
});

describe("stripParenText", () => {
  it("跨句被切断的括号不会漏进语音", () => {
    expect(stripParenText("（笑了笑。", "auto")).toBe("");
    expect(stripParenText("走近）说吧", "auto")).toBe("说吧");
  });

  it("成对括号按内容决定念不念", () => {
    expect(stripParenText("老师（意为：teacher）好", "auto")).toBe("老师意为：teacher好");
    expect(stripParenText("老师（笑了笑）好", "auto")).toBe("老师 好");
  });
});
