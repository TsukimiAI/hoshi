import { describe, expect, it } from "vitest";
import type { MemoryItem } from "@hoshi/shared";
import { inferTopic, planMemoryWrites } from "./apply";
import { defaultImportance } from "./score";

function mem(partial: Partial<MemoryItem> & Pick<MemoryItem, "id" | "text" | "kind">): MemoryItem {
  return {
    topic: "",
    status: "active",
    sourceSessionId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ackedAt: null,
    importance: defaultImportance(partial.kind),
    scope: "user",
    ...partial
  };
}

describe("inferTopic", () => {
  it("研究生进 job", () => {
    expect(inferTopic("老师是研究生")).toBe("job");
    expect(inferTopic("老师目前是研究生")).toBe("job");
    expect(inferTopic("老师是学生会成员")).not.toBe("job");
    expect(inferTopic("老师名叫韩")).toBe("name");
  });
});

describe("planMemoryWrites", () => {
  it("retract 作废重叠旧条", () => {
    expect(
      planMemoryWrites(
        [{ action: "retract", kind: "preference", topic: "", text: "老师平时喜欢喝红茶" }],
        [mem({ id: "a", kind: "preference", text: "老师平时喜欢喝红茶。" })]
      )
    ).toEqual([{ type: "supersede", id: "a" }]);
  });

  it("短句不吞更长的偏好", () => {
    expect(
      planMemoryWrites(
        [{ action: "upsert", kind: "preference", topic: "", text: "老师喜欢红茶" }],
        [mem({ id: "a", kind: "preference", text: "老师平时喜欢喝红茶，而且只喝正山小种" })]
      )
    ).toEqual([{ type: "insert", scope: "user", text: "老师喜欢红茶", kind: "preference", topic: "drink" }]);
  });

  it("同 kind 互含则就地更新", () => {
    expect(
      planMemoryWrites(
        [{ action: "upsert", kind: "preference", topic: "", text: "老师现在改喝绿茶了" }],
        [mem({ id: "a", kind: "preference", text: "老师现在改喝绿茶" })]
      )
    ).toEqual([{ type: "update", id: "a", text: "老师现在改喝绿茶了", topic: "drink" }]);
  });

  it("无重叠则插入，空 topic 才推断", () => {
    expect(
      planMemoryWrites(
        [{ action: "upsert", kind: "identity", topic: "", text: "老师希望被叫做小韩" }],
        [mem({ id: "a", kind: "habit", text: "老师周末经常加班写代码" })]
      )
    ).toEqual([{ type: "insert", scope: "user", text: "老师希望被叫做小韩", kind: "identity", topic: "name" }]);
  });

  it("点名 id 才改口，同 topic 可并存", () => {
    expect(
      planMemoryWrites(
        [{ action: "upsert", kind: "preference", topic: "drink", text: "老师现在不喝红茶了", id: "a" }],
        [mem({ id: "a", kind: "preference", topic: "drink", text: "老师平时喜欢喝红茶" })]
      )
    ).toEqual([{ type: "update", id: "a", text: "老师现在不喝红茶了", topic: "drink" }]);
    expect(
      planMemoryWrites(
        [{ action: "upsert", kind: "preference", topic: "drink", text: "老师现在喜欢喝红茶" }],
        [mem({ id: "a", kind: "preference", topic: "drink", text: "老师平时不喝咖啡" })]
      )
    ).toEqual([{ type: "insert", scope: "user", text: "老师现在喜欢喝红茶", kind: "preference", topic: "drink" }]);
    expect(
      planMemoryWrites(
        [{ action: "upsert", kind: "preference", topic: "drink", text: "老师现在不喝红茶了" }],
        [mem({ id: "a", kind: "preference", topic: "drink", text: "老师平时喜欢喝红茶" })]
      )
    ).toEqual([{ type: "update", id: "a", text: "老师现在不喝红茶了", topic: "drink" }]);
    expect(
      planMemoryWrites(
        [{ action: "upsert", kind: "preference", topic: "drink", text: "老师现在改喝绿茶了" }],
        [mem({ id: "a", kind: "preference", topic: "drink", text: "老师平时喜欢喝红茶" })]
      )
    ).toEqual([{ type: "insert", scope: "user", text: "老师现在改喝绿茶了", kind: "preference", topic: "drink" }]);
    expect(
      planMemoryWrites(
        [{ action: "upsert", kind: "habit", topic: "schedule", text: "老师周末经常休息" }],
        [mem({ id: "a", kind: "habit", topic: "schedule", text: "老师周末经常加班写代码" })]
      )
    ).toEqual([{ type: "insert", scope: "user", text: "老师周末经常休息", kind: "habit", topic: "schedule" }]);
  });

  it("近重复向量覆盖，不点名 id", () => {
    expect(
      planMemoryWrites(
        [{ action: "upsert", kind: "preference", topic: "drink", text: "老师现在改喝绿茶了" }],
        [mem({ id: "a", kind: "preference", topic: "drink", text: "老师平时喜欢喝绿茶" })],
        new Map([["老师现在改喝绿茶了", [{ id: "a", score: 0.92 }]]])
      )
    ).toEqual([{ type: "update", id: "a", text: "老师现在改喝绿茶了", topic: "drink" }]);
  });

  it("模型给的 topic 不被词表覆盖", () => {
    expect(
      planMemoryWrites(
        [{ action: "upsert", kind: "identity", topic: "student", text: "老师目前是研究生。" }],
        []
      )
    ).toEqual([{ type: "insert", scope: "user", text: "老师目前是研究生。", kind: "identity", topic: "student" }]);
    expect(
      planMemoryWrites(
        [{ action: "upsert", kind: "habit", topic: "", text: "老师习惯晚上写代码" }],
        []
      )
    ).toEqual([{ type: "insert", scope: "user", text: "老师习惯晚上写代码", kind: "habit", topic: "schedule" }]);
  });
});

describe("同批改写", () => {
  it("同批新增再改口只留一条 insert", () => {
    expect(
      planMemoryWrites(
        [
          { action: "upsert", kind: "preference", topic: "drink", text: "老师喜欢喝红茶" },
          { action: "upsert", kind: "preference", topic: "drink", text: "老师现在不喝红茶了，改喝绿茶" }
        ],
        []
      )
    ).toEqual([
      { type: "insert", scope: "user", text: "老师现在不喝红茶了，改喝绿茶", kind: "preference", topic: "drink" }
    ]);
  });

  it("同批新增再撤回时不再写库", () => {
    expect(
      planMemoryWrites(
        [
          { action: "upsert", kind: "agreement", topic: "", text: "老师答应周末一起看电影" },
          { action: "retract", kind: "agreement", topic: "", text: "老师答应周末一起看电影" }
        ],
        []
      )
    ).toEqual([]);
  });

  it("撤回不跨层删共享事实", () => {
    expect(
      planMemoryWrites(
        [{ action: "retract", kind: "agreement", topic: "", text: "老师喜欢喝红茶", scope: "character" }],
        [mem({ id: "a", kind: "preference", text: "老师喜欢喝红茶" })]
      )
    ).toEqual([]);
  });
});
