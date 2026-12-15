import type { ChatMessage, ChatSettings, LlmUsage } from "@hoshi/shared";
import type { OpenAiCompatClient } from "./llm/openai";
import { recordSpan } from "@hoshi/telemetry";
import { findImageLookback, type ImageLookback } from "./chatImages";
import { estimateTokenCount, SessionRepo } from "./storage/sessionRepo";

const RECENT_RATIO = 0.7;
const SUMMARY_RATIO = 0.3;
const MAX_SUMMARY_CHARS = 3200;

export function sliceCompactSummary(prev: string, lines: string[]): string {
  const merged = [prev.trim(), lines.join("\n").trim()].filter(Boolean).join("\n");
  if (merged.length <= MAX_SUMMARY_CHARS) {
    return merged;
  }
  return merged.slice(merged.length - MAX_SUMMARY_CHARS);
}

export async function llmCompactSummary(
  llm: OpenAiCompatClient,
  prev: string,
  lines: string[],
  sessionId?: string
): Promise<{ text: string; usage?: LlmUsage }> {
  const fallback = sliceCompactSummary(prev, lines);
  try {
    const result = await llm.completeChat(
      [
        {
          role: "system",
          content:
            "把对话压成第三人称要点摘要，保留约定、称呼、老师偏好与未完成事项。不要发挥、不要对话体。不超过800字。"
        },
        {
          role: "user",
          content: `旧摘要：\n${prev.trim() || "（无）"}\n\n新对话：\n${lines.join("\n")}`
        }
      ],
      [],
      { enableSearch: false, timeoutMs: 20000, purpose: "compact", sessionId }
    );
    const text = result.content.replace(/\s+/g, " ").trim();
    if (!text) {
      return { text: fallback };
    }
    return {
      text: text.length > MAX_SUMMARY_CHARS ? text.slice(0, MAX_SUMMARY_CHARS) : text,
      usage: result.usage
    };
  } catch {
    return { text: fallback };
  }
}

export interface SessionContext {
  history: ChatMessage[];
  compactUsage?: LlmUsage;
  lookback?: ImageLookback;
  /** history 里实际包含的消息 id；接话时用来避免把同一句再追加一遍。 */
  messageIds: string[];
}

/** 后台压缩：同一会话只跑一个，避免连续几轮重复烧摘要。 */
const compactionQueue = new Map<string, Promise<void>>();

export function whenCompactionIdle(): Promise<void> {
  const pending = [...compactionQueue.values()];
  if (pending.length === 0) {
    return Promise.resolve();
  }
  return Promise.all(pending).then(() => undefined);
}

interface CompactJob {
  repo: SessionRepo;
  llm: OpenAiCompatClient;
  sessionId: string;
  prevSummary: string;
  lines: string[];
  summaryVersion: number;
  beforeMessageCount: number;
  afterMessageCount: number;
  deleteMessageIds: string[];
  compressedTokenEstimate: number;
  firstCompactedMessageId: string | null;
  lastCompactedMessageId: string | null;
}

function scheduleCompaction(job: CompactJob): void {
  if (compactionQueue.has(job.sessionId)) {
    return;
  }
  const task = (async (): Promise<void> => {
    const started = Date.now();
    const compacted = await (async (): Promise<boolean> => {
      const summary = await llmCompactSummary(job.llm, job.prevSummary, job.lines, job.sessionId);
      return job.repo.compactSession({
        sessionId: job.sessionId,
        summaryText: summary.text,
        summaryVersion: job.summaryVersion + 1,
        expectedVersion: job.summaryVersion,
        deleteMessageIds: job.deleteMessageIds,
        beforeMessageCount: job.beforeMessageCount,
        afterMessageCount: job.afterMessageCount,
        compressedTokenEstimate: job.compressedTokenEstimate,
        firstCompactedMessageId: job.firstCompactedMessageId,
        lastCompactedMessageId: job.lastCompactedMessageId
      });
    })().catch(() => false);
    recordSpan({ name: "compact", startedAt: started, ok: compacted });
  })();
  compactionQueue.set(
    job.sessionId,
    task.finally(() => {
      compactionQueue.delete(job.sessionId);
    })
  );
}

