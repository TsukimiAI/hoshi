import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ChatImagePayload, ChatImageStore } from "../chatImages";
import { nowIso } from "./db";
import {
  BUILTIN_CHARACTER_ID,
  DEFAULT_SESSION_TITLE,
  SESSION_TITLE_MAX_LEN,
  sessionTitleFromUserMessage,
  type ChatMessage,
  type ChatMessageRole,
  type Emotion,
  type EmotionAssessment,
  type EmotionObservation,
  type EmotionProvenance,
  type LlmUsage,
  type SessionItem,
  type SessionKind,
  type SessionMessage,
  type SessionUsageItem,
  type UsagePurpose,
  type UsageSummaryResponse,
  type UsageTotals,
  USAGE_PURPOSES
} from "@hoshi/shared";
import { isEmotionLabel } from "@hoshi/shared";
import type { EmotionStateSnapshot } from "../emotionState";

/** 情绪观察的有效期：再久之前的判断不该继续注入。 */
const EMOTION_STATE_TTL_MS = 30 * 60 * 1000;

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapSessionRow(row: Record<string, unknown>): SessionItem {
  const kind = row.kind === "desk" ? "desk" : "chat";
  return {
    id: String(row.id),
    title: String(row.title),
    kind,
    characterId: String(row.character_id ?? BUILTIN_CHARACTER_ID),
    createdAt: toIso(row.created_at as Date | string),
    updatedAt: toIso(row.updated_at as Date | string),
    lastMessageAt: row.last_message_at ? toIso(row.last_message_at as Date | string) : null,
    summaryVersion: Number(row.summary_version ?? 0)
  };
}

function usageFromRow(row: Record<string, unknown>): LlmUsage | undefined {
  if (row.prompt_tokens == null && row.completion_tokens == null && row.total_tokens == null) {
    return undefined;
  }
  const promptTokens = Number(row.prompt_tokens ?? 0);
  const completionTokens = Number(row.completion_tokens ?? 0);
  return {
    promptTokens,
    completionTokens,
    totalTokens: Number(row.total_tokens ?? promptTokens + completionTokens),
    cachedTokens: Number(row.cached_tokens ?? 0)
  };
}

function mapMessageRow(row: Record<string, unknown>): SessionMessage {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    role: row.role as ChatMessageRole,
    content: String(row.content),
    emotion: (row.emotion as Emotion | null) ?? null,
    createdAt: toIso(row.created_at as Date | string),
    tokenEstimate: Number(row.token_estimate ?? 0),
    imageCount: Number(row.image_count ?? 0),
    intervalId: row.interval_id ? String(row.interval_id) : null,
    usage: usageFromRow(row)
  };
}

function asSessionUuid(id?: string): string | null {
  const value = id?.trim() ?? "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    return null;
  }
  return value;
}

export function estimateTokenCount(text: string): number {
  return Math.max(1, Math.ceil(text.length / 1.8));
}

export interface SessionStats {
  messageCount: number;
  tokenEstimateSum: number;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(",");
}

function shanghaiDayStartIso(): string {
  const now = new Date();
  const shifted = new Date(now.getTime() + 8 * 3600_000);
  const startUtcMs = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - 8 * 3600_000;
  return new Date(startUtcMs).toISOString();
}

export class SessionRepo {
  constructor(
    private readonly db: DatabaseSync,
    private readonly images?: ChatImageStore
  ) {}

  async createSession(
    title?: string,
    kind: SessionKind = "chat",
    characterId: string = BUILTIN_CHARACTER_ID
  ): Promise<SessionItem> {
    const normalizedTitle = (title?.trim() || DEFAULT_SESSION_TITLE).slice(0, SESSION_TITLE_MAX_LEN);
    const id = randomUUID();
    const now = nowIso();
    const sessionKind: SessionKind = kind === "desk" ? "desk" : "chat";
    const owner = characterId.trim() || BUILTIN_CHARACTER_ID;
    const row = this.db
      .prepare(
        `INSERT INTO sessions (id, title, kind, character_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *`
      )
      .get(id, normalizedTitle, sessionKind, owner, now, now) as Record<string, unknown> | undefined;
    return mapSessionRow(row as Record<string, unknown>);
  }

