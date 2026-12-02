import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import type { MemoryKind } from "@hoshi/shared";
import { migrateDb } from "./db";
import { MEMORY_TABLE_MAX, MemoryRepo } from "./memoryRepo";

function makeRepo(): { db: DatabaseSync; repo: MemoryRepo } {
  const db = new DatabaseSync(":memory:", { allowExtension: true });
  migrateDb(db);
  return { db, repo: new MemoryRepo(db) };
}

describe("MemoryRepo meta（摘录来源）", () => {
  it("带 meta 插入后可读回摘录来源", async () => {
    const { db, repo } = makeRepo();
    const item = await repo.insert("银杏是一种古老的孑遗植物。", null, "other", "植物百科", {
      source: "knowledge",
      chunkId: "chunk-1",
      documentId: "doc-1",
      documentTitle: "植物百科",
      collectionId: "col-1"
    });
    expect(item.meta?.source).toBe("knowledge");
    expect(item.meta?.documentTitle).toBe("植物百科");
    expect(item.meta?.chunkId).toBe("chunk-1");

    const listed = await repo.listActive();
    expect(listed[0]?.meta?.source).toBe("knowledge");
    expect(listed[0]?.meta?.documentTitle).toBe("植物百科");
    db.close();
  });

  it("不带 meta 的普通记忆 meta 为 null", async () => {
    const { db, repo } = makeRepo();
    const item = await repo.insert("用户喜欢喝咖啡。", null, "preference");
    expect(item.meta).toBeNull();
    db.close();
  });
});

describe("MemoryRepo importance", () => {
  it("按 kind 给默认重要度", async () => {
    const { db, repo } = makeRepo();
    expect((await repo.insert("老师希望被叫做韩", null, "identity", "name")).importance).toBe(1);
    expect((await repo.insert("老师平时喜欢喝红茶", null, "preference", "drink")).importance).toBe(0.5);
    expect((await repo.insert("老师随手记一句", null, "other")).importance).toBe(0);
    db.close();
  });

  it("显式值落库，更新不改旧值", async () => {
    const { db, repo } = makeRepo();
    const item = await repo.insert("老师以前爱喝红茶", null, "preference", "drink", null, 1);
    expect(item.importance).toBe(1);
    const updated = await repo.updateText(item.id, "老师现在爱喝绿茶", { topic: "drink" });
    expect(updated?.importance).toBe(1);
    const bumped = await repo.updateText(item.id, "老师现在爱喝绿茶", { importance: 0.5 });
    expect(bumped?.importance).toBe(0.5);
    db.close();
  });

  it("旧库升级后现有记忆为 0", async () => {
    const db = new DatabaseSync(":memory:", { allowExtension: true });
    db.exec(`
      CREATE TABLE memories (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'other',
        topic TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        superseded_by TEXT,
        source_session_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        acked_at TEXT
      )
    `);
    db.prepare(
      `INSERT INTO memories (id, text, kind, created_at, updated_at) VALUES (?, ?, 'preference', ?, ?)`
    ).run("old", "老师平时喜欢喝红茶", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
    migrateDb(db);
    const repo = new MemoryRepo(db);
    expect((await repo.get("old"))?.importance).toBe(0);
    db.close();
  });
});

describe("MemoryRepo scope", () => {
  it("user 层跨角色可见，character 层只看自己，按角色删除只清本层", async () => {
    const { db } = makeRepo();
    let active = "hoshina";
    const repo = new MemoryRepo(db, undefined, () => active);
    const shared = await repo.insert("老师喜欢红茶", null, "preference", "drink", null, undefined, "user");
    const own = await repo.insert("答应老师周末去公园", null, "other");
    expect(shared.scope).toBe("user");
    expect(own.scope).toBe("character");

    active = "other";
    expect((await repo.listActive()).map((item) => item.text)).toEqual(["老师喜欢红茶"]);
    expect(await repo.get(own.id)).toBeNull();
    expect(await repo.deleteByCharacter("hoshina")).toBe(1);
    expect((await repo.listActive()).map((item) => item.text)).toEqual(["老师喜欢红茶"]);
    db.close();
  });
});

describe("MemoryRepo evictIfNeeded", () => {
  async function seed(
    repo: MemoryRepo,
    n: number,
    kind: MemoryKind,
    prefix: string
  ): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < n; i += 1) {
      const item = await repo.insert(`${prefix}${String(i).padStart(3, "0")}老师周末经常加班`, null, kind);
      ids.push(item.id);
    }
    return ids;
  }

  function stamp(db: DatabaseSync, id: string, updatedAt: string): void {
    db.prepare(`UPDATE memories SET updated_at = ? WHERE id = ?`).run(updatedAt, id);
  }

  it("满员先硬删未确认 habit，留下身份和偏好", async () => {
    const { db, repo } = makeRepo();
    const habits = await seed(repo, MEMORY_TABLE_MAX - 2, "habit", "h");
    const identity = await repo.insert("老师希望被叫做韩", null, "identity", "name");
    const preference = await repo.insert("老师平时喜欢喝红茶", null, "preference", "drink");
    stamp(db, habits[0], "2020-01-01T00:00:00.000Z");
    expect(await repo.count()).toBe(MEMORY_TABLE_MAX);

    await repo.insert("老师晚上才开始写代码", null, "habit");
    expect(await repo.get(habits[0])).toBeNull();
    expect(await repo.get(identity.id)).not.toBeNull();
    expect(await repo.get(preference.id)).not.toBeNull();
    expect(await repo.count()).toBe(MEMORY_TABLE_MAX);
    db.close();
  });

  it("未确认 habit 先于更旧的已确认 habit 删除", async () => {
    const { db, repo } = makeRepo();
    const acked = await repo.insert("老师周末经常加班写代码", null, "habit");
    const unacked = await repo.insert("老师晚上才开始写代码", null, "habit");
    await repo.markAcked([acked.id]);
    stamp(db, acked.id, "2019-01-01T00:00:00.000Z");
    stamp(db, unacked.id, "2026-01-01T00:00:00.000Z");
    await seed(repo, MEMORY_TABLE_MAX - 2, "other", "o");
    expect(await repo.count()).toBe(MEMORY_TABLE_MAX);

    await repo.insert("老师习惯午休", null, "habit");
    expect(await repo.get(unacked.id)).toBeNull();
    expect(await repo.get(acked.id)).not.toBeNull();
    db.close();
  });

  it("全是身份时满员不删", async () => {
    const { db, repo } = makeRepo();
    const ids = await seed(repo, MEMORY_TABLE_MAX, "identity", "id");
    await repo.insert("老师希望被叫做小韩", null, "identity", "name");
    expect(await repo.count()).toBe(MEMORY_TABLE_MAX + 1);
    expect(await repo.get(ids[0])).not.toBeNull();
    db.close();
  });
});
