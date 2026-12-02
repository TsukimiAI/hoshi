import type { MemoryItem, MemoryMeta } from "@hoshi/shared";
import { memoryFactKey, normalizeMemoryText } from "./extract";
import { memoryScore } from "./score";

export const MEMORY_INJECT_MAX = 12;
export const MEMORY_INJECT_MAX_CHARS = 960;
export const MEMORY_CORE_MAX = 6;
export const MEMORY_CORE_IDENTITY_MAX = 3;
export const MEMORY_CORE_AGREEMENT_MAX = 3;
export const MEMORY_ARCHIVE_MAX = 6;
export const MEMORY_ARCHIVE_MIN_SCORE = 0.4;
export const MEMORY_ARCHIVE_SCORE_MARGIN = 0.07;
export const MEMORY_INJECT_LINE_MAX = 160;
export const MEMORY_QUERY_EMBED_TIMEOUT_MS = 4000;

const ARCHIVE_KINDS = new Set(["preference", "habit", "other"]);

export interface MemoryArchiveHit {
  id: string;
  score: number;
}

function byUpdatedDesc(a: MemoryItem, b: MemoryItem): number {
  return b.updatedAt.localeCompare(a.updatedAt);
}

function byNameThenUpdated(a: MemoryItem, b: MemoryItem): number {
  const an = a.topic === "name" ? 1 : 0;
  const bn = b.topic === "name" ? 1 : 0;
  if (an !== bn) {
    return bn - an;
  }
  return byUpdatedDesc(a, b);
}

function pickCoreKind(items: MemoryItem[], kind: "identity" | "agreement", max: number): MemoryItem[] {
  return items
    .filter((item) => item.status === "active" && item.kind === kind)
    .sort(byNameThenUpdated)
    .slice(0, max);
}

export function selectCoreMemories(items: MemoryItem[]): MemoryItem[] {
  return [...pickCoreKind(items, "identity", MEMORY_CORE_IDENTITY_MAX), ...pickCoreKind(items, "agreement", MEMORY_CORE_AGREEMENT_MAX)].slice(
    0,
    MEMORY_CORE_MAX
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

function ageDaysOf(item: MemoryItem, now: number): number {
  const updated = Date.parse(item.updatedAt);
  if (!Number.isFinite(updated)) {
    return 0;
  }
  return Math.max(0, (now - updated) / DAY_MS);
}

/**
 * 门槛仍按向量相似度判定；过了门槛再用活跃度衰减排序，
 * 这样「昨天的事」不会因为相似度略低被三个月前的琐事挤掉。
 */
export function selectArchiveMemories(
  items: MemoryItem[],
  hits: MemoryArchiveHit[],
  opts?: { now?: number }
): MemoryItem[] {
  const now = opts?.now ?? Date.now();
  const byId = new Map(items.filter((item) => item.status === "active").map((item) => [item.id, item]));
  const ranked = [...hits].sort((a, b) => b.score - a.score);
  const best = ranked.find((hit) => {
    const item = byId.get(hit.id);
    return item && ARCHIVE_KINDS.has(item.kind) && hit.score >= MEMORY_ARCHIVE_MIN_SCORE;
  })?.score;
  const candidates: Array<{ item: MemoryItem; score: number; similarity: number }> = [];
  for (const hit of ranked) {
    if (hit.score < MEMORY_ARCHIVE_MIN_SCORE) {
      continue;
    }
    if (best !== undefined && hit.score <= best - MEMORY_ARCHIVE_SCORE_MARGIN) {
      continue;
    }
    const item = byId.get(hit.id);
    if (!item || !ARCHIVE_KINDS.has(item.kind)) {
      continue;
    }
    candidates.push({
      item,
      similarity: hit.score,
      score: memoryScore({
        similarity: hit.score,
        kind: item.kind,
        importance: item.importance,
        ageDays: ageDaysOf(item, now)
      })
    });
  }
  candidates.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    if (b.similarity !== a.similarity) {
      return b.similarity - a.similarity;
    }
    return b.item.updatedAt.localeCompare(a.item.updatedAt);
  });
  const picked: MemoryItem[] = [];
  const used = new Set<string>();
  for (const candidate of candidates) {
    if (used.has(candidate.item.id)) {
      continue;
    }
    used.add(candidate.item.id);
    picked.push(candidate.item);
    if (picked.length >= MEMORY_ARCHIVE_MAX) {
      break;
    }
  }
  return picked;
}

