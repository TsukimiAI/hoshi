import { describe, expect, it } from "vitest";
import { resolveHoshiSettings } from "@hoshi/shared";
import {
  gsvRefAudioForEmotion,
  gsvRefForEmotion,
  parseGsvEmotionRefLines,
  parseGsvEmotionRefs,
  pickTtsEmotion,
  ttsEmotionWord
} from "./ttsEmotion";

describe("ttsEmotion", () => {
  it("中性不给语气词", () => {
    expect(ttsEmotionWord("normal")).toBeNull();
    expect(ttsEmotionWord(null)).toBeNull();
    expect(ttsEmotionWord("sad")).toBe("难过");
  });

  it("同伴情绪优先于句子", () => {
    expect(pickTtsEmotion("sad", "happy")).toBe("sad");
    expect(pickTtsEmotion(null, "happy")).toBe("happy");
    expect(pickTtsEmotion("normal", "shy")).toBe("shy");
    expect(pickTtsEmotion("normal", "normal")).toBeNull();
    expect(pickTtsEmotion(null, null)).toBeNull();
  });

  it("解析 emotion=path 行", () => {
    const refs = parseGsvEmotionRefs("sad=/a.wav\n# 注释\nbad\nunknown=/b.wav\nhappy=  /c.wav  \nangry=");
    expect(refs).toEqual({ sad: "/a.wav", happy: "/c.wav" });
  });

  it("行尾的 | 接该参考音频的文本", () => {
    const lines = parseGsvEmotionRefLines("sad=/a.wav|好难过\nhappy=/b.wav\nangry=/c.wav|");
    expect(lines.sad).toEqual({ path: "/a.wav", prompt: "好难过" });
    expect(lines.happy).toEqual({ path: "/b.wav", prompt: "" });
    expect(lines.angry).toEqual({ path: "/c.wav", prompt: "" });
  });

  it("参考音频自带文本优先，否则回落全局", () => {
    const voice = {
      ...resolveHoshiSettings({}).voice,
      gsvRefAudioPath: "/base.wav",
      gsvPromptText: "全局",
      gsvEmotionRefEnabled: true,
      gsvEmotionRefAudio: "sad=/sad.wav|我是难过\nhappy=/happy.wav"
    };
    expect(gsvRefForEmotion(voice, "sad")).toEqual({ path: "/sad.wav", promptText: "我是难过" });
    expect(gsvRefForEmotion(voice, "happy")).toEqual({ path: "/happy.wav", promptText: "全局" });
    expect(gsvRefForEmotion(voice, null)).toEqual({ path: "/base.wav", promptText: "全局" });
  });

  it("命中情绪用专属参考音频，否则回落默认", () => {
    const voice = { ...resolveHoshiSettings({}).voice, gsvRefAudioPath: "/base.wav" };
    const withMap = { ...voice, gsvEmotionRefEnabled: true, gsvEmotionRefAudio: "sad=/sad.wav" };
    expect(gsvRefAudioForEmotion(withMap, "sad")).toBe("/sad.wav");
    expect(gsvRefAudioForEmotion(withMap, "happy")).toBe("/base.wav");
    expect(gsvRefAudioForEmotion(withMap, null)).toBe("/base.wav");
  });

  it("关闭情绪参考时一律用默认参考音频", () => {
    const voice = {
      ...resolveHoshiSettings({}).voice,
      gsvRefAudioPath: "/base.wav",
      gsvEmotionRefEnabled: false,
      gsvEmotionRefAudio: "sad=/sad.wav|我是难过"
    };
    expect(gsvRefForEmotion(voice, "sad")).toEqual({ path: "/base.wav", promptText: voice.gsvPromptText });
    expect(gsvRefAudioForEmotion(voice, "sad")).toBe("/base.wav");
  });
});
