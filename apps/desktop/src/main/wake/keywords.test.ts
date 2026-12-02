import { describe, expect, it } from "vitest";
import { keywordTokens } from "./keywords";

const TOKENS = [
  "x",
  "īng",
  "n",
  "ài",
  "iǎo",
  "zh",
  "ōng",
  "ch",
  "ūn",
  "sh",
  "uǐ",
  "n",
  "ǐ",
  "h",
  "ǎo"
].join("\n");

describe("keywordTokens", () => {
  it("中文拆成声母 + 带调韵母", () => {
    expect(keywordTokens("星奈", TOKENS)).toBe("x īng n ài @星奈");
    expect(keywordTokens("你好星奈", TOKENS)).toBe("n ǐ h ǎo x īng n ài @你好星奈");
  });

  it("zh/ch/sh 按整体声母处理", () => {
    expect(keywordTokens("中春水", TOKENS)).toBe("zh ōng ch ūn sh uǐ @中春水");
  });

  it("词表缺 token 时报错", () => {
    expect(() => keywordTokens("星奈", "x\nn")).toThrow("īng");
  });

  it("非 2–12 汉字报错", () => {
    expect(() => keywordTokens("星", TOKENS)).toThrow();
    expect(() => keywordTokens("hello", TOKENS)).toThrow();
    expect(() => keywordTokens("一二三四五六七八九十一二三", TOKENS)).toThrow();
  });
});
