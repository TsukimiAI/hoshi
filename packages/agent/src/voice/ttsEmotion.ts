import { EMOTIONS, type Emotion, type VoiceSettings } from "@hoshi/shared";

/** 中性不带语气，返回 null 让调用方省掉 instructions。 */
const EMOTION_WORDS: Partial<Record<Emotion, string>> = {
  happy: "愉快",
  "very-happy": "兴奋",
  like: "亲近",
  "very-like": "温柔依恋",
  sad: "难过",
  angry: "生气",
  shy: "害羞",
  "shy-and-indignation": "嘴硬傲娇",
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

export function ttsEmotionWord(emotion: Emotion | null | undefined): string | null {
  if (!emotion || emotion === "normal") {
    return null;
  }
  return EMOTION_WORDS[emotion] ?? null;
}

/** 同伴自身的情绪优先；它没判断出来时才用句子标签。 */
export function pickTtsEmotion(
  companion: Emotion | null,
  sentence: Emotion | null
): Emotion | null {
  const picked = companion && companion !== "normal" ? companion : sentence;
  return picked && picked !== "normal" ? picked : null;
}

export interface GsvEmotionRef {
  path: string;
  /** 空串表示沿用全局 gsvPromptText。 */
  prompt: string;
}

/** 行格式 `emotion=path` 或 `emotion=path|参考音频里说的字`。 */
export function parseGsvEmotionRefLines(raw: string): Partial<Record<Emotion, GsvEmotionRef>> {
  const out: Partial<Record<Emotion, GsvEmotionRef>> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eq = trimmed.indexOf("=");
    if (eq <= 0) {
      continue;
    }
    const name = trimmed.slice(0, eq).trim() as Emotion;
    if (!(EMOTIONS as readonly string[]).includes(name)) {
      continue;
    }
    const value = trimmed.slice(eq + 1);
    const bar = value.indexOf("|");
    const path = (bar < 0 ? value : value.slice(0, bar)).trim();
    const prompt = bar < 0 ? "" : value.slice(bar + 1).trim();
    if (path) {
      out[name] = { path, prompt };
    }
  }
  return out;
}

export function parseGsvEmotionRefs(raw: string): Partial<Record<Emotion, string>> {
  const out: Partial<Record<Emotion, string>> = {};
  for (const [name, ref] of Object.entries(parseGsvEmotionRefLines(raw))) {
    out[name as Emotion] = ref.path;
  }
  return out;
}

export interface GsvRef {
  path: string;
  promptText: string;
}

/** 情绪专属参考音频自带的 prompt 文本优先，否则用全局的。 */
export function gsvRefForEmotion(voice: VoiceSettings, emotion: Emotion | null): GsvRef {
  const defaultPrompt = voice.gsvPromptText ?? "";
  if (emotion && voice.gsvEmotionRefEnabled !== false) {
    const mapped = parseGsvEmotionRefLines(voice.gsvEmotionRefAudio ?? "")[emotion];
    if (mapped) {
      return { path: mapped.path, promptText: mapped.prompt || defaultPrompt };
    }
  }
  return { path: voice.gsvRefAudioPath ?? "", promptText: defaultPrompt };
}

export function gsvRefAudioForEmotion(voice: VoiceSettings, emotion: Emotion | null): string {
  return gsvRefForEmotion(voice, emotion).path;
}
