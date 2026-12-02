import { describe, expect, it } from "vitest";
import { EMOTIONS, type Emotion } from "@hoshi/shared";
import type { PersonaConfig } from "./persona";
import { emitText, packSentences, type ResolvedSentence, type SentenceRewriter } from "./runtimeSpeak";

function createPersona(): PersonaConfig {
  const sprites = Object.fromEntries(
    EMOTIONS.map((emotion) => [emotion, `/tmp/${emotion}.png`])
  ) as Record<Emotion, string>;
  return {
    id: "test",
    name: "星奈",
    systemPrompt: "性格：温和",
    defaultEmotion: "normal",
    thinkingEmotion: "normal",
    emotions: [...EMOTIONS],
    sprites,
    userTitle: "老师",
    charName: "星奈"
  };
}

function item(text: string, emotion: Emotion = "normal"): ResolvedSentence {
  return { text, emotion };
}

async function collect(
  text: string,
  rewriter?: SentenceRewriter
): Promise<Array<{ text: string; emotion: Emotion; index: number }>> {
  const out: Array<{ text: string; emotion: Emotion; index: number }> = [];
  for await (const event of emitText(createPersona(), text, undefined, rewriter)) {
    if (event.event === "sentence") {
      out.push(event.data);
    }
  }
  return out;
}

describe("packSentences", () => {
  it("按句数上限分段", () => {
    const groups = packSentences([item("一。"), item("二。"), item("三。")], 2, 100);
    expect(groups.map((group) => group.length)).toEqual([2, 1]);
  });

  it("情绪不同不合并", () => {
    const groups = packSentences([item("一。", "happy"), item("二。", "sad")], 2, 100);
    expect(groups).toHaveLength(2);
  });

  it("超过字数上限就断段", () => {
    const groups = packSentences([item("一二三四五。"), item("六七八九十。")], 2, 6);
    expect(groups.map((group) => group.length)).toEqual([1, 1]);
  });
});

describe("emitText 改写层", () => {
  it("没有改写层时逐句原样输出", async () => {
    const out = await collect("今天有点冷。记得带外套！");
    expect(out.map((entry) => entry.text)).toEqual(["今天有点冷。", "记得带外套！"]);
    expect(out.map((entry) => entry.index)).toEqual([0, 1]);
  });

  it("有改写层时用改写结果，情绪仍取原文", async () => {
    const rewriter: SentenceRewriter = {
      rewrite: async (text) => text.replace("有点", "有些")
    };
    const out = await collect("今天有点冷。", rewriter);
    expect(out.map((entry) => entry.text)).toEqual(["今天有些冷。"]);
    expect(out[0].emotion).toBe("normal");
  });

  it("改写失败时回落原文", async () => {
    const rewriter: SentenceRewriter = {
      rewrite: async () => null
    };
    const out = await collect("今天有点冷。记得带外套！", rewriter);
    expect(out.map((entry) => entry.text)).toEqual(["今天有点冷。", "记得带外套！"]);
    expect(out.map((entry) => entry.index)).toEqual([0, 1]);
  });

  it("改写抛错时整轮用原文", async () => {
    const rewriter: SentenceRewriter = {
      rewrite: async () => {
        throw new Error("boom");
      }
    };
    const out = await collect("今天有点冷。", rewriter);
    expect(out.map((entry) => entry.text)).toEqual(["今天有点冷。"]);
  });

  it("改写结果只剩动作描写时回落原文", async () => {
    const rewriter: SentenceRewriter = {
      rewrite: async () => "（歪头）"
    };
    const out = await collect("今天有点冷。", rewriter);
    expect(out.map((entry) => entry.text)).toEqual(["今天有点冷。"]);
  });
});
