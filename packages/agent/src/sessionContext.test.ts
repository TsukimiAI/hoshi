import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import type { ChatSettings } from "@hoshi/shared";
import type { OpenAiCompatClient } from "./llm/openai";
import { buildSessionContext, compactSessionNow } from "./sessionContext";
import { migrateDb } from "./storage/db";
import { SessionRepo } from "./storage/sessionRepo";

const chat: ChatSettings = {
  contextBudget: 8000,
  compactTriggerToken: 1,
  compactTriggerMsgCount: 2,
  compactKeepRecent: 1,
  referenceSites: "",
  memoryAutoWrite: false,
  deepseekApiKey: "",
  searchBaseUrl: "",
  searchModel: ""
};

describe("buildSessionContext", () => {
  it("压缩和提示都跳过看屏消息", async () => {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const repo = new SessionRepo(db);
    const session = await repo.createSession();
    await repo.appendMessage({ sessionId: session.id, role: "user", content: "第一句普通的" });
    await repo.appendMessage({
      sessionId: session.id,
      role: "assistant",
      content: "老师在看烤肉视频",
      intervalId: "iv-1"
    });
    await repo.appendMessage({ sessionId: session.id, role: "user", content: "第二句普通的" });
    const llm = {
      async completeChat() {
        return { content: "摘要只该有普通对话" };
      }
    };
    const context = await buildSessionContext(repo, session.id, chat, llm as unknown as OpenAiCompatClient);
    const blob = JSON.stringify(context.history);
    expect(blob).not.toContain("烤肉");
    expect(blob).toContain("第二句普通的");
    const left = await repo.listMessages(session.id);
    expect(left.some((item) => item.intervalId === "iv-1" && item.content.includes("烤肉"))).toBe(true);
  });
});

describe("compactSessionNow", () => {
  async function setup(messages: Array<{ role: "user" | "assistant"; content: string }>) {
    const db = new DatabaseSync(":memory:");
    migrateDb(db);
    const repo = new SessionRepo(db);
    const session = await repo.createSession();
    for (const message of messages) {
      await repo.appendMessage({ sessionId: session.id, role: message.role, content: message.content });
    }
    const llm = {
      async completeChat() {
        return { content: "手动压缩摘要" };
      }
    };
    return { repo, session, llm: llm as unknown as OpenAiCompatClient };
  }

  it("不看阈值，直接把早期消息压进摘要", async () => {
    const { repo, session, llm } = await setup([
      { role: "user", content: "第一句" },
      { role: "assistant", content: "第二句" },
      { role: "user", content: "第三句" }
    ]);
    const result = await compactSessionNow(repo, llm, session.id, { ...chat, compactTriggerMsgCount: 999 });
    expect(result.ok).toBe(true);
    expect(result.beforeCount).toBe(3);
    expect(result.afterCount).toBe(1);
    const stored = await repo.getSession(session.id);
    expect(stored?.summaryText).toBe("手动压缩摘要");
    const left = await repo.listMessages(session.id);
    expect(left.map((item) => item.content)).toEqual(["第三句"]);
  });

  it("消息不多时不动", async () => {
    const { repo, session, llm } = await setup([{ role: "user", content: "只有一句" }]);
    const result = await compactSessionNow(repo, llm, session.id, chat);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("too_short");
  });

  it("会话不存在", async () => {
    const { repo, llm } = await setup([]);
    const result = await compactSessionNow(repo, llm, "00000000-0000-0000-0000-000000000000", chat);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("session_not_found");
  });
});
