import { pinyin } from "pinyin-pro";
import { WAKE_KEYWORD_PATTERN } from "@hoshi/shared";

const INITIAL = /^(zh|ch|sh|[bpmfdtnlgkhjqxrzcsyw])/;

export function parseTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const line of text.trim().split(/\r?\n/)) {
    const token = line.split(/\s+/)[0];
    if (token) {
      tokens.add(token);
    }
  }
  return tokens;
}

/**
 * 中文关键词要拆成「声母 + 带调韵母」才和 tokens.txt 对得上，
 * 例：「星奈」→ "x īng n ài @星奈"。缺任一 token 说明这个词念不出来。
 */
export function keywordTokens(keyword: string, tokensText: string): string {
  const word = keyword.trim();
  if (!WAKE_KEYWORD_PATTERN.test(word)) {
    throw new Error("唤醒词需为 2–12 个汉字");
  }
  const tokens = parseTokens(tokensText);
  const syllables = pinyin(word, { type: "array", toneType: "symbol" });
  const out: string[] = [];
  for (const syllable of syllables) {
    const initial = INITIAL.exec(syllable)?.[0] ?? "";
    for (const token of [initial, syllable.slice(initial.length)].filter(Boolean)) {
      if (!tokens.has(token)) {
        throw new Error(`唤醒词包含词表外的音节「${syllable}」`);
      }
      out.push(token);
    }
  }
  if (out.length === 0) {
    throw new Error("唤醒词无法拆分");
  }
  return `${out.join(" ")} @${word}`;
}
