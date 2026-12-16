import type { Emotion } from "./emotion";
import type { Live2dGesture } from "./live2d";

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
  | { type: "sentence"; text: string; emotion: Emotion; index: number; gesture?: Live2dGesture; scope: VoiceScope }
  | { type: "emotion"; emotion: Emotion; scope: VoiceScope }
  | { type: "audio_begin"; scope: VoiceScope; index: number; sampleRate: number }
  | { type: "audio_end"; scope: VoiceScope; index: number }
  | { type: "audio_skip"; scope: VoiceScope; index: number }
  | { type: "turn_done"; scope: VoiceScope; reason: "done" | "barge" | "error" }
  /** fatal=live 表示实时语音没能起来（缺 Key / 建连失败），客户端应该退出实时模式。source=asr 只是识别失败，不要停合成。 */
  | { type: "error"; message: string; scope?: VoiceScope; fatal?: "live"; source?: "asr" };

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

export interface WakeHintState {
  keyword: string;
  seen: number;
}

/**
 * 唤醒提示只覆盖接下来两句终稿。只喊了名字不开轮，提示留着；
 * 开头对上并且还有别的话就剥掉并清掉。两句都不是开头，第二句之后清掉。
 */
export function applyWakeHint(
  text: string,
  state: WakeHintState
): { text: string; keyword: string; seen: number; drop: boolean } {
  const body = text.trim();
  const keyword = state.keyword.trim();
  if (!keyword) {
    return { text: body, keyword: "", seen: 0, drop: false };
  }
  const matched = body.startsWith(keyword);
  const next = matched ? stripWakeKeyword(body, keyword) : body;
  const seen = state.seen + 1;
  if (matched && !next) {
    const keep = seen < 2;
    return { text: "", keyword: keep ? keyword : "", seen: keep ? seen : 0, drop: true };
  }
  if (matched || seen >= 2) {
    return { text: next, keyword: "", seen: 0, drop: false };
  }
  return { text: body, keyword, seen, drop: false };
}