export function ordinaryMessages<T extends { role: string; intervalId?: string | null }>(
  messages: T[]
): T[] {
  // 用户接过话的看屏区间算真实对话；没人接的搭话只在末尾那一句保留，
  // 否则用户紧接着回的那句在历史里就没有指代对象。
  const answered = new Set<string>();
  for (const message of messages) {
    if (message.role === "user" && message.intervalId) {
      answered.add(message.intervalId);
    }
  }
  const last = messages.length - 1;
  return messages.filter(
    (message, index) =>
      !message.intervalId ||
      message.role === "user" ||
      answered.has(message.intervalId) ||
      index === last
  );
}

export async function buildSessionContext(
  repo: SessionRepo,
  sessionId: string,
  chat: ChatSettings,
  llm: OpenAiCompatClient
): Promise<SessionContext> {
  const session = await repo.getSession(sessionId);
  if (!session) {
    throw new Error("session not found");
  }
  const allMessages = await repo.listMessages(sessionId, 400);
  const chatMessages = ordinaryMessages(allMessages);
  const summaryTokenBudget = Math.floor(chat.contextBudget * SUMMARY_RATIO);
  const recentTokenBudget = Math.floor(chat.contextBudget * RECENT_RATIO);
  const summaryTokens = estimateTokenCount(session.summaryText);
  const ordinaryTokens = chatMessages.reduce((sum, msg) => sum + msg.tokenEstimate, 0);
  const shouldCompact =
    chatMessages.length > chat.compactTriggerMsgCount ||
    ordinaryTokens > chat.compactTriggerToken ||
    summaryTokens + ordinaryTokens > chat.contextBudget;

  let compactSummary = session.summaryText;
  if (shouldCompact && chatMessages.length > chat.compactKeepRecent) {
    const compactable = chatMessages.slice(0, chatMessages.length - chat.compactKeepRecent);
    const compactLines = compactable.map((message) => {
      const text = message.content.replace(/\s+/g, " ").trim().slice(0, 140);
      const mark = message.imageCount > 0 ? "（附图片）" : "";
      return `${message.role}: ${text}${mark}`;
    });
    // 本轮先用截断摘要顶上，LLM 摘要与删消息都放到后台，不占首字路径。
    compactSummary = sliceCompactSummary(session.summaryText, compactLines);
    scheduleCompaction({
      repo,
      llm,
      sessionId,
      prevSummary: session.summaryText,
      lines: compactLines,
      summaryVersion: session.summaryVersion,
      beforeMessageCount: chatMessages.length,
      afterMessageCount: chat.compactKeepRecent,
      deleteMessageIds: compactable.map((item) => item.id),
      compressedTokenEstimate: compactable.reduce((sum, msg) => sum + msg.tokenEstimate, 0),
      firstCompactedMessageId: compactable[0]?.id ?? null,
      lastCompactedMessageId: compactable[compactable.length - 1]?.id ?? null
    });
  }

  const summaryText = compactSummary;
  const summaryMessage =
    summaryText && estimateTokenCount(summaryText) <= summaryTokenBudget
      ? [{ role: "system" as const, content: `会话摘要：\n${summaryText}` }]
      : [];
  const recentMessages = ordinaryMessages(await repo.listMessages(sessionId, 240));
  const chosen = [];
  let used = 0;
  for (let i = recentMessages.length - 1; i >= 0; i -= 1) {
    const item = recentMessages[i];
    if (used + item.tokenEstimate > recentTokenBudget) {
      break;
    }
    used += item.tokenEstimate;
    chosen.push(item);
  }
  chosen.reverse();
  const lookback = findImageLookback(chosen, summaryMessage.length);
  return {
    history: [...summaryMessage, ...SessionRepo.toPromptHistory(chosen)],
    messageIds: chosen.map((item) => item.id),
    ...(lookback ? { lookback } : {})
  };
}
