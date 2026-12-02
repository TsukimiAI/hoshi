import type {
  EmotionAssessment,
  EmotionLabel,
  EmotionObservation,
  EmotionProvenance,
  EmotionSubject
} from "@hoshi/shared";
import { isEmotionLabel } from "@hoshi/shared";

export const EMOTION_STATE_MARKER = "#emotion_state#";

/** 模型会把 marker 意译成中文，容错这些写法，否则整段 JSON 会进正文并落库。 */
const MARKER_VARIANTS = ["#emotion_state#", "#emotion-state#", "#情绪状态#", "#情感状态#"];

export interface EmotionStateSnapshot {
  user: EmotionObservation | null;
  companion: EmotionObservation | null;
}

const LABEL_CN: Record<EmotionLabel, string> = {
  neutral: "平静",
  happy: "开心",
  sad: "难过",
  angry: "生气",
  fear: "害怕",
  disgust: "厌烦",
  surprise: "惊讶",
  unknown: "不确定"
};

const SUBJECT_CN: Record<EmotionSubject, string> = {
  user: "老师",
  companion: "星奈"
};

const DEFAULT_PROVENANCE: Record<EmotionSubject, EmotionProvenance> = {
  user: "text_recent_context",
  companion: "companion_inference"
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unitInterval(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return null;
  }
  return Math.max(0, Math.min(1, raw));
}

function parseProvenance(raw: unknown, subject: EmotionSubject): EmotionProvenance {
  if (subject === "companion") {
    return "companion_inference";
  }
  return raw === "user_explicit" || raw === "text_recent_context" ? raw : DEFAULT_PROVENANCE.user;
}

function parseObservation(raw: unknown, subject: EmotionSubject): EmotionObservation | null {
  if (!isRecord(raw) || !isEmotionLabel(raw.label)) {
    return null;
  }
  return {
    subject,
    label: raw.label,
    intensity: unitInterval(raw.intensity),
    confidence: unitInterval(raw.confidence),
    provenance: parseProvenance(raw.provenance, subject)
  };
}

/** 解析失败一律返回 null，调用方视为这一轮没有判断，不影响回复。 */
export function parseEmotionAssessment(raw: string): EmotionAssessment | null {
  const text = raw.trim();
  if (!text) {
    return null;
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1)) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed)) {
    return null;
  }
  const user = parseObservation(parsed.user, "user");
  const companion = parseObservation(parsed.companion, "companion");
  if (!user && !companion) {
    return null;
  }
  return { user, companion };
}

function findMarker(text: string): { index: number; length: number } | null {
  const lower = text.toLowerCase();
  let best: { index: number; length: number } | null = null;
  for (const variant of MARKER_VARIANTS) {
    const index = lower.indexOf(variant.toLowerCase());
    if (index < 0) {
      continue;
    }
    if (!best || index < best.index) {
      best = { index, length: variant.length };
    }
  }
  return best;
}

export function splitEmotionState(text: string): { speech: string; payload: string | null } {
  const hit = findMarker(text);
  if (!hit) {
    return { speech: text, payload: null };
  }
  return {
    speech: text.slice(0, hit.index),
    payload: text.slice(hit.index + hit.length)
  };
}

/** marker 可能被流式切在两句话之间，结尾的不完整前缀先扣住。 */
function trailingMarkerPrefixLength(text: string): number {
  for (const variant of MARKER_VARIANTS) {
    const max = Math.min(text.length, variant.length - 1);
    for (let n = max; n > 0; n -= 1) {
      if (text.endsWith(variant.slice(0, n))) {
        return n;
      }
    }
  }
  return 0;
}

export class EmotionStateCollector {
  private payload: string | null = null;
  private pending = "";

  /** 返回可以朗读的正文；命中 marker 之后的句子都只算 payload。 */
  feed(raw: string): string {
    if (this.payload !== null) {
      this.payload += raw;
      return "";
    }
    const combined = this.pending + raw;
    this.pending = "";
    const split = splitEmotionState(combined);
    if (split.payload !== null) {
      this.payload = split.payload;
      return split.speech;
    }
    const hold = trailingMarkerPrefixLength(split.speech);
    if (hold > 0) {
      this.pending = split.speech.slice(-hold);
      return split.speech.slice(0, -hold);
    }
    return split.speech;
  }

  finish(): { speech: string; assessment: EmotionAssessment | null } {
    const rest = this.pending;
    this.pending = "";
    if (this.payload === null) {
      return { speech: rest, assessment: null };
    }
    return { speech: rest, assessment: parseEmotionAssessment(this.payload) };
  }
}

function describeObservation(observation: EmotionObservation): string | null {
  if (observation.label === "unknown") {
    return null;
  }
  const who = SUBJECT_CN[observation.subject];
  const label = LABEL_CN[observation.label];
  const intensity =
    observation.intensity === null ? "" : `（强度 ${Math.round(observation.intensity * 100) / 100}）`;
  return `${who} ${label}${intensity}`;
}

export function buildEmotionStatePrompt(snapshot: EmotionStateSnapshot | null | undefined): string | null {
  if (!snapshot) {
    return null;
  }
  const parts = [snapshot.user, snapshot.companion]
    .filter((item): item is EmotionObservation => Boolean(item))
    .map(describeObservation)
    .filter((item): item is string => Boolean(item));
  if (parts.length === 0) {
    return null;
  }
  return `上一轮情绪背景（只作参考，不要复述，不要当成老师这轮说的话）：${parts.join("；")}。`;
}
