import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  MemoryImportance,
  MemoryItem,
  MemoryKind,
  MemoryMeta,
  MemoryScope
} from "@hoshi/shared";
import { BUILTIN_CHARACTER_ID, isMemoryImportance } from "@hoshi/shared";
import type { EmbeddingProvider } from "../knowledge/embedding";
import type { MemorySimilarHit } from "../memory/apply";
import { MEMORY_EXTRACT_NEIGHBORS } from "../memory/extract";
import {
  MEMORY_ARCHIVE_MAX,
  MEMORY_QUERY_EMBED_TIMEOUT_MS,
  selectMemoriesForInject
} from "../memory/inject";
import { defaultImportance } from "../memory/score";
import {
  deleteMemoryVector,
  ensureMemoryVecReady,
  searchMemoryVectors,
  upsertMemoryVector
} from "../memory/vec";
import { nowIso } from "./db";

export const MEMORY_TABLE_MAX = 200;

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapKind(value: unknown): MemoryKind {
  if (
    value === "identity" ||
    value === "preference" ||
    value === "habit" ||
    value === "agreement" ||
    value === "other"
  ) {
    return value;
  }
  return "other";
}

function parseMeta(raw: unknown): MemoryMeta | null {
  if (typeof raw !== "string" || !raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    return Object.keys(record).length > 0 ? (record as MemoryMeta) : null;
  } catch {
    return null;
  }
}

function mapRow(row: Record<string, unknown>): MemoryItem {
  return {
    id: String(row.id),
    text: String(row.text),
    kind: mapKind(row.kind),
    topic: typeof row.topic === "string" ? row.topic : "",
    status: row.status === "superseded" ? "superseded" : "active",
    sourceSessionId: row.source_session_id ? String(row.source_session_id) : null,
    createdAt: toIso(row.created_at as Date | string),
    updatedAt: toIso((row.updated_at as Date | string | undefined) ?? (row.created_at as Date | string)),
    ackedAt: row.acked_at ? toIso(row.acked_at as Date | string) : null,
    importance: isMemoryImportance(row.importance) ? row.importance : 0,
    scope: row.scope === "user" ? "user" : "character",
    meta: parseMeta(row.meta)
  };
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(",");
}

async function embedWithTimeout(
  embedding: EmbeddingProvider,
  texts: string[],
  timeoutMs: number
): Promise<number[][]> {
  return await Promise.race([
    embedding.embed(texts),
    new Promise<number[][]>((_, reject) => {
      setTimeout(() => reject(new Error("embed timeout")), timeoutMs);
    })
  ]);
}

export class MemoryRepo {
  private backfillRunning = false;

  constructor(
    private readonly db: DatabaseSync,
    private readonly embedding?: EmbeddingProvider,
    private readonly getCharacterId: () => string = () => BUILTIN_CHARACTER_ID
  ) {
    ensureMemoryVecReady(db);
  }

  private currentCharacterId(): string {
    return this.getCharacterId().trim() || BUILTIN_CHARACTER_ID;
  }

  /** user 层所有角色可见；character 层只看自己的。 */
  private visibilitySql(): string {
    return `(scope = 'user' OR (scope = 'character' AND character_id = ?))`;
  }

  async listActive(limit = 200): Promise<MemoryItem[]> {
    const safeLimit = Math.max(1, Math.min(limit, 400));
    const rows = this.db
      .prepare(
        `SELECT * FROM memories WHERE status = 'active' AND ${this.visibilitySql()} ORDER BY updated_at DESC LIMIT ?`
      )
      .all(this.currentCharacterId(), safeLimit) as unknown as Record<string, unknown>[];
    return rows.map((row) => mapRow(row));
  }

  async listSuperseded(limit = 50): Promise<MemoryItem[]> {
    const safeLimit = Math.max(1, Math.min(limit, 50));
    const rows = this.db
      .prepare(
        `SELECT * FROM memories WHERE status = 'superseded' AND ${this.visibilitySql()} ORDER BY updated_at DESC LIMIT ?`
      )
      .all(this.currentCharacterId(), safeLimit) as unknown as Record<string, unknown>[];
    return rows.map((row) => mapRow(row));
  }

