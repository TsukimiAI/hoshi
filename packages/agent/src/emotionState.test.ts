import { describe, expect, it } from "vitest";
import {
  EMOTION_STATE_MARKER,
  EmotionStateCollector,
  buildEmotionStatePrompt,
  parseEmotionAssessment,
  splitEmotionState
} from "./emotionState";

describe("parseEmotionAssessment", () => {
  it("解析双主体并补 subject", () => {
    const parsed = parseEmotionAssessment(
      '{"user":{"label":"sad","intensity":0.7,"provenance":"user_explicit"},"companion":{"label":"neutral"}}'
    );
    expect(parsed?.user).toMatchObject({
      subject: "user",
      label: "sad",
      intensity: 0.7,
      provenance: "user_explicit"
    });
    expect(parsed?.companion).toMatchObject({ subject: "companion", provenance: "companion_inference" });
  });

  it("包在代码块里也能解析", () => {
    const parsed = parseEmotionAssessment(
      '```json\n{"user":{"label":"happy","intensity":"高"}}\n```'
    );
    expect(parsed?.user?.label).toBe("happy");
    expect(parsed?.user?.intensity).toBeNull();
  });

  it("残缺或越界返回空", () => {
    expect(parseEmotionAssessment("")).toBeNull();
    expect(parseEmotionAssessment("{")).toBeNull();
    expect(parseEmotionAssessment('{"user":{"label":"ecstatic"}}')).toBeNull();
    expect(parseEmotionAssessment('{"user":null,"companion":null}')).toBeNull();
  });

  it("强度限制在 0 到 1", () => {
    const parsed = parseEmotionAssessment('{"user":{"label":"angry","intensity":9,"confidence":-2}}');
    expect(parsed?.user?.intensity).toBe(1);
    expect(parsed?.user?.confidence).toBe(0);
  });
});

describe("splitEmotionState", () => {
  it("正文与 payload 分开", () => {
    const split = splitEmotionState(`好呀。\n${EMOTION_STATE_MARKER}{"user":{"label":"happy"}}`);
    expect(split.speech).toBe("好呀。\n");
    expect(split.payload).toBe('{"user":{"label":"happy"}}');
  });

  it("没有 marker 原样返回", () => {
    expect(splitEmotionState("好呀。")).toEqual({ speech: "好呀。", payload: null });
  });
});

describe("EmotionStateCollector", () => {
  it("marker 后的内容不进入正文", () => {
    const collector = new EmotionStateCollector();
    expect(collector.feed("好呀。")).toBe("好呀。");
    expect(collector.feed(`${EMOTION_STATE_MARKER}{"user":{"label":"happy"}}`)).toBe("");
    const tail = collector.finish();
    expect(tail.speech).toBe("");
    expect(tail.assessment?.user?.label).toBe("happy");
  });

  it("跨句被切开的 marker 也能拼回", () => {
    const collector = new EmotionStateCollector();
    expect(collector.feed("别难过。")).toBe("别难过。");
    expect(collector.feed("#emotion_")).toBe("");
    expect(collector.feed('state#{"user":{"label":"sad"}}')).toBe("");
    const tail = collector.finish();
    expect(tail.assessment?.user?.label).toBe("sad");
  });

  it("不是 marker 的井号结尾会补回来", () => {
    const collector = new EmotionStateCollector();
    expect(collector.feed("话题 #")).toBe("话题 ");
    const tail = collector.finish();
    expect(tail.speech).toBe("#");
    expect(tail.assessment).toBeNull();
  });
});

describe("buildEmotionStatePrompt", () => {
  it("正常拼接两条", () => {
    const prompt = buildEmotionStatePrompt({
      user: { subject: "user", label: "sad", intensity: 0.7, confidence: null, provenance: "user_explicit" },
      companion: {
        subject: "companion",
        label: "neutral",
        intensity: null,
        confidence: null,
        provenance: "companion_inference"
      }
    });
    expect(prompt).toContain("上一轮情绪背景");
    expect(prompt).toContain("老师 难过");
    expect(prompt).toContain("星奈 平静");
  });

  it("unknown 与空值不注入", () => {
    expect(buildEmotionStatePrompt(null)).toBeNull();
    expect(
      buildEmotionStatePrompt({
        user: { subject: "user", label: "unknown", intensity: null, confidence: null, provenance: "text_recent_context" },
        companion: null
      })
    ).toBeNull();
  });
});
