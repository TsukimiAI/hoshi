import type {
  AgentEvent,
  Emotion,
  EmotionAssessment,
  LlmUsage,
  SentenceEvent
} from "@hoshi/shared";
import { isAbortTimeout, mergeTimeoutSignal, type LlmMessage } from "./llm/openai";
import { resolveSentenceEmotion } from "./emotion";
import { EMOTION_STATE_MARKER, EmotionStateCollector } from "./emotionState";
import type { PersonaConfig } from "./persona";
import { DESK_CRITIC_PROMPT, DESK_FORM_PROMPT, parseDeskCanvasChoice, parseDeskCritic, type DeskCanvasChoice } from "./retrieval/plan";
import { EMOTION_MARK_RE, hasSpeechContent, SentenceSplitter } from "./sentence";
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

/** 人设输出层接口；实现方失败时返回 null，句子层回落原文。 */
export interface SentenceRewriter {
  rewrite(text: string, signal?: AbortSignal): Promise<string | null>;
}

export interface ResolvedSentence {
  text: string;
  emotion: Emotion;
}

/** 去掉括号动作、空白与内部口播；不达标返回 null。 */
function sanitizeSpoken(text: string): string | null {
  // 角色常用（）写动作神态；气泡和语音都不该带上，术语/译名括号保留。
  const cleaned = stripParenText(text, "auto").replace(/[ \t]{2,}/g, " ").trim();
  if (!cleaned || !hasSpeechContent(cleaned) || looksLikeInternalCanvasTalk(cleaned)) {
    return null;
  }
  return cleaned;
}

/**
 * 改写层可能会自己追加情绪标记（人设里写过 ⟦emotion⟧ 约定）或复述 #emotion_state#。
 * 情绪只认原文，这里把标记整段削掉，别让它们进气泡和语音。
 */
function stripMarks(text: string): string {
  const cut = text.indexOf(EMOTION_STATE_MARKER);
  const body = cut >= 0 ? text.slice(0, cut) : text;
  return body.replace(EMOTION_MARK_RE, "").replace(/[ \t]{2,}/g, " ");
}

function resolveSentence(persona: PersonaConfig, sentence: string): ResolvedSentence | null {
  const parsed = resolveSentenceEmotion(sentence, persona.defaultEmotion);
  const text = sanitizeSpoken(parsed.text);
  return text ? { text, emotion: parsed.emotion } : null;
}

function sentenceEvent(text: string, emotion: Emotion, index: number): SentenceEvent {
  return { event: "sentence", data: { text, emotion, index } };
}

function toSentence(persona: PersonaConfig, sentence: string, index: number): SentenceEvent | null {
  const item = resolveSentence(persona, sentence);
  return item ? sentenceEvent(item.text, item.emotion, index) : null;
}

/** 按情绪一致、句数与字数上限把已解析句子聚成段，供改写层逐段调用。 */
export function packSentences(
  items: ResolvedSentence[],
  maxSentences = 2,
  maxChars = 100
): ResolvedSentence[][] {
  const groups: ResolvedSentence[][] = [];
  let current: ResolvedSentence[] = [];
  let chars = 0;
  for (const item of items) {
    const emotionBreak = current.length > 0 && current[0].emotion !== item.emotion;
    const overflow = current.length >= maxSentences || chars + item.text.length > maxChars;
    if (current.length > 0 && (emotionBreak || overflow)) {
      groups.push(current);
      current = [];
      chars = 0;
    }
    current.push(item);
    chars += item.text.length;
  }
  if (current.length > 0) {
    groups.push(current);
  }
  return groups;
}

const EXPRESSION_BATCH_CHARS = 100;

/**
 * 改写层驱动器：保留原句情绪，逐段串行改写。
 * 第一段只放一句压首字延迟；改写不达标就整段回落原文。
 */
class ExpressionSpeaker {
  private buffer: ResolvedSentence[] = [];
  private flushed = 0;

  constructor(
    private readonly persona: PersonaConfig,
    private readonly rewriter: SentenceRewriter,
    private readonly signal: AbortSignal | undefined,
    private readonly nextIndex: () => number
  ) {}

  async push(raw: string): Promise<SentenceEvent[]> {
    const item = resolveSentence(this.persona, raw);
    if (!item) {
      return [];
    }
    this.buffer.push(item);
    const limit = this.flushed === 0 ? 1 : 2;
    const groups = packSentences(this.buffer, limit, EXPRESSION_BATCH_CHARS);
    if (groups.length < 2) {
      return [];
    }
    const ready = groups[0];
    this.buffer = groups.slice(1).flat();
    return this.speak(ready);
  }

  async flush(): Promise<SentenceEvent[]> {
    const ready = this.buffer;
    this.buffer = [];
    return ready.length > 0 ? this.speak(ready) : [];
  }

  /** 单句收尾（情绪标记之后残留的正文），不参与聚段。 */
  async settle(raw: string): Promise<SentenceEvent[]> {
    const item = resolveSentence(this.persona, raw);
    return item ? this.speak([item]) : [];
  }

