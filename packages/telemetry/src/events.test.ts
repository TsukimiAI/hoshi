import { describe, expect, it } from "vitest";
import { classifyLlmError, clipText, fitModelArgs, fitReplay, formatError, scrubStack } from "./events";

describe("telemetry", () => {
  it("去掉崩溃栈里的用户目录", () => {
    const stack = "Error: boom\n    at main (/Users/hanami/WebstormProjects/hoshi/apps/desktop/src/main/index.ts:10:1)";
    const scrubbed = scrubStack(stack);
    expect(scrubbed).not.toContain("/Users/hanami");
    expect(scrubbed).toContain("index.ts");
  });

  it("场景文本按字数截断并去掉密钥", () => {
    const text = `sk-abcdefghijklmnopqrstuvwxyz ${"啊".repeat(600)}`;
    const clipped = clipText(text, 500);
    expect(clipped.startsWith("[secret]")).toBe(true);
    expect(clipped.length).toBeLessThanOrEqual(500);
  });

  it("回放超长时留下系统提示开头和最后一轮", () => {
    const messages = [
      { role: "system", content: "人设".repeat(4000) },
      { role: "user", content: "旧问题".repeat(4000) },
      { role: "assistant", content: "旧回答".repeat(4000) },
      { role: "user", content: "最新问题" },
      { role: "assistant", content: "最新回答" }
    ];
    const fitted = fitReplay(messages, "收尾");
    expect(Buffer.byteLength(JSON.stringify(fitted), "utf8")).toBeLessThanOrEqual(32 * 1024);
    expect(fitted.messages[0]?.role).toBe("system");
    expect(fitted.messages.some((message) => message.content.includes("最新问题"))).toBe(true);
    expect(fitted.messages.some((message) => message.content.includes("旧问题"))).toBe(false);
  });

  it("错误正文带上 cause，并去掉密钥和用户目录", () => {
    const error = new Error("fetch failed");
    error.stack = "Error: fetch failed\n    at call (/Users/hanami/WebstormProjects/hoshi/packages/agent/src/llm/openai.ts:1:1)";
    (error as Error & { cause?: unknown; detail?: string }).cause = { code: "UND_ERR_CONNECT_TIMEOUT", message: "connect timeout" };
    (error as Error & { detail?: string }).detail = "sk-abcdefghijklmnopqrstuvwxyz provider body";
    const formatted = formatError(error);
    expect(formatted.errorMessage).toContain("provider body");
    expect(formatted.errorMessage).toContain("UND_ERR_CONNECT_TIMEOUT");
    expect(formatted.errorMessage).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
    expect(formatted.stack).not.toContain("/Users/hanami");
    expect(formatted.stack).toContain("openai.ts");
  });

  it("工具参数超预算时留下 $schema 标记", () => {
    const bulky = { type: "object", $schema: "https://json-schema.org/draft/2020-12/schema", note: "参".repeat(800) };
    const fitted = fitModelArgs(
      {
        model: "qwen4-max",
        stream: false,
        tools: [
          { name: "mcp_filesystem_read_file", parameters: bulky },
          { name: "mcp_filesystem_list_directory", parameters: bulky }
        ]
      },
      1200
    );
    const parsed = JSON.parse(fitted) as { tools: Array<{ name: string; schema: boolean; parameters?: unknown }> };
    expect(parsed.tools[0]?.schema).toBe(true);
    expect(parsed.tools[1]?.schema).toBe(true);
    expect(parsed.tools.filter((tool) => tool.parameters).length).toBeLessThan(2);
    expect(Buffer.byteLength(fitted, "utf8")).toBeLessThanOrEqual(1200);
  });

  it("按错误种类分类，不保留正文", () => {
    expect(classifyLlmError(new Error("LLM request failed: 429 余额不足")).errorKind).toBe("http");
    expect(classifyLlmError(Object.assign(new Error("The operation was aborted"), { name: "TimeoutError" })).errorKind).toBe(
      "timeout"
    );
  });
});
