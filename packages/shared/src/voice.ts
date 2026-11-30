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
  | { type: "error"; message: string; scope?: VoiceScope };

export type VoiceAsrKind = "fun-asr" | "whisper";

export function voiceSameScope(a: VoiceScope | null | undefined, b: VoiceScope | null | undefined): boolean {
  if (!a || !b) {
    return false;
  }
  return a.sessionId === b.sessionId && a.turnId === b.turnId && a.generation === b.generation;
}