  private async speak(items: ResolvedSentence[]): Promise<SentenceEvent[]> {
    const draft = items.map((item) => item.text).join("");
    const emotion = items[0].emotion;
    this.flushed += items.length;
    const rewritten = await this.attempt(draft);
    const target = rewritten ?? draft;
    const splitter = new SentenceSplitter();
    const out: SentenceEvent[] = [];
    for (const piece of [...splitter.push(target), ...splitter.flush()]) {
      const cleaned = sanitizeSpoken(stripMarks(piece));
      if (cleaned) {
        out.push(sentenceEvent(cleaned, emotion, this.nextIndex()));
      }
    }
    if (out.length === 0) {
      // 改写结果出不了句（例如只剩动作描写），回落原文。
      for (const item of items) {
        out.push(sentenceEvent(item.text, emotion, this.nextIndex()));
      }
    }
    return out;
  }

  /** 改写层任何异常都不该打断这一轮，一律当没改写。 */
  private async attempt(draft: string): Promise<string | null> {
    if (this.signal?.aborted) {
      return null;
    }
    try {
      return await this.rewriter.rewrite(draft, this.signal);
    } catch {
      return null;
    }
  }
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
  rewriter?: SentenceRewriter
): AsyncGenerator<AgentEvent> {
  const splitter = new SentenceSplitter();
  const collector = new EmotionStateCollector();
  let index = 0;
  const speaker = rewriter
    ? new ExpressionSpeaker(persona, rewriter, signal, () => {
        const current = index;
        index += 1;
        return current;
      })
    : null;
  try {
    for await (const part of llm.streamChat(messages, mergeTimeoutSignal(timeoutMs, signal), {
      purpose: "chat",
      sessionId,
      enableSearch
    })) {
      if (signal?.aborted) {
        // 用户打断：已收到的句子照常收尾，情绪标记不能丢。
        break;
      }
      if (part.kind === "usage") {
        onUsage?.(part.usage);
        continue;
      }
      for (const sentence of splitter.push(part.text)) {
        if (speaker) {
          for (const event of await speaker.push(collector.feed(sentence))) {
            yield event;
          }
          continue;
        }
        const event = toSentence(persona, collector.feed(sentence), index);
        if (event) {
          index += 1;
          yield event;
        }
      }
    }
  } catch (error) {
    if (signal?.aborted) {
      // 打断导致的流错误不是失败，走下面的收尾。
    } else if (isAbortTimeout(error) || (error instanceof Error && /超时/.test(error.message))) {
      /* 口播超时交给外层用摘录补答 */
    } else {
      throw error;
    }
  }
  for (const sentence of splitter.flush()) {
    if (speaker) {
      for (const event of await speaker.push(collector.feed(sentence))) {
        yield event;
      }
      continue;
    }
    const event = toSentence(persona, collector.feed(sentence), index);
    if (event) {
      index += 1;
      yield event;
    }
  }
  const tail = collector.finish();
  if (speaker) {
    for (const event of await speaker.flush()) {
      yield event;
    }
    for (const event of await speaker.settle(tail.speech)) {
      yield event;
    }
  } else {
    const tailEvent = toSentence(persona, tail.speech, index);
    if (tailEvent) {
      index += 1;
      yield tailEvent;
    }
  }
  onEmotionState?.(tail.assessment);
}

export async function* emitText(
  persona: PersonaConfig,
  text: string,
  onEmotionState?: (assessment: EmotionAssessment | null) => void,
  rewriter?: SentenceRewriter,
  signal?: AbortSignal
): AsyncGenerator<AgentEvent> {
  const splitter = new SentenceSplitter();
  const collector = new EmotionStateCollector();
  let index = 0;
  const speaker = rewriter
    ? new ExpressionSpeaker(persona, rewriter, signal, () => {
        const current = index;
        index += 1;
        return current;
      })
    : null;
  for (const sentence of splitter.push(collector.feed(text))) {
    if (speaker) {
      for (const event of await speaker.push(sentence)) {
        yield event;
      }
      continue;
    }
    const event = toSentence(persona, sentence, index);
    if (event) {
      index += 1;
      yield event;
    }
  }
  for (const sentence of splitter.flush()) {
    if (speaker) {
      for (const event of await speaker.push(sentence)) {
        yield event;
      }
      continue;
    }
    const event = toSentence(persona, sentence, index);
    if (event) {
      index += 1;
      yield event;
    }
  }
  const tail = collector.finish();
  if (speaker) {
    for (const event of await speaker.flush()) {
      yield event;
    }
    for (const event of await speaker.settle(tail.speech)) {
      yield event;
    }
  } else {
    const tailEvent = toSentence(persona, tail.speech, index);
    if (tailEvent) {
      index += 1;
      yield tailEvent;
    }
  }
  onEmotionState?.(tail.assessment);
}