export function selectMemoriesForInject(
  items: MemoryItem[],
  _userText?: string,
  archiveHits?: MemoryArchiveHit[],
  opts?: { now?: number }
): MemoryItem[] {
  const core = selectCoreMemories(items);
  const used = new Set(core.map((item) => item.id));
  const archive = selectArchiveMemories(items, archiveHits ?? [], opts).filter((item) => !used.has(item.id));
  return [...core, ...archive].slice(0, MEMORY_INJECT_MAX);
}

export function clipMemoryLine(text: string, max = MEMORY_INJECT_LINE_MAX): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.length <= max) {
    return trimmed;
  }
  return `${trimmed.slice(0, max - 1)}…`;
}

export type MemoryInjectLine = string | { text: string; meta?: MemoryMeta | null };

function injectParts(items: MemoryInjectLine[]): { personal: string[]; notes: string[] } {
  const personal: string[] = [];
  const notes: string[] = [];
  let used = 0;
  for (const raw of items) {
    if (personal.length + notes.length >= MEMORY_INJECT_MAX) {
      break;
    }
    const rec = typeof raw === "string" ? { text: raw, knowledge: false } : { text: raw.text, knowledge: raw.meta?.source === "knowledge" };
    const text = clipMemoryLine(rec.text);
    if (!text) {
      continue;
    }
    if (used + text.length > MEMORY_INJECT_MAX_CHARS) {
      break;
    }
    used += text.length;
    (rec.knowledge ? notes : personal).push(text);
  }
  return { personal, notes };
}

function section(title: string, lines: string[]): string | null {
  if (lines.length === 0) {
    return null;
  }
  return `${title}\n${lines.map((line) => `- ${line}`).join("\n")}`;
}

export function buildMemoryInjectPrompt(items: MemoryInjectLine[]): string | null {
  const { personal, notes } = injectParts(items);
  const blocks = [section("关于老师的长期记忆：", personal), section("老师摘录的笔记，不是老师本人的话：", notes)].filter(
    (item): item is string => Boolean(item)
  );
  return blocks.length > 0 ? blocks.join("\n") : null;
}

/** 只认「记住了」这类确认；「老师喜欢喝红茶吗？我记不清了」是反问，不算确认。 */
const ACK_CONFIRM = /(记住|记下|记着|记牢|收到|明白|知道了|好的|好呀|嗯嗯|可以|没问题)/;
const ACK_NEGATION = /(记不清|记不住|不记得|没记住|忘了|忘记|记错|没说过|不这样)/;
const ACK_QUESTION = /[？?]|(吗|呢|么)[\s。！!～~]*$/;
const ACK_NAME_SHORT = 20;

function isNameMemory(text: string): boolean {
  return /叫|名字|称呼/.test(text);
}

export function mentionsMemory(reply: string, memoryText: string): boolean {
  const spoken = normalizeMemoryText(reply);
  if (!spoken) {
    return false;
  }
  const key = memoryFactKey(memoryText);
  if (!key || !spoken.includes(key)) {
    return false;
  }
  if (ACK_NEGATION.test(spoken) || ACK_QUESTION.test(spoken)) {
    return false;
  }
  if (isNameMemory(memoryText)) {
    return spoken.length <= ACK_NAME_SHORT && ACK_CONFIRM.test(spoken);
  }
  return ACK_CONFIRM.test(spoken);
}

export function selectAckedMemoryIds(reply: string, items: Array<{ id: string; text: string }>): string[] {
  return items.filter((item) => mentionsMemory(reply, item.text)).map((item) => item.id);
}

export function buildMemoryAckPrompt(texts: string[], charName = "星奈"): string | null {
  const lines = texts.map((item) => item.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 2);
  if (lines.length === 0) {
    return null;
  }
  const name = charName.trim() || "星奈";
  return `若合适，用一句${name}口吻带过已记住，不要列清单：\n${lines.map((line) => `- ${line}`).join("\n")}`;
}
