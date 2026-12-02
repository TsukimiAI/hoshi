import type { Emotion } from "./emotion";

/** 一轮语音对话的标识。generation 每开一轮自增，过期事件靠它丢弃。 */
export interface VoiceScope {
  sessionId: string;
  turnId: string;
  generation: number;
}

export type VoiceClientMessage =
  | { type: "hello"; sessionId: string }
  | { type: "live_start" }
  | { type: "live_stop" }
  | { type: "wake_hint"; keyword: string }
  | { type: "barge"; scope: VoiceScope }
  | { type: "playback_done"; scope: VoiceScope; reason: "drained" | "stopped" }
  | { type: "stop" };

export type VoiceServerMessage =
  | { type: "ready"; asr: "fun-asr" | "whisper" }
  | { type: "status"; phase: "listening" | "thinking" | "speaking" | "idle"; scope: VoiceScope | null }
  | { type: "partial"; text: string; scope: VoiceScope }
  | { type: "final"; text: string; scope: VoiceScope }
  | { type: "sentence"; text: string; emotion: Emotion; index: number; scope: VoiceScope }
  | { type: "emotion"; emotion: Emotion; scope: VoiceScope }
  | { type: "audio_begin"; scope: VoiceScope; index: number; sampleRate: number }
  | { type: "audio_end"; scope: VoiceScope; index: number }
  | { type: "audio_skip"; scope: VoiceScope; index: number }
  | { type: "turn_done"; scope: VoiceScope; reason: "done" | "barge" | "error" }
  /** fatal=live 表示实时语音没能起来（缺 Key / 建连失败），客户端应该退出实时模式。 */
  | { type: "error"; message: string; scope?: VoiceScope; fatal?: "live" };

export type VoiceAsrKind = "fun-asr" | "whisper";

export function voiceSameScope(a: VoiceScope | null | undefined, b: VoiceScope | null | undefined): boolean {
  if (!a || !b) {
    return false;
  }
  return a.sessionId === b.sessionId && a.turnId === b.turnId && a.generation === b.generation;
}

const LEADING_PUNCT =
  /^[\s，。！？、；：,.!?;:~～…—\-_'"“”‘’（）()【】\[\]《》<>]+/u;

/**
 * 唤醒进实时后的第一句会带着唤醒词，只剥开头一次；不做同音字模糊替换，
 * 免得把用户真的在说「星奈」的句子改坏。
 */
export function stripWakeKeyword(text: string, keyword: string): string {
  const body = text.trim();
  const word = keyword.trim();
  if (!word || !body.startsWith(word)) {
    return body;
  }
  const rest = body.slice(word.length).replace(LEADING_PUNCT, "").trim();
  if (!rest) {
    return "";
  }
  return rest.replace(LEADING_PUNCT, "").trim();
}
