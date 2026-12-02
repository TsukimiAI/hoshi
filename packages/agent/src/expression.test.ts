import { describe, expect, it, vi } from "vitest";
import { DEFAULT_HOSHI_SETTINGS, type HoshiSettings } from "@hoshi/shared";
import {
  ExpressionService,
  acceptableExpression,
  buildExpressionMessages,
  cleanExpression
} from "./expression";
import type { PersonaConfig } from "./persona";

const persona = { systemPrompt: "性格：温和" } as PersonaConfig;

function settingsWith(overrides: Partial<HoshiSettings["expression"]>): HoshiSettings {
  return {
    ...DEFAULT_HOSHI_SETTINGS,
    expression: { ...DEFAULT_HOSHI_SETTINGS.expression, ...overrides }
  };
}

describe("buildExpressionMessages", () => {
  it("带上人设与只改措辞的约束", () => {
    const messages = buildExpressionMessages(persona, "今天有点冷。");
    expect(messages[0].role).toBe("system");
    expect(String(messages[0].content)).toContain("只改措辞");
    expect(String(messages[1].content)).toContain("性格：温和");
    expect(messages.at(-1)).toEqual({ role: "user", content: "今天有点冷。" });
  });

  it("没有人设时不塞空 system", () => {
    const messages = buildExpressionMessages({ systemPrompt: "" } as PersonaConfig, "嗯。");
    expect(messages).toHaveLength(2);
  });
});

describe("cleanExpression", () => {
  it("去掉代码块与成对引号", () => {
    expect(cleanExpression("```text\n好的。\n```")).toBe("好的。");
    expect(cleanExpression("「好的。」")).toBe("好的。");
    expect(cleanExpression("  \n好的。 \n")).toBe("好的。");
  });
});

describe("acceptableExpression", () => {
  it("接受等长改写", () => {
    expect(acceptableExpression("今天有点冷。", "今天有点冷呢。")).toBe(true);
  });

  it("拒绝空结果", () => {
    expect(acceptableExpression("今天有点冷。", "   ")).toBe(false);
  });

  it("拒绝注水", () => {
    const draft = "明天十点开会。";
    expect(acceptableExpression(draft, "明天十点开会，记得带上所有材料再提前十五分钟到会议室门口等我一起进去。")).toBe(
      false
    );
  });

  it("拒绝丢掉数字与英文标识", () => {
    expect(acceptableExpression("十点联系 alice 拿 report.pdf。", "晚点联系她拿文件。")).toBe(false);
    expect(acceptableExpression("十点联系 alice 拿 report.pdf。", "十点联系 alice 拿 report.pdf 哦。")).toBe(true);
  });
});

describe("ExpressionService", () => {
  it("开关关闭或模型名为空时不可用，也不发请求", async () => {
    const completeChat = vi.fn();
    const off = new ExpressionService({
      llm: { completeChat } as never,
      getSettings: () => settingsWith({ enabled: false, model: "rp" }),
      getPersona: () => persona
    });
    const blank = new ExpressionService({
      llm: { completeChat } as never,
      getSettings: () => settingsWith({ enabled: true, model: "" }),
      getPersona: () => persona
    });
    expect(off.available()).toBe(false);
    expect(blank.available()).toBe(false);
    await expect(off.rewrite("今天有点冷。")).resolves.toBeNull();
    await expect(blank.rewrite("今天有点冷。")).resolves.toBeNull();
    expect(completeChat).not.toHaveBeenCalled();
  });

  it("baseUrl 与 apiKey 留空沿用对话配置", async () => {
    const completeChat = vi.fn().mockResolvedValue({ content: "今天有点冷呢。", toolCalls: [] });
    const base = settingsWith({ enabled: true, model: "rp", baseUrl: "", apiKey: "" });
    const merged: HoshiSettings = {
      ...base,
      model: { ...base.model, baseUrl: "https://api.example.com/v1", apiKey: "sk-main" }
    };
    const service = new ExpressionService({
      llm: { completeChat } as never,
      getSettings: () => merged,
      getPersona: () => persona
    });
    expect(service.resolve()).toEqual({
      model: "rp",
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-main"
    });
    await service.rewrite("今天有点冷。");
    expect(completeChat).toHaveBeenCalledTimes(1);
    expect(completeChat.mock.calls[0][2]).toMatchObject({
      model: "rp",
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-main",
      purpose: "expression",
      enableSearch: false
    });
  });

  it("改写失败或不达标时返回 null 交给调用方回落", async () => {
    const failing = new ExpressionService({
      llm: { completeChat: vi.fn().mockRejectedValue(new Error("boom")) } as never,
      getSettings: () => settingsWith({ enabled: true, model: "rp" }),
      getPersona: () => persona
    });
    const padded = new ExpressionService({
      llm: { completeChat: vi.fn().mockResolvedValue({ content: "", toolCalls: [] }) } as never,
      getSettings: () => settingsWith({ enabled: true, model: "rp" }),
      getPersona: () => persona
    });
    await expect(failing.rewrite("今天有点冷。")).resolves.toBeNull();
    await expect(padded.rewrite("今天有点冷。")).resolves.toBeNull();
  });
});
