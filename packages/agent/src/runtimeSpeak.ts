import type {
  AgentEvent,
  Emotion,
  EmotionAssessment,
  Live2dGesture,
  LlmUsage,
  SentenceEvent
} from "@hoshi/shared";
import { isAbortTimeout, mergeTimeoutSignal, type LlmMessage, type StreamChatPart } from "./llm/openai";
import { extractSentenceGesture, resolveSentenceEmotion } from "./emotion";
import { EmotionStateCollector } from "./emotionState";
import type { PersonaConfig } from "./persona";
import { DESK_CRITIC_PROMPT, DESK_FORM_PROMPT, parseDeskCanvasChoice, parseDeskCritic, type DeskCanvasChoice } from "./retrieval/plan";
import { hasSpeechContent, SentenceSplitter } from "./sentence";
import type { LlmClient } from "./runtime";
import { looksLikeInternalCanvasTalk, withTimeout } from "./runtimeFormat";
import { stripParenText } from "./voice/ttsText";

export async function chooseDeskForm(
  llm: LlmClient,
  context: string,
  question: string,
  summary: string,
  sessionId?: string
): Promise<{ choice: DeskCanvasChoice; usage?: LlmUsage }> {
  const fallback: DeskCanvasChoice = { canvas: true, images: false, form: "note" };
  try {
    const result = await withTimeout(
      llm.completeChat(
        [
          { role: "system", content: DESK_FORM_PROMPT },
          { role: "user", content: `上下文：\n${context}\n要查的问题：${question}\n总结：${summary || "无"}` }
        ],
        [],
        { timeoutMs: 30000, enableSearch: false, purpose: "chat", sessionId }
      ),
      35000,
      "版式超时"
    );
    if (result.usage) {
      llm.noteUsage?.("chat", result.usage, sessionId);
    }
    const parsed = parseDeskCanvasChoice(result.content ?? "");
    if (!parsed) {
      return { choice: fallback, usage: result.usage };
    }
    if (parsed.form === "chart" && !/\d/.test(summary)) {
      return { choice: { ...parsed, form: "note" }, usage: result.usage };
    }
    return { choice: parsed, usage: result.usage };
  } catch {
    return { choice: fallback };
  }
}

export async function reviewCanvas(
  llm: LlmClient,
  input: {
    message: string;
    excerpt: string;
    cards: string;
    sessionId?: string;
  }
): Promise<{ fix: string | null; usage?: LlmUsage }> {
  try {
    const result = await withTimeout(
      llm.completeChat(
        [
          { role: "system", content: DESK_CRITIC_PROMPT },
          {
            role: "user",
            content: `问句：${input.message}\n摘录：${input.excerpt || "无"}\n卡片：${input.cards || "无"}`
          }
        ],
        [],
        { timeoutMs: 30000, enableSearch: false, purpose: "chat", sessionId: input.sessionId }
      ),
      35000,
      "评判超时"
    );
    if (result.usage) {
      llm.noteUsage?.("chat", result.usage, input.sessionId);
    }
    const verdict = parseDeskCritic(result.content ?? "");
    if (!verdict || verdict.pass) {
      return { fix: null, usage: result.usage };
    }
    return { fix: verdict.fix, usage: result.usage };
  } catch {
    return { fix: null };
  }
}

interface ResolvedSentence {
  text: string;
  emotion: Emotion;
  gesture: Live2dGesture | null;
}

/** 去掉括号动作、空白与内部口播；不达标返回 null。 */
function sanitizeSpoken(text: string, keepParenText: boolean): string | null {
  // 角色常用（）写动作神态；气泡按设置决定留不留，语音侧由 stripParenText 单独处理。
  const kept = keepParenText ? text : stripParenText(text, "auto");
  const cleaned = kept.replace(/[ \t]{2,}/g, " ").trim();
  if (!cleaned || !hasSpeechContent(cleaned) || looksLikeInternalCanvasTalk(cleaned)) {
    return null;
  }
  return cleaned;
}

