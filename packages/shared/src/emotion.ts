export const EMOTIONS = [
  "normal",
  "happy",
  "very-happy",
  "like",
  "very-like",
  "sad",
  "angry",
  "shy",
  "shy-and-indignation",
  "shock",
  "doubt",
  "confused",
  "expect",
  "wry",
  "disdain",
  "resist",
  "resentment",
  "yandere"
] as const;

export type Emotion = (typeof EMOTIONS)[number];

export const EMOTION_SET = new Set<string>(EMOTIONS);

export function isEmotion(value: string): value is Emotion {
  return EMOTION_SET.has(value);
}

export type EmotionSubject = "user" | "companion";

export type EmotionProvenance = "user_explicit" | "text_recent_context" | "companion_inference";

export const EMOTION_LABELS = [
  "neutral",
  "happy",
  "sad",
  "angry",
  "fear",
  "disgust",
  "surprise",
  "unknown"
] as const;

export type EmotionLabel = (typeof EMOTION_LABELS)[number];

const EMOTION_LABEL_SET = new Set<string>(EMOTION_LABELS);

export function isEmotionLabel(value: unknown): value is EmotionLabel {
  return typeof value === "string" && EMOTION_LABEL_SET.has(value);
}

/** 情绪判断的粗标签换成本项目已有的表情枚举，供 TTS 与渲染共用。 */
export function emotionFromEmotionLabel(label: EmotionLabel | null | undefined): Emotion | null {
  switch (label) {
    case "neutral":
      return "normal";
    case "happy":
      return "happy";
    case "sad":
      return "sad";
    case "angry":
      return "angry";
    case "fear":
      return "confused";
    case "disgust":
      return "disdain";
    case "surprise":
      return "shock";
    default:
      return null;
  }
}

/** 角色形象实际没做这么多差分，给 UI 显示与就近回落。 */
export const EMOTION_TEXT: Record<Emotion, string> = {
  normal: "平静",
  happy: "开心",
  "very-happy": "超开心",
  like: "亲近",
  "very-like": "很喜欢",
  sad: "难过",
  angry: "生气",
  shy: "害羞",
  "shy-and-indignation": "傲娇",
  shock: "惊讶",
  doubt: "质疑",
  confused: "困惑",
  expect: "期待",
  wry: "无奈",
  disdain: "嫌弃",
  resist: "抗拒",
  resentment: "委屈",
  yandere: "吃醋"
};

const EMOTION_NEIGHBORS: Record<Emotion, readonly Emotion[]> = {
  normal: [],
  happy: ["normal"],
  "very-happy": ["happy", "like", "normal"],
  like: ["happy", "normal"],
  "very-like": ["like", "happy", "normal"],
  sad: ["normal"],
  angry: ["disdain", "resist", "normal"],
  shy: ["like", "happy", "normal"],
  "shy-and-indignation": ["angry", "shy", "normal"],
  shock: ["doubt", "confused", "normal"],
  doubt: ["confused", "expect", "normal"],
  confused: ["doubt", "expect", "normal"],
  expect: ["happy", "normal"],
  wry: ["disdain", "normal"],
  disdain: ["angry", "wry", "normal"],
  resist: ["angry", "disdain", "normal"],
  resentment: ["sad", "angry", "normal"],
  yandere: ["like", "angry", "normal"]
};

/** 情绪 → 该角色实际拥有的最近表情；都没有时回落到 fallback / normal / 第一个可用。 */
export function pickAvailableEmotion(
  emotion: Emotion,
  available: ReadonlySet<string>,
  fallback: Emotion = "normal"
): Emotion {
  if (available.has(emotion)) {
    return emotion;
  }
  for (const next of EMOTION_NEIGHBORS[emotion]) {
    if (available.has(next)) {
      return next;
    }
  }
  if (available.has(fallback)) {
    return fallback;
  }
  if (available.has("normal")) {
    return "normal";
  }
  return EMOTIONS.find((item) => available.has(item)) ?? "normal";
}

export interface EmotionObservation {
  subject: EmotionSubject;
  label: EmotionLabel;
  intensity: number | null;
  confidence: number | null;
  provenance: EmotionProvenance;
}

export interface EmotionAssessment {
  user: EmotionObservation | null;
  companion: EmotionObservation | null;
}