  async listUnacked(limit = 2): Promise<MemoryItem[]> {
    const safeLimit = Math.max(1, Math.min(limit, 10));
    const rows = this.db
      .prepare(
        // 取最旧的待确认：只看最新的话最早那几条永远轮不到。
        `SELECT * FROM memories WHERE status = 'active' AND acked_at IS NULL AND ${this.visibilitySql()} ORDER BY updated_at ASC LIMIT ?`
      )
      .all(this.currentCharacterId(), safeLimit) as unknown as Record<string, unknown>[];
    return rows.map((row) => mapRow(row));
  }

  async markAcked(ids: string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    this.db
      .prepare(
        `UPDATE memories SET acked_at = ? WHERE id IN (${placeholders(ids.length)}) AND status = 'active' AND ${this.visibilitySql()}`
      )
      .run(nowIso(), ...ids, this.currentCharacterId());
  }

  async get(id: string): Promise<MemoryItem | null> {
    const row = this.db
      .prepare(`SELECT * FROM memories WHERE id = ? AND ${this.visibilitySql()}`)
      .get(id, this.currentCharacterId()) as Record<string, unknown> | undefined;
    return row ? mapRow(row) : null;
  }

  async count(): Promise<number> {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM memories`).get() as
      | Record<string, unknown>
      | undefined;
    return Number(row?.n ?? 0);
  }

  private markEmbedded(id: string, embedded: boolean): void {
    try {
      this.db.prepare(`UPDATE memories SET embedded = ? WHERE id = ?`).run(embedded ? 1 : 0, id);
    } catch {
      // schema 未升到 v6 时忽略
    }
  }

  private async embedText(text: string, timeoutMs?: number): Promise<number[] | null> {
    if (!this.embedding) {
      return null;
    }
    try {
      const [vec] = await embedWithTimeout(
        this.embedding,
        [text],
        timeoutMs ?? MEMORY_QUERY_EMBED_TIMEOUT_MS
      );
      return vec ?? null;
    } catch {
      return null;
    }
  }

  async syncVector(id: string, text: string): Promise<void> {
    const vec = await this.embedText(text, 15000);
    if (!vec) {
      // 文本已经变了：旧向量必须作废，否则检索按旧语义命中、注入的却是新文本。
      this.dropVector(id);
      return;
    }
    try {
      const rebuilt = upsertMemoryVector(this.db, id, vec);
      this.markEmbedded(id, true);
      if (rebuilt) {
        // 换 embedding 维度后旧记忆全部缺向量，立刻补一轮。
        void this.backfillEmbeddings();
      }
    } catch {
      this.markEmbedded(id, false);
    }
  }

  private dropVector(id: string): void {
    try {
      deleteMemoryVector(this.db, id);
    } catch {
      // vec 表尚未建立
    }
    this.markEmbedded(id, false);
  }

  async retrieveForInject(query: string): Promise<MemoryItem[]> {
    const items = await this.listActive();
    const vec = await this.embedText(query, MEMORY_QUERY_EMBED_TIMEOUT_MS);
    if (!vec) {
      return selectMemoriesForInject(items);
    }
    try {
      // 先多取候选再按可见性过滤（searchMemoryVectors 上限 50），避免角色多了注入为空。
      const candidates = Math.min(50, Math.max(24, MEMORY_ARCHIVE_MAX * 4));
      const hits = searchMemoryVectors(this.db, vec, candidates);
      return selectMemoriesForInject(items, query, hits);
    } catch {
      return selectMemoriesForInject(items);
    }
  }

  async neighborsForExtract(turnText: string): Promise<MemoryItem[]> {
    const items = await this.listActive();
    const vec = await this.embedText(turnText, MEMORY_QUERY_EMBED_TIMEOUT_MS);
    if (!vec) {
      return items.slice(0, MEMORY_EXTRACT_NEIGHBORS);
    }
    try {
      const hits = searchMemoryVectors(this.db, vec, MEMORY_EXTRACT_NEIGHBORS);
      const byId = new Map(items.map((item) => [item.id, item]));
      const picked: MemoryItem[] = [];
      const used = new Set<string>();
      for (const hit of hits) {
        const item = byId.get(hit.id);
        if (!item || used.has(item.id)) {
          continue;
        }
        used.add(item.id);
        picked.push(item);
        if (picked.length >= MEMORY_EXTRACT_NEIGHBORS) {
          break;
        }
      }
      if (picked.length < MEMORY_EXTRACT_NEIGHBORS) {
        for (const item of items) {
          if (used.has(item.id)) {
            continue;
          }
          picked.push(item);
          if (picked.length >= MEMORY_EXTRACT_NEIGHBORS) {
            break;
          }
        }
      }
      return picked;
    } catch {
      return items.slice(0, MEMORY_EXTRACT_NEIGHBORS);
    }
  }

  async similarForTexts(texts: string[]): Promise<Map<string, MemorySimilarHit[]>> {
    const out = new Map<string, MemorySimilarHit[]>();
    for (const text of texts) {
      const vec = await this.embedText(text, MEMORY_QUERY_EMBED_TIMEOUT_MS);
      if (!vec) {
        out.set(text, []);
        continue;
      }
      try {
        out.set(text, searchMemoryVectors(this.db, vec, 5));
      } catch {
        out.set(text, []);
      }
    }
    return out;
  }

  async backfillEmbeddings(): Promise<void> {
    if (!this.embedding || this.backfillRunning) {
      return;
    }
    this.backfillRunning = true;
    try {
      // 向量表被重建过时旧行会缺向量：按缺口重置 embedded，别让它们永远轮不到回填。
      try {
        this.db.exec(
          `UPDATE memories SET embedded = 0 WHERE status = 'active' AND id NOT IN (SELECT memory_id FROM memory_vec)`
        );
      } catch {
        // 向量表还没建
      }
      const rows = this.db
        .prepare(
          `SELECT id, text FROM memories WHERE status = 'active' AND COALESCE(embedded, 0) = 0 LIMIT 200`
        )
        .all() as unknown as Array<{ id: string; text: string }>;
      for (const row of rows) {
        await this.syncVector(row.id, row.text);
      }
    } finally {
      this.backfillRunning = false;
    }
  }

  private deleteOldest(sql: string, params: string[] = []): string | null {
    const row = this.db.prepare(sql).get(...params) as { id?: string } | undefined;
    const id = row?.id;
    if (!id) {
      return null;
    }
    this.dropVector(id);
    this.db.prepare(`DELETE FROM memories WHERE id = ?`).run(id);
    return id;
  }

  /** 全库 200 上限不变，先清当前角色看不见的，避免互相挤掉。 */
  private async evictIfNeeded(): Promise<void> {
    const owner = this.currentCharacterId();
    const vis = this.visibilitySql();
    while ((await this.count()) >= MEMORY_TABLE_MAX) {
      const hidden = this.deleteOldest(
        `SELECT id FROM memories WHERE NOT ${vis}
         ORDER BY CASE
           WHEN status = 'superseded' THEN 0
           WHEN acked_at IS NULL THEN 1
           ELSE 2
         END, updated_at ASC LIMIT 1`,
        [owner]
      );
      if (hidden) {
        continue;
      }
      const superseded = this.deleteOldest(
        `SELECT id FROM memories WHERE status = 'superseded' ORDER BY updated_at ASC LIMIT 1`
      );
      if (superseded) {
        continue;
      }
      const unacked = this.deleteOldest(
        `SELECT id FROM memories WHERE status = 'active' AND acked_at IS NULL AND kind IN ('other', 'habit') ORDER BY updated_at ASC LIMIT 1`
      );
      if (unacked) {
        continue;
      }
      const acked = this.deleteOldest(
        `SELECT id FROM memories WHERE status = 'active' AND acked_at IS NOT NULL AND kind IN ('other', 'habit') ORDER BY updated_at ASC LIMIT 1`
      );
      if (!acked) {
        break;
      }
    }
  }

  async insert(
    text: string,
    sourceSessionId: string | null,
    kind: MemoryKind = "other",
    topic = "",
    meta: MemoryMeta | null = null,
    importance?: MemoryImportance,
    scope: MemoryScope = "character"
  ): Promise<MemoryItem> {
    await this.evictIfNeeded();
    const id = randomUUID();
    const now = nowIso();
    const weight = importance ?? defaultImportance(kind);
    const owner = scope === "user" ? "" : this.currentCharacterId();
    const row = this.db
      .prepare(
        `INSERT INTO memories (id, text, kind, topic, status, source_session_id, meta, importance, scope, character_id, created_at, updated_at, acked_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, NULL) RETURNING *`
      )
      .get(
        id,
        text,
        kind,
        topic,
        sourceSessionId,
        meta ? JSON.stringify(meta) : "{}",
        weight,
        scope,
        owner,
        now,
        now
      ) as Record<string, unknown> | undefined;
    const item = mapRow(row as Record<string, unknown>);
    await this.syncVector(item.id, item.text);
    return item;
  }

  async updateText(
    id: string,
    text: string,
    options?: { topic?: string; acked?: boolean; importance?: MemoryImportance }
  ): Promise<MemoryItem | null> {
    const topic = options?.topic;
    const acked = options?.acked;
    const importance = options?.importance;
    const sets = ["text = ?", "updated_at = ?"];
    const values: Array<string | number> = [text, nowIso()];
    if (topic !== undefined) {
      values.push(topic);
      sets.push("topic = ?");
    }
    if (importance !== undefined) {
      values.push(importance);
      sets.push("importance = ?");
    }
    if (acked === true) {
      values.push(nowIso());
      sets.push("acked_at = ?");
    } else if (acked === false) {
      sets.push("acked_at = NULL");
    }
    values.push(id);
    const row = this.db
      .prepare(
        `UPDATE memories SET ${sets.join(", ")} WHERE id = ? AND status = 'active' AND ${this.visibilitySql()} RETURNING *`
      )
      .get(...values, this.currentCharacterId()) as Record<string, unknown> | undefined;
    const item = row ? mapRow(row) : null;
    if (item) {
      await this.syncVector(item.id, item.text);
    }
    return item;
  }

  async restore(id: string): Promise<MemoryItem | null> {
    const row = this.db
      .prepare(
        `UPDATE memories SET status = 'active', superseded_by = NULL, acked_at = ?, updated_at = ? WHERE id = ? AND status = 'superseded' AND ${this.visibilitySql()} RETURNING *`
      )
      .get(nowIso(), nowIso(), id, this.currentCharacterId()) as
      | Record<string, unknown>
      | undefined;
    const item = row ? mapRow(row) : null;
    if (item) {
      await this.syncVector(item.id, item.text);
    }
    return item;
  }

  async supersede(id: string, supersededBy: string | null = null): Promise<boolean> {
    const result = this.db
      .prepare(
        `UPDATE memories SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ? AND status = 'active' AND ${this.visibilitySql()}`
      )
      .run(supersededBy, nowIso(), id, this.currentCharacterId());
    if (result.changes > 0) {
      this.dropVector(id);
    }
    return result.changes > 0;
  }

  /** 删角色时级联：先清向量再删行，避免 memory_vec 留孤儿。 */
  async deleteByCharacter(characterId: string): Promise<number> {
    const owner = characterId.trim();
    if (!owner) {
      return 0;
    }
    const rows = this.db
      .prepare(`SELECT id FROM memories WHERE scope = 'character' AND character_id = ?`)
      .all(owner) as unknown as Array<{ id?: string }>;
    for (const row of rows) {
      if (row.id) {
        this.dropVector(row.id);
      }
    }
    const result = this.db
      .prepare(`DELETE FROM memories WHERE scope = 'character' AND character_id = ?`)
      .run(owner);
    return Number(result.changes ?? 0);
  }

  async countByCharacter(characterId: string): Promise<number> {
    const owner = characterId.trim();
    if (!owner) {
      return 0;
    }
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM memories WHERE scope = 'character' AND character_id = ?`)
      .get(owner) as { n?: number } | undefined;
    return Number(row?.n ?? 0);
  }
}
