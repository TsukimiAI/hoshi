import { describe, expect, it } from "vitest";
import { EMOTIONS, type Emotion } from "@hoshi/shared";
import type { PersonaConfig } from "./persona";
import { emitText } from "./runtimeSpeak";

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

async function collect(
  text: string,
  keepParenText = false
): Promise<Array<{ text: string; emotion: Emotion; index: number }>> {
  const out: Array<{ text: string; emotion: Emotion; index: number }> = [];
  for await (const event of emitText(createPersona(), text, undefined, keepParenText)) {
    if (event.event === "sentence") {
      out.push(event.data);
    }
  }
  return out;
}

describe("emitText 括号描写", () => {
  it("打开时气泡保留括号，且不跨括号切句", async () => {
    const out = await collect("（她把书合上。看向窗外。）老师好。", true);
    expect(out.map((entry) => entry.text)).toEqual(["（她把书合上。看向窗外。）老师好。"]);
  });

  it("关闭时括号动作被剥离", async () => {
    const out = await collect("（歪头）老师好。", false);
    expect(out.map((entry) => entry.text)).toEqual(["老师好。"]);
  });

  it("思考草稿不进气泡，只留最后一段台词", async () => {
    const out = await collect(
      "The user is saying 网上会叫少女妈妈. This is a playful tease. Something : （鼓起脸）那是网上的梗。我才不要当妈妈。Let me draft. （轻轻拍你一下）那是别人家的梗。我是妹妹。Hmm, that's cute. Format: after body, new line",
      true
    );
    expect(out.map((entry) => entry.text)).toEqual(["（轻轻拍你一下）那是别人家的梗。", "我是妹妹。"]);
  });

  it("打开时只有括号没有台词的句子不出气泡", async () => {
    const out = await collect("（她把书合上）老师好。（点头）", true);
    expect(out.map((entry) => entry.text)).toEqual(["（她把书合上）老师好。"]);
  });
});