function resolveSentence(persona: PersonaConfig, sentence: string, keepParenText: boolean): ResolvedSentence | null {
  const gestureParsed = extractSentenceGesture(sentence);
  const parsed = resolveSentenceEmotion(gestureParsed.text, persona.defaultEmotion);
  const text = sanitizeSpoken(parsed.text, keepParenText);
  if (!text) {
    return null;
  }
  // 只有动作没有台词时不出气泡；关掉括号描写时这类句子本来就被剥空了。
  if (keepParenText && !hasSpeechContent(text.replace(/[（(][^（）()]*[）)]/g, ""))) {
    return null;
  }
  return { text, emotion: parsed.emotion, gesture: gestureParsed.gesture };
}

function sentenceEvent(text: string, emotion: Emotion, index: number, gesture: Live2dGesture | null): SentenceEvent {
  return {
    event: "sentence",
    data: { text, emotion, index, ...(gesture ? { gesture } : {}) }
  };
}

const REASONING_CUE =
  /the user is saying|let me (?:think|draft|reconsider|keep)|emotion tags?|emotion state|bracket description|first sentence|second sentence|text_recent_context|companion_inference|user_explicit|playful tease|should react|flustered|teasing me about|need to check|after body|last line flips|that fits the character|labels available|embarrassment|indignant|\bpout\b|embarrassed by|keep it \d|spoken tone|first person|adjacent sentences|marker format|称呼一轮|思维过程|情绪标记|maybe\s*[（(]|something\s*[:：]|bracket\s*[:：]|^emotion\b|^format\s*[:：]|^hmm[,，]|^wait[,，]|^actually\b|\bis \d+ characters\b|[（(][^）)]{1,24}[）)]\s*or\s*[（(]/i;

function cjkCount(text: string): number {
  return text.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
}

function latinCount(text: string): number {
  return text.match(/[A-Za-z]/g)?.length ?? 0;
}

function peelReasoningLead(text: string): string {
  const match = text.match(/^([^（(\u4e00-\u9fff]{1,180})(?=[（(\u4e00-\u9fff])/);
  if (!match) {
    return text;
  }
  const lead = match[1];
  if (latinCount(lead) < 4 || !REASONING_CUE.test(text.slice(0, lead.length + 1))) {
    return text;
  }
  return text.slice(lead.length).trim();
}

function isReasoningSentence(text: string, inLeak: boolean): boolean {
  const cjk = cjkCount(text);
  const latin = latinCount(text);
  if (REASONING_CUE.test(text) && !(cjk >= 8 && cjk >= latin)) {
    return true;
  }
  return inLeak && cjk === 0 && latin > 0;
}

/** 模型把写回复的草稿漏进正文时，只留最后一段台词。正常中文回复原样往下送。 */
class ReasoningLeakGate {
  private seen = false;
  private current: string[] = [];
  private candidate: string[] = [];

  push(raw: string): string[] {
    const trimmed = raw.trim();
    if (!trimmed) {
      return [];
    }
    const text = peelReasoningLead(trimmed);
    if (!text) {
      return [];
    }
    const fromLead = text !== trimmed;
    if (fromLead && !isReasoningSentence(text, true)) {
      this.seen = true;
      this.current.push(text);
      return [];
    }
    if (fromLead || isReasoningSentence(text, this.seen)) {
      this.seen = true;
      if (this.current.length > 0) {
        this.candidate = this.current;
        this.current = [];
      }
      return [];
    }
    if (!this.seen) {
      return [text];
    }
    this.current.push(text);
    return [];
  }

  flush(): string[] {
    if (!this.seen) {
      return [];
    }
    const out = this.current.length > 0 ? this.current : this.candidate;
    this.current = [];
    this.candidate = [];
    this.seen = false;
    return out;
  }
}

function* gateSentences(
  gate: ReasoningLeakGate,
  persona: PersonaConfig,
  pieces: string[],
  indexRef: { index: number },
  keepParenText: boolean,
  flush: boolean
): Generator<AgentEvent> {
  const texts = pieces.flatMap((piece) => gate.push(piece));
  if (flush) {
    texts.push(...gate.flush());
  }
  for (const text of texts) {
    const event = toSentence(persona, text, indexRef.index, keepParenText);
    if (!event) {
      continue;
    }
    indexRef.index += 1;
    yield event;
  }
}

function toSentence(
  persona: PersonaConfig,
  sentence: string,
  index: number,
  keepParenText: boolean
): SentenceEvent | null {
  const item = resolveSentence(persona, sentence, keepParenText);
  return item ? sentenceEvent(item.text, item.emotion, index, item.gesture) : null;
}

export async function* streamSentences(
  llm: LlmClient,
  persona: PersonaConfig,
  messages: LlmMessage[],
  signal?: AbortSignal,
  onUsage?: (usage: LlmUsage) => void,
  sessionId?: string,
  enableSearch = true,
  timeoutMs = 90000,
  onEmotionState?: (assessment: EmotionAssessment | null) => void,
  keepParenText = false,
  temperature?: number
): AsyncGenerator<AgentEvent> {
  const parts = llm.streamChat(messages, mergeTimeoutSignal(timeoutMs, signal), {
    purpose: "chat",
    sessionId,
    enableSearch,
    temperature
  });
  yield* streamSentencesFromParts(parts, persona, {
    onUsage,
    onEmotionState,
    keepParenText
  });
}

/** 消费一段流（可能带工具调用），满一句就出；tool_calls 通过回调在流末交出。 */
export async function* streamSentencesFromParts(
  parts: AsyncIterable<StreamChatPart>,
  persona: PersonaConfig,
  options: {
    onUsage?: (usage: LlmUsage) => void;
    onEmotionState?: (assessment: EmotionAssessment | null) => void;
    keepParenText?: boolean;
    onToolCalls?: (calls: Array<{ id: string; name: string; argumentsJson: string }>) => void;
  } = {}
): AsyncGenerator<AgentEvent> {
  const keepParenText = options.keepParenText === true;
  const splitter = new SentenceSplitter(keepParenText);
  const collector = new EmotionStateCollector();
  const gate = new ReasoningLeakGate();
  const indexRef = { index: 0 };
  const take = (pieces: string[], flush: boolean): Generator<AgentEvent> =>
    gateSentences(gate, persona, pieces, indexRef, keepParenText, flush);
  try {
    for await (const part of parts) {
      if (part.kind === "usage") {
        options.onUsage?.(part.usage);
        continue;
      }
      if (part.kind === "toolCalls") {
        options.onToolCalls?.(part.calls);
        continue;
      }
      for (const sentence of splitter.push(part.text)) {
        const spoken = collector.feed(sentence).trim();
        if (spoken) {
          yield* take([spoken], false);
        }
      }
    }
  } catch (error) {
    if (isAbortTimeout(error) || (error instanceof Error && /超时/.test(error.message))) {
      /* 口播超时交给外层用摘录补答 */
    } else {
      throw error;
    }
  }
  const pending: string[] = [];
  for (const sentence of splitter.flush()) {
    const spoken = collector.feed(sentence).trim();
    if (spoken) {
      pending.push(spoken);
    }
  }
  const tail = collector.finish();
  if (tail.speech.trim()) {
    pending.push(tail.speech.trim());
  }
  yield* take(pending, true);
  options.onEmotionState?.(tail.assessment);
}

export async function* emitText(
  persona: PersonaConfig,
  text: string,
  onEmotionState?: (assessment: EmotionAssessment | null) => void,
  keepParenText = false
): AsyncGenerator<AgentEvent> {
  const splitter = new SentenceSplitter(keepParenText);
  const collector = new EmotionStateCollector();
  const gate = new ReasoningLeakGate();
  const indexRef = { index: 0 };
  const pending: string[] = [];
  const spoken = collector.feed(text);
  for (const sentence of [...splitter.push(spoken), ...splitter.flush()]) {
    const piece = sentence.trim();
    if (piece) {
      pending.push(piece);
    }
  }
  const tail = collector.finish();
  if (tail.speech.trim()) {
    pending.push(tail.speech.trim());
  }
  yield* gateSentences(gate, persona, pending, indexRef, keepParenText, true);
  onEmotionState?.(tail.assessment);
}
