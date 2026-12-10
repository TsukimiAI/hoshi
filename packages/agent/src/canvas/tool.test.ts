import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { migrateDb } from "../storage/db";
import { CanvasRepo } from "../storage/canvasRepo";
import { CanvasToolHost, canvasMissesQuestion, runWithCanvasTurn } from "./tool";
import { SessionRepo } from "../storage/sessionRepo";

async function makeHost(): Promise<{ host: CanvasToolHost; sessionId: string; repo: CanvasRepo }> {
  const db = new DatabaseSync(":memory:");
  migrateDb(db);
  const sessions = new SessionRepo(db);
  const session = await sessions.createSession("画布", "desk");
  const repo = new CanvasRepo(db);
  const host = new CanvasToolHost(repo, async () => null);
  host.setEnabled(true, session.id);
  return { host, sessionId: session.id, repo };
}

describe("CanvasToolHost", () => {
  it("未启用时不暴露工具", async () => {
    const { host } = await makeHost();
    host.setEnabled(false);
    expect(host.tools()).toEqual([]);
    expect(await host.execute("canvas_put", { kind: "note", title: "a", body: "b" })).toContain(
      "不可用"
    );
  });

  it("回合上下文里不受全局 setEnabled(false) 影响", async () => {
    const { host, sessionId, repo } = await makeHost();
    await runWithCanvasTurn({ sessionId, hint: "我想了解椎名真昼" }, async () => {
      host.setEnabled(false);
      expect(host.tools().some((tool) => tool.function.name === "canvas_set")).toBe(true);
      const result = await host.execute("canvas_set", {
        items: [{ kind: "note", title: "真昼", body: "轻小说女主角。" }]
      });
      expect(result).toContain("已更新画布");
      host.publish();
      expect(repo.list(sessionId)).toHaveLength(1);
    });
  });

  it("写入图表并列出变更", async () => {
    const { host } = await makeHost();
    const result = await host.execute("canvas_put", {
      kind: "chart",
      title: "天气",
      chartType: "line",
      labels: ["一", "二"],
      series: [{ name: "气温", values: [20, 22] }]
    });
    expect(result).toContain("已放到画布");
    const items = host.takeChanges();
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe("chart");
    expect(items[0].title).toBe("天气");
  });

  it("拒绝非 http 图片", async () => {
    const { host } = await makeHost();
    const result = await host.execute("canvas_put", {
      kind: "image",
      title: "图",
      url: "javascript:alert(1)"
    });
    expect(result).toContain("http");
    expect(host.takeChanges()).toHaveLength(0);
  });

  it("可用自定义 id 覆盖并删除", async () => {
    const { host } = await makeHost();
    await host.execute("canvas_put", {
      id: "weather-week",
      kind: "note",
      title: "天气",
      body: "缺数据"
    });
    expect(host.takeChanges()[0]?.id).toBe("weather-week");
    expect(await host.execute("canvas_remove", { id: "weather-week" })).toContain("已从画布移除");
    expect(await host.execute("canvas_remove", { id: "weather-week" })).toContain("没有");
  });

  it("卡片正文把字面 \\n 还原成换行", async () => {
    const { host } = await makeHost();
    await host.execute("canvas_put", {
      kind: "card",
      title: "说明",
      body: "第一行\\n第二行"
    });
    expect(host.takeChanges()[0]?.payload).toMatchObject({ body: "第一行\n第二行" });
  });

  it("拒绝待补模板卡", async () => {
    const { host } = await makeHost();
    const result = await host.execute("canvas_put", {
      kind: "card",
      title: "待补数据",
      body: "请老师补每天气温"
    });
    expect(result).toContain("拒绝");
    expect(result).toContain("待补数据");
    expect(host.takeChanges()).toHaveLength(0);
    const denied = await host.execute("canvas_put", {
      kind: "note",
      title: "星奈就绪",
      body: "星奈就绪，等你出题。"
    });
    expect(denied).toContain("拒绝");
    expect(host.takeChanges()).toHaveLength(0);
  });

  it("问句像天气时仍可落卡片，占位文案继续拒绝", async () => {
    const { host } = await makeHost();
    host.setTurnHint("我想了解一个月内上海的温度情况");
    const placed = await host.execute("canvas_set", {
      items: [
        {
          kind: "card",
          title: "上海气温",
          body: "近一周最高 26 度，最低 18 度。"
        }
      ]
    });
    expect(placed).toContain("已更新画布：1");
    const noteDenied = await host.execute("canvas_set", {
      items: [
        {
          kind: "note",
          title: "上海近一个月天气：目前能确认的范围",
          body: "待补数据：老师给我一个具体日期区间。"
        }
      ]
    });
    expect(noteDenied).toMatch(/拒绝|模板/);
  });

  it("同会话相同标题覆盖而不是再贴一张", async () => {
    const { host, sessionId, repo } = await makeHost();
    await host.execute("canvas_put", {
      kind: "chart",
      title: "上海一周天气",
      chartType: "line",
      labels: ["一"],
      series: [{ name: "最高", values: [20] }]
    });
    await host.execute("canvas_put", {
      kind: "chart",
      title: "上海 一周 天气",
      chartType: "line",
      labels: ["一", "二"],
      series: [{ name: "最高", values: [20, 22] }]
    });
    host.publish();
    expect(repo.list(sessionId)).toHaveLength(1);
    const chart = repo.list(sessionId)[0]?.payload as { labels?: string[] };
    expect(chart.labels).toEqual(["一", "二"]);
  });

  it("活板已有卡时 put 新主题被拒绝", async () => {
    const { host, sessionId, repo } = await makeHost();
    await host.execute("canvas_put", { kind: "note", title: "旧卡", body: "a" });
    host.publish();
    const denied = await host.execute("canvas_put", { kind: "note", title: "新卡", body: "b" });
    expect(denied).toContain("canvas_set");
    expect(repo.list(sessionId)).toHaveLength(1);
    const rejected = host.publish();
    expect(rejected.validationError).toContain("canvas_set");
    expect(repo.list(sessionId)[0]?.payload).toMatchObject({ body: "a" });
    const covered = await host.execute("canvas_put", { kind: "note", title: "旧卡", body: "updated" });
    expect(covered).toContain("已放到画布");
    host.publish();
    expect(repo.list(sessionId)[0]?.payload).toMatchObject({ body: "updated" });
  });

  it("换页话术禁止 insert 型 put", async () => {
    const { host } = await makeHost();
    host.setTurnHint("换成这一页");
    const denied = await host.execute("canvas_put", { kind: "note", title: "新", body: "x" });
    expect(denied).toContain("canvas_set");
  });

  it("概念问句也可以落有数字的图表", async () => {
    const { host } = await makeHost();
    host.setTurnHint("虚拟内存是什么");
    const result = await host.execute("canvas_put", {
      kind: "chart",
      title: "虚存",
      chartType: "bar",
      labels: ["a"],
      series: [{ name: "x", values: [1] }]
    });
    expect(result).toContain("已放到画布");
  });

  it("按 ids 重排 z", async () => {
    const { sessionId, repo } = await makeHost();
    const a = repo.upsert({ sessionId, kind: "note", title: "A", payload: { body: "a" } });
    const b = repo.upsert({ sessionId, kind: "note", title: "B", payload: { body: "b" } });
    const ordered = repo.reorder(sessionId, [b.id, a.id]);
    expect(ordered.map((item) => item.id)).toEqual([b.id, a.id]);
    expect(ordered[0]?.z).toBe(1);
    expect(ordered[1]?.z).toBe(2);
  });

  it("不同会话活板隔离", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const a = await sessions.createSession("A", "desk");
    const b = await sessions.createSession("B", "desk");
    const repo = new CanvasRepo(db);
    const hostA = new CanvasToolHost(repo, async () => null);
    hostA.setEnabled(true, a.id);
    await hostA.execute("canvas_put", {
      kind: "note",
      title: "仅A",
      body: "hello"
    });
    hostA.publish();
    expect(repo.list(a.id)).toHaveLength(1);
    expect(repo.list(b.id)).toHaveLength(0);
  });

  it("按回合归档快照", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const session = await sessions.createSession("画布", "desk");
    const userId = await sessions.appendMessage({
      sessionId: session.id,
      role: "user",
      content: "天气"
    });
    const repo = new CanvasRepo(db);
    repo.saveSnapshot({
      turnId: "turn-1",
      sessionId: session.id,
      userMessageId: userId as string,
      document: { version: 1, turnId: "turn-1", sessionId: session.id, items: [] }
    });
    repo.saveActivity({
      turnId: "turn-1",
      sessionId: session.id,
      userMessageId: userId as string,
      steps: [{ kind: "tool", name: "联网", detail: "已检索", elapsedMs: 12 }]
    });
    expect(repo.listSnapshots(session.id)[0]?.turnId).toBe("turn-1");
    expect(repo.listActivity(session.id)[0]?.steps[0]?.name).toBe("联网");
  });

  it("canvas_set 以提交列表为准并删掉旧卡", async () => {
    const { host, sessionId, repo } = await makeHost();
    await host.execute("canvas_put", { kind: "note", title: "旧卡", body: "gone" });
    const result = await host.execute("canvas_set", {
      items: [
        {
          kind: "table",
          title: "气温",
          columns: ["日", "高"],
          rows: [["一", "20"]]
        },
        {
          kind: "markdown",
          title: "说明",
          body: "# 标题\n- 列表"
        }
      ]
    });
    expect(result).toContain("已更新画布：2");
    host.publish();
    const items = repo.list(sessionId);
    expect(items.map((item) => item.kind).sort()).toEqual(["markdown", "table"]);
    expect(items.some((item) => item.title === "旧卡")).toBe(false);
  });

  it("canvas_set 接受 cards 别名", async () => {
    const { host, sessionId, repo } = await makeHost();
    const result = await host.execute("canvas_set", {
      cards: [
        {
          kind: "card",
          title: "今汐",
          kicker: "鸣潮",
          body: "今州令尹"
        }
      ]
    });
    expect(result).toContain("已更新画布：1");
    host.publish();
    expect(repo.list(sessionId)[0]?.title).toBe("今汐");
  });

  it("人名和标题对不上时仍保留模型交来的卡片", async () => {
    const { host, sessionId, repo } = await makeHost();
    host.setTurnHint("我想了解鸣潮的爱弥斯");
    const result = await host.execute("canvas_set", {
      items: [
        { kind: "card", title: "椎名真昼", body: "女主角" },
        { kind: "card", title: "爱弥斯", body: "电子幽灵" }
      ]
    });
    expect(result).toContain("已更新画布：2");
    host.publish();
    expect(repo.list(sessionId).map((item) => item.title)).toEqual(["椎名真昼", "爱弥斯"]);
  });

  it("可从快照恢复活板", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const session = await sessions.createSession("画布", "desk");
    const userId = await sessions.appendMessage({
      sessionId: session.id,
      role: "user",
      content: "当时"
    });
    const repo = new CanvasRepo(db);
    repo.upsert({ sessionId: session.id, kind: "note", title: "现", payload: { body: "now" } });
    repo.saveSnapshot({
      turnId: "turn-restore",
      sessionId: session.id,
      userMessageId: userId as string,
      document: {
        version: 1,
        turnId: "turn-restore",
        sessionId: session.id,
        items: [
          {
            id: "snap-a",
            kind: "card",
            title: "当时",
            payload: { body: "old" },
            x: 0,
            y: 0,
            w: 200,
            h: 100,
            z: 1,
            sourceSessionId: session.id,
            createdAt: "t",
            updatedAt: "t"
          }
        ]
      }
    });
    const items = repo.restoreFromSnapshot(session.id, "turn-restore");
    expect(items).toHaveLength(1);
    expect(items?.[0].title).toBe("当时");
  });

  it("知识卡写入 kicker，人物补肖像", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const session = await sessions.createSession("画布", "desk");
    const repo = new CanvasRepo(db);
    const host = new CanvasToolHost(repo, async (name) =>
      name === "爱因斯坦" ? "https://upload.wikimedia.org/e.jpg" : null
    );
    host.setEnabled(true, session.id);
    host.setTurnHint("爱因斯坦是谁");
    await host.execute("canvas_put", {
      kind: "card",
      title: "爱因斯坦",
      kicker: "物理学家",
      body: "相对论。",
      tags: ["物理"]
    });
    const written = host.takeChanges()[0];
    expect(written?.payload).toMatchObject({
      body: "相对论。",
      kicker: "物理学家",
      tags: ["物理"],
      portraitPending: true
    });
    expect((written?.payload as { portraitUrl?: string }).portraitUrl).toBeUndefined();
    await host.flushPortraits(session.id);
    host.publish();
    expect(repo.list(session.id)[0]?.payload).toMatchObject({
      body: "相对论。",
      kicker: "物理学家",
      portraitUrl: "https://upload.wikimedia.org/e.jpg",
      tags: ["物理"]
    });
    expect((repo.list(session.id)[0]?.payload as { portraitPending?: boolean }).portraitPending).toBeUndefined();
  });

  it("萌娘百科问法用人名去配肖像", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const session = await sessions.createSession("画布", "desk");
    const repo = new CanvasRepo(db);
    const names: string[] = [];
    const host = new CanvasToolHost(repo, async (name) => {
      names.push(name);
      return "https://img.moegirl.org.cn/m.jpg";
    });
    host.setEnabled(true, session.id);
    host.setTurnHint("我想了解椎名真昼，可以在萌娘百科");
    await host.execute("canvas_put", {
      kind: "card",
      title: "椎名真昼",
      body: "轻小说女主角。"
    });
    await host.flushPortraits(session.id);
    host.publish();
    expect(names).toEqual(["椎名真昼"]);
    expect(repo.list(session.id)[0]?.payload).toMatchObject({
      portraitUrl: "https://img.moegirl.org.cn/m.jpg"
    });
  });

  it("词条页链接不当肖像，改为查找", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const session = await sessions.createSession("画布", "desk");
    const repo = new CanvasRepo(db);
    const host = new CanvasToolHost(repo, async () => "https://storage.moegirl.org.cn/moegirl/commons/x.PNG");
    host.setEnabled(true, session.id);
    host.setTurnHint("我想了解椎名真昼");
    await host.execute("canvas_put", {
      kind: "card",
      title: "椎名真昼",
      body: "轻小说女主角。",
      portraitUrl: "https://zh.moegirl.org.cn/椎名真昼"
    });
    expect((host.takeChanges()[0]?.payload as { portraitUrl?: string }).portraitUrl).toBeUndefined();
    await host.flushPortraits(session.id);
    host.publish();
    expect(repo.list(session.id)[0]?.payload).toMatchObject({
      portraitUrl: "https://storage.moegirl.org.cn/moegirl/commons/x.PNG"
    });
  });

  it("人物图无 url 时用肖像查找", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const session = await sessions.createSession("画布", "desk");
    const repo = new CanvasRepo(db);
    const host = new CanvasToolHost(repo, async () => "https://upload.wikimedia.org/p.jpg");
    host.setEnabled(true, session.id);
    const result = await host.execute("canvas_put", { kind: "image", title: "居里夫人" });
    expect(result).toContain("已放到画布");
    expect(host.takeChanges()[0]?.payload).toMatchObject({ url: "https://upload.wikimedia.org/p.jpg" });
  });

  it("合法肖像地址同步写入，不查找", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const session = await sessions.createSession("画布", "desk");
    const repo = new CanvasRepo(db);
    const names: string[] = [];
    const host = new CanvasToolHost(repo, async (name) => {
      names.push(name);
      return "https://upload.wikimedia.org/ignored.jpg";
    });
    host.setEnabled(true, session.id);
    host.setTurnHint("爱因斯坦是谁");
    await host.execute("canvas_put", {
      kind: "card",
      title: "爱因斯坦",
      body: "相对论。",
      portraitUrl: "https://upload.wikimedia.org/e.jpg"
    });
    host.publish();
    expect(repo.list(session.id)[0]?.payload).toMatchObject({
      portraitUrl: "https://upload.wikimedia.org/e.jpg"
    });
    expect((repo.list(session.id)[0]?.payload as { portraitPending?: boolean }).portraitPending).toBeUndefined();
    await host.flushPortraits(session.id);
    expect(names).toEqual([]);
  });

  it("同一姓名只查找一次，失败后会再查", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const session = await sessions.createSession("画布", "desk");
    const repo = new CanvasRepo(db);
    const names: string[] = [];
    let failFirst = true;
    const host = new CanvasToolHost(repo, async (name) => {
      names.push(name);
      if (failFirst) {
        failFirst = false;
        return null;
      }
      return "https://upload.wikimedia.org/e.jpg";
    });
    host.setEnabled(true, session.id);
    host.setTurnHint("爱因斯坦是谁");
    await host.execute("canvas_put", {
      kind: "card",
      title: "爱因斯坦",
      body: "第一遍。"
    });
    await host.flushPortraits(session.id);
    host.publish();
    expect((repo.list(session.id)[0]?.payload as { portraitUrl?: string }).portraitUrl).toBeUndefined();
    await host.execute("canvas_put", {
      kind: "card",
      title: "爱因斯坦",
      body: "第二遍。"
    });
    await host.flushPortraits(session.id);
    host.publish();
    expect(names).toEqual(["爱因斯坦", "爱因斯坦"]);
    expect(repo.list(session.id)[0]?.payload).toMatchObject({
      body: "第二遍。",
      portraitUrl: "https://upload.wikimedia.org/e.jpg"
    });
    await host.execute("canvas_put", {
      kind: "card",
      title: "爱因斯坦",
      body: "第三遍。"
    });
    await host.flushPortraits(session.id);
    host.publish();
    expect(names).toEqual(["爱因斯坦", "爱因斯坦"]);
    expect(repo.list(session.id)[0]?.payload).toMatchObject({
      body: "第三遍。",
      portraitUrl: "https://upload.wikimedia.org/e.jpg"
    });
  });

  it("人物图查找失败则不写库", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const session = await sessions.createSession("画布", "desk");
    const repo = new CanvasRepo(db);
    const host = new CanvasToolHost(repo, async () => null);
    host.setEnabled(true, session.id);
    const result = await host.execute("canvas_put", { kind: "image", title: "居里夫人" });
    expect(result).toContain("图片需要");
    expect(repo.list(session.id)).toHaveLength(0);
  });

  it("人物对照卡按短标题配肖像", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const session = await sessions.createSession("画布", "desk");
    const repo = new CanvasRepo(db);
    const names: string[] = [];
    const host = new CanvasToolHost(repo, async (name) => {
      names.push(name);
      return `https://upload.wikimedia.org/${encodeURIComponent(name)}.jpg`;
    });
    host.setEnabled(true, session.id);
    host.setTurnHint("分析邻家天使的椎名真昼和白圣女中的塞西莉亚的异同");
    await host.execute("canvas_set", {
      items: [
        { kind: "card", title: "椎名真昼", kicker: "角色", body: "A。" },
        { kind: "card", title: "塞西莉亚", kicker: "角色", body: "B。" },
        {
          kind: "markdown",
          title: "异同与萌点",
          body: "都认真，真昼偏生活，塞西莉亚偏圣洁。"
        }
      ]
    });
    await host.flushPortraits(session.id);
    host.publish();
    expect(names).toEqual(["邻家天使 椎名真昼", "白圣女 塞西莉亚"]);
    expect((repo.list(session.id)[0]?.payload as { portraitUrl?: string }).portraitUrl).toContain("upload.wikimedia.org");
  });

  it("对照题两张人物卡可以落盘", async () => {
    const { host, repo, sessionId } = await makeHost();
    host.setTurnHint("分析椎名真昼和塞西莉亚的异同");
    const result = await host.execute("canvas_set", {
      items: [
        { kind: "card", title: "椎名真昼", body: "邻家天使的女主角，擅长料理。" },
        { kind: "card", title: "塞西莉亚", body: "白圣女，认真圣洁。" }
      ]
    });
    expect(result).toContain("已更新画布：2");
    host.publish();
    expect(repo.list(sessionId).map((item) => item.title)).toEqual(["椎名真昼", "塞西莉亚"]);
  });

  it("影视图书卡按作品名配图", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const session = await sessions.createSession("画布", "desk");
    const repo = new CanvasRepo(db);
    const names: string[] = [];
    const host = new CanvasToolHost(repo, async (name) => {
      names.push(name);
      return "https://upload.wikimedia.org/cover.jpg";
    });
    host.setEnabled(true, session.id);
    host.setTurnHint("孤独摇滚这部番怎么样");
    await host.execute("canvas_put", {
      kind: "card",
      title: "孤独摇滚",
      kicker: "动画",
      body: "乐队题材。"
    });
    await host.flushPortraits(session.id);
    host.publish();
    expect(names).toEqual(["孤独摇滚"]);
    expect(repo.list(session.id)[0]?.payload).toMatchObject({
      portraitUrl: "https://upload.wikimedia.org/cover.jpg"
    });
  });

  it("作品名括号标题会查图，找不到则去掉占位", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const session = await sessions.createSession("画布", "desk");
    const repo = new CanvasRepo(db);
    const names: string[] = [];
    const host = new CanvasToolHost(repo, async (name) => {
      names.push(name);
      return null;
    });
    host.setEnabled(true, session.id);
    host.setTurnHint("收集一下鸣潮3.7版本情报信息");
    await host.execute("canvas_set", {
      items: [
        {
          kind: "card",
          title: "心（鸣潮）",
          kicker: "Ver.3.7 登场的新五星共鸣者",
          body: "新五星共鸣者。"
        }
      ]
    });
    expect(host.takeChanges()[0]?.payload).toMatchObject({ portraitPending: true });
    await host.flushPortraits(session.id);
    host.publish();
    expect(names).toEqual(["鸣潮 心"]);
    expect((repo.list(session.id)[0]?.payload as { portraitPending?: boolean }).portraitPending).toBeUndefined();
    expect((repo.list(session.id)[0]?.payload as { portraitUrl?: string }).portraitUrl).toBeUndefined();
  });

  it("欢迎语不算回答了问题", () => {
    const hint = "市面上已有的，落地的创意工坊中，ui/皮肤由用户更改是怎么设计的";
    const pitch =
      "星奈就绪\n白板还没内容，等你给题目。\n我能直接上板的四类东西：概念/定义 → 知识卡，人物对照用 markdown，数字用柱状图。";
    expect(canvasMissesQuestion(hint, [pitch])).toBe(true);
    expect(canvasMissesQuestion(hint, ["创意工坊\n皮肤由用户改的工坊，一般做成可替换的主题槽。"])).toBe(false);
    expect(canvasMissesQuestion("你好", [pitch])).toBe(false);
  });

  it("问具体题目时拒绝把欢迎卡写上活板", async () => {
    const { host, sessionId, repo } = await makeHost();
    host.setTurnHint("市面上已有的，落地的创意工坊中，ui/皮肤由用户更改是怎么设计的");
    const result = await host.execute("canvas_set", {
      items: [
        {
          kind: "note",
          title: "星奈就绪",
          body: "白板还没内容，等你给题目。\n我能直接上板的四类东西：概念/定义 → 知识卡，人物对照用 markdown，数字用柱状图。"
        }
      ]
    });
    expect(result).toContain("拒绝");
    expect(repo.list(sessionId)).toHaveLength(0);
  });

  it("同一轮先写成后失败时不发布草稿", async () => {
    const { host, sessionId, repo } = await makeHost();
    await host.execute("canvas_put", { kind: "note", title: "草稿", body: "还没发布" });
    await host.execute("canvas_set", {
      items: [{ kind: "chart", title: "坏图", chartType: "line" }]
    });
    const failed = host.publish();
    expect(failed.validationError).toContain("坏图");
    expect(repo.list(sessionId)).toHaveLength(0);
  });

  it("缺 labels 的图表整页不写入", async () => {
    const { host, sessionId, repo } = await makeHost();
    await host.execute("canvas_put", { kind: "note", title: "旧", body: "留着" });
    host.publish();
    const result = await host.execute("canvas_set", {
      items: [
        {
          kind: "chart",
          title: "上海气温",
          chartType: "line",
          series: [{ name: "最高", values: [20, 22] }]
        }
      ]
    });
    expect(result).toContain("上海气温");
    expect(result).toContain("labels");
    const failed = host.publish();
    expect(failed.validationError).toContain("labels");
    expect(failed.items[0]?.title).toBe("上海气温");
    expect(repo.list(sessionId)).toHaveLength(1);
    expect(repo.list(sessionId)[0]?.title).toBe("旧");
  });

  it("只有 columns 没有行的表拒绝", async () => {
    const { host, sessionId, repo } = await makeHost();
    const result = await host.execute("canvas_set", {
      items: [{ kind: "table", title: "气温表", columns: ["日", "高"], rows: [] }]
    });
    expect(result).toContain("气温表");
    expect(result).toContain("rows");
    expect(repo.list(sessionId)).toHaveLength(0);
  });

  it("整页里一张坏卡导致一张都不写", async () => {
    const { host, sessionId, repo } = await makeHost();
    const result = await host.execute("canvas_set", {
      items: [
        { kind: "card", title: "说明", body: "这是一段可读的说明文字。" },
        { kind: "chart", title: "气温", chartType: "line", labels: ["一"] }
      ]
    });
    expect(result).toContain("气温");
    expect(result).toContain("series");
    expect(repo.list(sessionId)).toHaveLength(0);
    expect(host.takeChanges()).toHaveLength(0);
  });

  it("写库成功后清掉本回合校验错误", async () => {
    const { host } = await makeHost();
    await host.execute("canvas_set", {
      items: [{ kind: "chart", title: "坏图", chartType: "line" }]
    });
    await host.execute("canvas_set", {
      items: [{ kind: "note", title: "好卡", body: "正文。" }]
    });
    expect(host.takeValidationError()).toBeUndefined();
  });

  it("没交页时没有 validationError", async () => {
    const { host } = await makeHost();
    expect(host.takeValidationError()).toBeUndefined();
  });

  it("失败快照不能恢复成当前活板", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const session = await sessions.createSession("画布", "desk");
    const userId = await sessions.appendMessage({
      sessionId: session.id,
      role: "user",
      content: "天气"
    });
    const repo = new CanvasRepo(db);
    repo.upsert({ sessionId: session.id, kind: "note", title: "现", payload: { body: "now" } });
    repo.saveSnapshot({
      turnId: "turn-fail",
      sessionId: session.id,
      userMessageId: userId as string,
      document: {
        version: 1,
        turnId: "turn-fail",
        sessionId: session.id,
        items: [],
        validationError: "「气温」series 为空"
      }
    });
    expect(repo.restoreFromSnapshot(session.id, "turn-fail")).toBeNull();
    expect(repo.list(session.id)[0]?.title).toBe("现");
  });

  it("人物问句可以落成图表，也可以落成卡片", async () => {
    const { host, sessionId } = await makeHost();
    const chart = await runWithCanvasTurn({ sessionId, hint: "爱因斯坦是谁", portraits: false }, () =>
      host.execute("canvas_set", {
        items: [
          {
            kind: "chart",
            title: "引用次数",
            chartType: "line",
            labels: ["一", "二"],
            series: [{ name: "最高", values: [20, 22] }]
          }
        ]
      })
    );
    expect(chart).toContain("已更新画布：1");
    const card = await runWithCanvasTurn({ sessionId, hint: "爱因斯坦是谁", portraits: false }, () =>
      host.execute("canvas_set", {
        items: [{ kind: "card", title: "爱因斯坦", kicker: "物理学家", body: "相对论。" }]
      })
    );
    expect(card).toContain("已更新画布：1");
  });

  it("人名对不上标题时不整页丢卡", async () => {
    const { host, sessionId, repo } = await makeHost();
    host.setTurnHint("我想了解椎名真昼");
    const result = await host.execute("canvas_set", {
      items: [
        { kind: "note", title: "甲", body: "一" },
        { kind: "note", title: "乙", body: "二" }
      ]
    });
    expect(result).toContain("已更新画布：2");
    host.publish();
    expect(repo.list(sessionId).map((item) => item.title)).toEqual(["甲", "乙"]);
  });

  it("角色卡会去查公开配图", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const session = await sessions.createSession("画布", "desk");
    const repo = new CanvasRepo(db);
    const names: string[] = [];
    const host = new CanvasToolHost(repo, async (name) => {
      names.push(name);
      return "https://img.moegirl.org.cn/a.jpg";
    });
    host.setEnabled(true, session.id);
    await runWithCanvasTurn({ sessionId: session.id, hint: "椎名真昼的人设" }, () =>
      host.execute("canvas_set", {
        items: [
          {
            kind: "card",
            title: "椎名真昼",
            kicker: "女主角",
            tags: ["轻小说"],
            body: "料理全能。"
          }
        ]
      })
    );
    await host.flushPortraits(session.id);
    host.publish();
    expect(names).toEqual(["椎名真昼"]);
    expect((repo.list(session.id)[0]?.payload as { portraitUrl?: string }).portraitUrl).toBe(
      "https://img.moegirl.org.cn/a.jpg"
    );
  });

  it("概念题不查肖像", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const sessions = new SessionRepo(db);
    const session = await sessions.createSession("画布", "desk");
    const repo = new CanvasRepo(db);
    const names: string[] = [];
    const host = new CanvasToolHost(repo, async (name) => {
      names.push(name);
      return "https://upload.wikimedia.org/a.jpg";
    });
    host.setEnabled(true, session.id);
    await runWithCanvasTurn({ sessionId: session.id, hint: "爱因斯坦是谁", portraits: false }, () =>
      host.execute("canvas_put", { kind: "card", title: "爱因斯坦", kicker: "物理学家", body: "相对论。" })
    );
    await host.flushPortraits(session.id);
    host.publish();
    expect(names).toEqual([]);
    expect((repo.list(session.id)[0]?.payload as { portraitPending?: boolean }).portraitPending).toBeUndefined();
  });

  it("对照只交一张卡也能留下", async () => {
    const { host } = await makeHost();
    host.setTurnHint("分析椎名真昼和塞西莉亚的异同");
    const result = await host.execute("canvas_set", {
      items: [{ kind: "card", title: "椎名真昼", body: "擅长料理。" }]
    });
    expect(result).toContain("已更新画布：1");
  });

  it("空图表仍然拒绝", async () => {
    const { host, sessionId } = await makeHost();
    const result = await runWithCanvasTurn({ sessionId, hint: "上海天气" }, () =>
      host.execute("canvas_set", {
        items: [
          {
            kind: "chart",
            title: "气温",
            chartType: "line",
            labels: ["一"],
            series: []
          }
        ]
      })
    );
    expect(result).toMatch(/series|拒绝|空/);
  });
});