  async getSession(id: string): Promise<(SessionItem & { summaryText: string }) | null> {
    const row = this.db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      return null;
    }
    return {
      ...mapSessionRow(row),
      summaryText: String(row.summary_text ?? "")
    };
  }

  async getEmotionState(sessionId: string): Promise<EmotionStateSnapshot | null> {
    const rows = this.db
      .prepare(`SELECT * FROM emotion_state WHERE session_id = ?`)
      .all(sessionId) as unknown as Record<string, unknown>[];
    if (rows.length === 0) {
      return null;
    }
    const expiredBefore = Date.now() - EMOTION_STATE_TTL_MS;
    const snapshot: EmotionStateSnapshot = { user: null, companion: null };
    for (const row of rows) {
      if (!isEmotionLabel(row.label)) {
        continue;
      }
      // 过期的观察不再注入：几轮前的「老师难过」不能一直挂在对话里。
      const observedAt = Date.parse(String(row.observed_at ?? ""));
      if (!Number.isFinite(observedAt) || observedAt < expiredBefore) {
        continue;
      }
      const subject: "user" | "companion" = row.subject === "companion" ? "companion" : "user";
      const provenance: EmotionProvenance =
        subject === "companion"
          ? "companion_inference"
          : row.provenance === "user_explicit"
            ? "user_explicit"
            : "text_recent_context";
      const observation: EmotionObservation = {
        subject,
        label: row.label,
        intensity: typeof row.intensity === "number" ? row.intensity : null,
        confidence: typeof row.confidence === "number" ? row.confidence : null,
        provenance
      };
      snapshot[subject] = observation;
    }
    return snapshot.user || snapshot.companion ? snapshot : null;
  }

  async saveEmotionState(sessionId: string, assessment: EmotionAssessment): Promise<void> {
    const now = nowIso();
    const statement = this.db.prepare(
      `INSERT INTO emotion_state (session_id, subject, label, intensity, confidence, provenance, observed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id, subject) DO UPDATE SET
         label = excluded.label,
         intensity = excluded.intensity,
         confidence = excluded.confidence,
         provenance = excluded.provenance,
         observed_at = excluded.observed_at`
    );
    for (const observation of [assessment.user, assessment.companion]) {
      if (!observation) {
        continue;
      }
      statement.run(
        sessionId,
        observation.subject,
        observation.label,
        observation.intensity,
        observation.confidence,
        observation.provenance,
        now
      );
    }
    // 本轮没再观测到的主体说明情绪已经过去了，别让旧主体一直留着。
    const subjects = [assessment.user?.subject, assessment.companion?.subject].filter(
      (subject): subject is "user" | "companion" => subject === "user" || subject === "companion"
    );
    if (subjects.length === 0) {
      this.db.prepare(`DELETE FROM emotion_state WHERE session_id = ?`).run(sessionId);
      return;
    }
    const placeholders = subjects.map(() => "?").join(", ");
    this.db
      .prepare(`DELETE FROM emotion_state WHERE session_id = ? AND subject NOT IN (${placeholders})`)
      .run(sessionId, ...subjects);
  }

  async listSessions(
    limit = 30,
    kind: SessionKind = "chat",
    opts?: { characterId?: string | null; offset?: number }
  ): Promise<SessionItem[]> {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const safeOffset = Math.max(0, Math.floor(opts?.offset ?? 0));
    const sessionKind: SessionKind = kind === "desk" ? "desk" : "chat";
    const characterId = opts?.characterId;
    if (characterId === null) {
      const rows = this.db
        .prepare(
          `SELECT * FROM sessions WHERE kind = ? ORDER BY COALESCE(last_message_at, updated_at) DESC LIMIT ? OFFSET ?`
        )
        .all(sessionKind, safeLimit, safeOffset) as unknown as Record<string, unknown>[];
      return rows.map((row) => mapSessionRow(row));
    }
    const owner = (characterId ?? BUILTIN_CHARACTER_ID).trim() || BUILTIN_CHARACTER_ID;
    const rows = this.db
      .prepare(
        `SELECT * FROM sessions WHERE kind = ? AND character_id = ? ORDER BY COALESCE(last_message_at, updated_at) DESC LIMIT ? OFFSET ?`
      )
      .all(sessionKind, owner, safeLimit, safeOffset) as unknown as Record<string, unknown>[];
    return rows.map((row) => mapSessionRow(row));
  }

  /** 删角色时列出该角色全部会话（不限条数）。 */
  listSessionIdsForCharacter(characterId: string): string[] {
    const owner = characterId.trim() || BUILTIN_CHARACTER_ID;
    const rows = this.db
      .prepare(`SELECT id FROM sessions WHERE character_id = ?`)
      .all(owner) as unknown as Array<{ id?: string }>;
    return rows.map((row) => String(row.id)).filter(Boolean);
  }

  /** 会话回放用：不设条数上限，返回该会话全部消息。 */
  async listAllMessages(sessionId: string): Promise<SessionMessage[]> {
    const rows = this.db
      .prepare(
        `SELECT m.*, (
           SELECT COUNT(*) FROM message_images i WHERE i.message_id = m.id
         ) AS image_count
         FROM messages m WHERE m.session_id = ? ORDER BY m.created_at ASC, m.id ASC`
      )
      .all(sessionId) as unknown as Record<string, unknown>[];
    return rows.map((row) => mapMessageRow(row));
  }

  async listMessages(sessionId: string, limit = 120): Promise<SessionMessage[]> {    const safeLimit = Math.max(1, Math.min(limit, 400));
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT m.*, (
             SELECT COUNT(*) FROM message_images i WHERE i.message_id = m.id
           ) AS image_count
           FROM messages m WHERE m.session_id = ? ORDER BY m.created_at DESC, m.id DESC LIMIT ?
         ) ORDER BY created_at ASC, id ASC`
      )
      .all(sessionId, safeLimit) as unknown as Record<string, unknown>[];
    return rows.map((row) => mapMessageRow(row));
  }

  async deleteMessage(id: string): Promise<void> {
    const row = this.db.prepare(`SELECT session_id FROM messages WHERE id = ?`).get(id) as
      | { session_id?: string }
      | undefined;
    this.forgetImageRows([id]);
    this.db.prepare(`DELETE FROM messages WHERE id = ?`).run(id);
    if (row?.session_id) {
      this.images?.removeMessage(String(row.session_id), id);
    }
  }

  async saveMessageImages(sessionId: string, messageId: string, images: ChatImagePayload[]): Promise<void> {
    if (!this.images || images.length === 0) {
      return;
    }
    const saved = this.images.save(sessionId, messageId, images);
    if (saved.length !== images.length) {
      this.images.removeMessage(sessionId, messageId);
      throw new Error("图片没有保存下来");
    }
    const insert = this.db.prepare(
      `INSERT INTO message_images (message_id, idx, mime, rel_path) VALUES (?, ?, ?, ?)`
    );
    for (const row of saved) {
      insert.run(messageId, row.idx, row.mime, row.relPath);
    }
  }

  async messageInSession(sessionId: string, messageId: string): Promise<boolean> {
    const row = this.db
      .prepare(`SELECT id FROM messages WHERE id = ? AND session_id = ?`)
      .get(messageId, sessionId) as { id?: string } | undefined;
    return Boolean(row?.id);
  }

  async readMessageImages(messageId: string): Promise<ChatImagePayload[]> {
    const rows = this.db
      .prepare(`SELECT rel_path FROM message_images WHERE message_id = ? ORDER BY idx ASC`)
      .all(messageId) as unknown as Array<{ rel_path?: string }>;
    const out: ChatImagePayload[] = [];
    for (const row of rows) {
      const relPath = String(row.rel_path ?? "");
      const image = relPath ? this.images?.read(relPath) : null;
      if (image) {
        out.push(image);
      }
    }
    return out;
  }

  async appendMessage(input: {
    sessionId: string;
    role: ChatMessageRole;
    content: string;
    emotion?: Emotion | null;
    usage?: LlmUsage;
    intervalId?: string | null;
  }): Promise<string | null> {
    const content = input.content.trim();
    if (!content) {
      return null;
    }
    const id = randomUUID();
    const tokenEstimate = estimateTokenCount(content);
    this.db
      .prepare(
        `INSERT INTO messages (id, session_id, role, content, emotion, token_estimate, prompt_tokens, completion_tokens, cached_tokens, total_tokens, created_at, interval_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.sessionId,
        input.role,
        content,
        input.emotion ?? null,
        tokenEstimate,
        input.usage?.promptTokens ?? null,
        input.usage?.completionTokens ?? null,
        input.usage?.cachedTokens ?? null,
        input.usage?.totalTokens ?? null,
        nowIso(),
        input.intervalId?.trim() || null
      );
    this.db
      .prepare(`UPDATE sessions SET updated_at = ?, last_message_at = ? WHERE id = ?`)
      .run(nowIso(), nowIso(), input.sessionId);
    return id;
  }

  async getSessionStats(sessionId: string): Promise<SessionStats> {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS message_count, COALESCE(SUM(token_estimate), 0) AS token_sum
         FROM messages WHERE session_id = ?`
      )
      .get(sessionId) as Record<string, unknown> | undefined;
    return {
      messageCount: Number(row?.message_count ?? 0),
      tokenEstimateSum: Number(row?.token_sum ?? 0)
    };
  }

  async insertUsage(input: {
    purpose: UsagePurpose;
    model: string;
    sessionId?: string;
    usage: LlmUsage;
  }): Promise<void> {
    let sessionId = asSessionUuid(input.sessionId);
    if (sessionId) {
      const row = this.db.prepare(`SELECT id FROM sessions WHERE id = ?`).get(sessionId) as
        | { id?: string }
        | undefined;
      if (!row?.id) {
        sessionId = null;
      }
    }
    this.db
      .prepare(
        `INSERT INTO llm_usage (id, purpose, model, session_id, prompt_tokens, completion_tokens, cached_tokens, total_tokens, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        randomUUID(),
        input.purpose,
        input.model,
        sessionId,
        input.usage.promptTokens,
        input.usage.completionTokens,
        input.usage.cachedTokens,
        input.usage.totalTokens,
        nowIso()
      );
  }

  async getUsageSummary(): Promise<UsageSummaryResponse> {
    const mapTotals = (row: Record<string, unknown> | undefined): UsageTotals => ({
      promptTokens: Number(row?.prompt_tokens ?? 0),
      completionTokens: Number(row?.completion_tokens ?? 0),
      cachedTokens: Number(row?.cached_tokens ?? 0),
      totalTokens: Number(row?.total_tokens ?? 0),
      turns: Number(row?.turns ?? 0)
    });
    const empty = mapTotals(undefined);
    const sumCols = `
      COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
      COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
      COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens,
      COUNT(*) AS turns`;
    const all = this.db.prepare(`SELECT ${sumCols} FROM llm_usage`).get() as
      | Record<string, unknown>
      | undefined;
    const today = this.db
      .prepare(`SELECT ${sumCols} FROM llm_usage WHERE created_at >= ?`)
      .get(shanghaiDayStartIso()) as Record<string, unknown> | undefined;
    const purposeAll = this.db
      .prepare(`SELECT purpose, ${sumCols} FROM llm_usage GROUP BY purpose`)
      .all() as unknown as Record<string, unknown>[];
    const purposeToday = this.db
      .prepare(`SELECT purpose, ${sumCols} FROM llm_usage WHERE created_at >= ? GROUP BY purpose`)
      .all(shanghaiDayStartIso()) as unknown as Record<string, unknown>[];
    const byPurpose = Object.fromEntries(
      USAGE_PURPOSES.map((purpose) => [purpose, { all: empty, today: empty }])
    ) as UsageSummaryResponse["byPurpose"];
    for (const row of purposeAll) {
      const purpose = row.purpose as UsagePurpose;
      if (byPurpose[purpose]) {
        byPurpose[purpose] = { ...byPurpose[purpose], all: mapTotals(row) };
      }
    }
    for (const row of purposeToday) {
      const purpose = row.purpose as UsagePurpose;
      if (byPurpose[purpose]) {
        byPurpose[purpose] = { ...byPurpose[purpose], today: mapTotals(row) };
      }
    }
    const sessions = this.db
      .prepare(
        `SELECT s.id AS session_id, s.title,
                COALESCE(SUM(u.prompt_tokens), 0) AS prompt_tokens,
                COALESCE(SUM(u.completion_tokens), 0) AS completion_tokens,
                COALESCE(SUM(u.cached_tokens), 0) AS cached_tokens,
                COALESCE(SUM(u.total_tokens), 0) AS total_tokens,
                COUNT(*) AS turns
         FROM sessions s
         JOIN llm_usage u ON u.session_id = s.id
         GROUP BY s.id, s.title
         ORDER BY SUM(u.total_tokens) DESC
         LIMIT 20`
      )
      .all() as unknown as Record<string, unknown>[];
    return {
      all: mapTotals(all),
      today: mapTotals(today),
      byPurpose,
      sessions: sessions.map(
        (row): SessionUsageItem => ({
          sessionId: String(row.session_id),
          title: String(row.title),
          promptTokens: Number(row.prompt_tokens ?? 0),
          completionTokens: Number(row.completion_tokens ?? 0),
          cachedTokens: Number(row.cached_tokens ?? 0),
          totalTokens: Number(row.total_tokens ?? 0),
          turns: Number(row.turns ?? 0)
        })
      )
    };
  }

  async updateSummary(sessionId: string, summaryText: string, summaryVersion: number): Promise<void> {
    this.db
      .prepare(`UPDATE sessions SET summary_text = ?, summary_version = ?, updated_at = ? WHERE id = ?`)
      .run(summaryText, summaryVersion, nowIso(), sessionId);
  }

  async recordCompaction(input: {
    sessionId: string;
    beforeMessageCount: number;
    afterMessageCount: number;
    compressedTokenEstimate: number;
    summaryVersion: number;
    firstCompactedMessageId: string | null;
    lastCompactedMessageId: string | null;
  }): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO session_compactions
         (id, session_id, before_message_count, after_message_count, compressed_token_estimate, summary_version, first_compacted_message_id, last_compacted_message_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        randomUUID(),
        input.sessionId,
        input.beforeMessageCount,
        input.afterMessageCount,
        input.compressedTokenEstimate,
        input.summaryVersion,
        input.firstCompactedMessageId,
        input.lastCompactedMessageId,
        nowIso()
      );
  }

  async deleteMessagesByIds(ids: string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    const rows = this.db
      .prepare(`SELECT id, session_id FROM messages WHERE id IN (${placeholders(ids.length)})`)
      .all(...ids) as unknown as Array<{ id?: string; session_id?: string }>;
    this.forgetImageRows(ids);
    this.db.prepare(`DELETE FROM messages WHERE id IN (${placeholders(ids.length)})`).run(...ids);
    for (const row of rows) {
      if (row.id && row.session_id) {
        this.images?.removeMessage(String(row.session_id), String(row.id));
      }
    }
  }

  async compactSession(input: {
    sessionId: string;
    summaryText: string;
    summaryVersion: number;
    expectedVersion: number;
    deleteMessageIds: string[];
    beforeMessageCount: number;
    afterMessageCount: number;
    compressedTokenEstimate: number;
    firstCompactedMessageId: string | null;
    lastCompactedMessageId: string | null;
  }): Promise<boolean> {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const updated = this.db
        .prepare(
          `UPDATE sessions SET summary_text = ?, summary_version = ?, updated_at = ? WHERE id = ? AND summary_version = ?`
        )
        .run(input.summaryText, input.summaryVersion, nowIso(), input.sessionId, input.expectedVersion);
      if (updated.changes === 0) {
        this.db.exec("ROLLBACK");
        return false;
      }
      if (input.deleteMessageIds.length > 0) {
        this.forgetImageRows(input.deleteMessageIds);
        this.db
          .prepare(`DELETE FROM messages WHERE id IN (${placeholders(input.deleteMessageIds.length)})`)
          .run(...input.deleteMessageIds);
      }
      this.db
        .prepare(
          `INSERT INTO session_compactions
           (id, session_id, before_message_count, after_message_count, compressed_token_estimate, summary_version, first_compacted_message_id, last_compacted_message_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          randomUUID(),
          input.sessionId,
          input.beforeMessageCount,
          input.afterMessageCount,
          input.compressedTokenEstimate,
          input.summaryVersion,
          input.firstCompactedMessageId,
          input.lastCompactedMessageId,
          nowIso()
        );
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* 已提交或没有事务 */
      }
      throw error;
    }
    for (const id of input.deleteMessageIds) {
      this.images?.removeMessage(input.sessionId, id);
    }
    return true;
  }

  async deleteSession(id: string): Promise<boolean> {
    const result = this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id);
    if (result.changes > 0) {
      this.images?.removeSession(id);
    }
    return result.changes > 0;
  }

  private forgetImageRows(messageIds: string[]): void {
    if (messageIds.length === 0) {
      return;
    }
    this.db
      .prepare(`DELETE FROM message_images WHERE message_id IN (${placeholders(messageIds.length)})`)
      .run(...messageIds);
  }

  async titleFromFirstUserMessage(sessionId: string, message: string): Promise<void> {
    const title = sessionTitleFromUserMessage(message);
    if (!title) {
      return;
    }
    this.db
      .prepare(`UPDATE sessions SET title = ?, updated_at = ? WHERE id = ? AND title = ?`)
      .run(title, nowIso(), sessionId, DEFAULT_SESSION_TITLE);
  }

  static toPromptHistory(messages: SessionMessage[]): ChatMessage[] {
    return messages.map((message) => ({
      role: message.role,
      content: message.content
    }));
  }
}
