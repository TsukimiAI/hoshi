import { afterEach, describe, expect, it, vi } from "vitest";
import { parseUsage } from "@hoshi/shared";
import { buildChatCompletionBody, isAbortTimeout, OpenAiCompatClient, sanitizeChatImages } from "./openai";

describe("buildChatCompletionBody", () => {
  it("始终带 enable_search", () => {
    expect(
      buildChatCompletionBody("qwen", [{ role: "user", content: "hi" }], { stream: true })
    ).toMatchObject({
      model: "qwen",
      stream: true,
      enable_search: true,
      extra_body: {
        enable_search: true,
        search_options: { forced_search: true, enable_source: true }
      },
      stream_options: { include_usage: true }
    });
  });

  it("非流式不带 stream_options", () => {
    expect(
      buildChatCompletionBody("qwen", [{ role: "user", content: "hi" }], { stream: false })
    ).not.toHaveProperty("stream_options");
  });

  it("无 tool 时不写 tools", () => {
    const body = buildChatCompletionBody("qwen", [{ role: "user", content: "hi" }], {
      stream: false
    });
    expect(body.tools).toBeUndefined();
  });

  it("传入 temperature 时写入请求体", () => {
    const body = buildChatCompletionBody("qwen", [{ role: "user", content: "hi" }], {
      stream: false,
      enableSearch: false,
      temperature: 0
    });
    expect(body.temperature).toBe(0);
  });

  it("enableSearch false 时不带联网", () => {
    const body = buildChatCompletionBody("qwen", [{ role: "user", content: "hi" }], {
      stream: false,
      enableSearch: false
    });
    expect(body.enable_search).toBeUndefined();
    expect(body.extra_body).toBeUndefined();
  });

  it("千问专属字段不下发给其它供应商", () => {
    const body = buildChatCompletionBody("gpt-4o-mini", [{ role: "user", content: "hi" }], {
      stream: false,
      enableSearch: false,
      jsonObject: true,
      highResolution: true
    });
    expect(body.response_format).toBeUndefined();
    expect(body.vl_high_resolution_images).toBeUndefined();
    expect(body.enable_thinking).toBeUndefined();
  });

  it("千问仍带 JSON 与高分辨率开关", () => {
    const body = buildChatCompletionBody("qwen3-vl-plus", [{ role: "user", content: "hi" }], {
      stream: false,
      enableSearch: false,
      jsonObject: true,
      highResolution: true
    });
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.vl_high_resolution_images).toBe(true);
    expect(body.enable_thinking).toBe(false);
  });
});

describe("parseUsage", () => {
  it("归一 prompt/completion 与 cache", () => {
    expect(
      parseUsage({
        prompt_tokens: 10,
        completion_tokens: 4,
        total_tokens: 14,
        prompt_tokens_details: { cached_tokens: 3 }
      })
    ).toEqual({ promptTokens: 10, completionTokens: 4, totalTokens: 14, cachedTokens: 3 });
  });

  it("兼容 input_tokens 且缺 total 时相加", () => {
    expect(parseUsage({ input_tokens: 2, output_tokens: 5 })).toEqual({
      promptTokens: 2,
      completionTokens: 5,
      totalTokens: 7,
      cachedTokens: 0
    });
  });

  it("无 usage 字段不伪造", () => {
    expect(parseUsage(undefined)).toBeUndefined();
    expect(parseUsage({})).toBeUndefined();
  });
});

describe("isAbortTimeout", () => {
  it("识别 Node TimeoutError 英文", () => {
    const error = new Error("The operation was aborted due to timeout");
    error.name = "TimeoutError";
    expect(isAbortTimeout(error)).toBe(true);
    expect(isAbortTimeout(new Error("boom"))).toBe(false);
  });
});

describe("sanitizeChatImages", () => {
  it("image/jpg 归一成 jpeg，超长或不支持的类型丢掉", () => {
    expect(sanitizeChatImages([{ mime: "image/jpg", data: "YQ==" }])).toEqual([
      { mime: "image/jpeg", data: "YQ==" }
    ]);
    expect(sanitizeChatImages([{ mime: "image/png", data: "a".repeat(1_800_001) }])).toEqual([]);
    expect(sanitizeChatImages([{ mime: "image/svg+xml", data: "YQ==" }])).toEqual([]);
  });
});

describe("OpenAiCompatClient 独立 provider", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("单次调用可覆盖 baseUrl、apiKey 与模型名", async () => {
    const calls: Array<{ url: string; auth: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({
        url,
        auth: String((init.headers as Record<string, string>).Authorization),
        body: JSON.parse(String(init.body)) as Record<string, unknown>
      });
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    const client = new OpenAiCompatClient({
      apiKey: "chat-key",
      baseUrl: "https://chat.example/v1",
      model: "chat-model"
    });
    const result = await client.completeChat([{ role: "user", content: "hi" }], [], {
      model: "qwen3-vl-plus",
      baseUrl: "https://vl.example/v1",
      apiKey: "vl-key",
      enableSearch: false
    });
    expect(result.content).toBe("ok");
    expect(calls[0]?.url).toBe("https://vl.example/v1/chat/completions");
    expect(calls[0]?.auth).toBe("Bearer vl-key");
    expect(calls[0]?.body.model).toBe("qwen3-vl-plus");
  });

  it("不传覆盖时仍走对话配置", async () => {
    let seen = "";
    vi.stubGlobal("fetch", async (url: string) => {
      seen = url;
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    const client = new OpenAiCompatClient({
      apiKey: "chat-key",
      baseUrl: "https://chat.example/v1",
      model: "chat-model"
    });
    await client.completeChat([{ role: "user", content: "hi" }], [], { enableSearch: false });
    expect(seen).toBe("https://chat.example/v1/chat/completions");
  });

  it("流式工具调用按 index 累积，与正文分开交出", async () => {
    const blocks = [
      { choices: [{ delta: { content: "先查一下。" } }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, id: "call_1", function: { name: "web_search", arguments: "{\"queries\":" } }]
            }
          }
        ]
      },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "[\"上海天气\"]}" } }] } }] },
      { choices: [{ finish_reason: "tool_calls", delta: {} }] }
    ];
    const sse = `${blocks.map((item) => `data: ${JSON.stringify(item)}\n\n`).join("")}data: [DONE]\n\n`;
    vi.stubGlobal("fetch", async () => {
      return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    });
    const client = new OpenAiCompatClient({
      apiKey: "key",
      baseUrl: "https://chat.example/v1",
      model: "chat-model"
    });
    const deltas: string[] = [];
    let toolCalls: Array<{ id: string; name: string; argumentsJson: string }> = [];
    for await (const part of client.streamChat([{ role: "user", content: "hi" }], undefined, {
      enableSearch: false,
      tools: [
        {
          type: "function",
          function: { name: "web_search", description: "search", parameters: { type: "object", properties: {} } }
        }
      ]
    })) {
      if (part.kind === "delta") {
        deltas.push(part.text);
      }
      if (part.kind === "toolCalls") {
        toolCalls = part.calls;
      }
    }
    expect(deltas.join("")).toBe("先查一下。");
    expect(toolCalls).toEqual([
      { id: "call_1", name: "web_search", argumentsJson: "{\"queries\":[\"上海天气\"]}" }
    ]);
  });
});
