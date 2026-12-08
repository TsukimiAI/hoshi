import {
  CHAT_IMAGE_MAX_COUNT,
  CHAT_IMAGE_MAX_DATA_CHARS,
  isChatImageMime,
  normalizeChatImageMime,
  parseUsage,
  type ChatMessage,
  type LlmUsage,
  type UsagePurpose
} from "@hoshi/shared";
import type { LlmTool } from "../plugins/types";
import { parseCompleteChatResponse, type CompleteChatResult } from "../plugins/parseTool";

export interface OpenAiCompatConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

export type LlmContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface LlmMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null | LlmContentPart[];
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

const QWEN_ONLY = /qwen/i;

function isQwenModel(model: string): boolean {
  return QWEN_ONLY.test(model);
}

export function buildChatCompletionBody(
  model: string,
  messages: LlmMessage[],
  options: {
    stream: boolean;
    tools?: LlmTool[];
    enableSearch?: boolean;
    temperature?: number;
    jsonObject?: boolean;
    /** 千问 VL 默认把图压到 2621440 像素；角色细节要开高分辨率档。 */
    highResolution?: boolean;
  }
): Record<string, unknown> {
  const enableSearch = options.enableSearch !== false;
  const qwen = isQwenModel(model);
  const body: Record<string, unknown> = {
    model,
    stream: options.stream,
    messages
  };
  if (typeof options.temperature === "number") {
    body.temperature = options.temperature;
  }
  if (options.jsonObject && qwen) {
    body.response_format = { type: "json_object" };
  }
  if (options.highResolution && !options.stream && qwen && /vl/i.test(model)) {
    body.vl_high_resolution_images = true;
  }
  if (enableSearch) {
    body.enable_search = true;
    body.extra_body = {
      enable_search: true,
      search_options: { forced_search: true, enable_source: true }
    };
  }
  if (options.stream) {
    body.stream_options = { include_usage: true };
  } else if (qwen) {
    // 千问专用：qwen3 非流式默认思考会拖到超时。别的供应商不认这个字段。
    body.enable_thinking = false;
  }
  if (options.tools && options.tools.length > 0) {
    body.tools = options.tools;
    body.tool_choice = "auto";
  }
  return body;
}

export type StreamChatPart =
  | { kind: "delta"; text: string }
  | { kind: "usage"; usage: LlmUsage };

export type LlmCallOptions = {
  enableSearch?: boolean;
  timeoutMs?: number;
  purpose?: UsagePurpose;
  sessionId?: string;
  model?: string;
  /** 识图等独立 provider：留空沿用当前对话配置。 */
  apiKey?: string;
  baseUrl?: string;
  signal?: AbortSignal;
  temperature?: number;
  /** 要求模型只输出一个 JSON 对象（千问走 response_format=json_object）。 */
  jsonObject?: boolean;
  /** 视觉调用开高分辨率档，认角色、读小字都要。 */
  highResolution?: boolean;
};

export type UsageRecorder = (input: {
  purpose: UsagePurpose;
  model: string;
  sessionId?: string;
  usage: LlmUsage;
}) => void;

export function toLlmMessages(messages: ChatMessage[]): LlmMessage[] {
  return messages.map((message) => ({
    role: message.role,
    content: message.content
  }));
}

export function sanitizeChatImages(
  images: Array<{ mime: string; data: string }> | undefined,
  maxCount = CHAT_IMAGE_MAX_COUNT
): Array<{ mime: string; data: string }> {
  if (!images?.length) {
    return [];
  }
  const out: Array<{ mime: string; data: string }> = [];
  for (const image of images) {
    const mime = normalizeChatImageMime(image.mime ?? "");
    const data = (image.data ?? "").replace(/\s+/g, "");
    if (!isChatImageMime(mime) || !data || data.length > CHAT_IMAGE_MAX_DATA_CHARS) {
      continue;
    }
    out.push({ mime, data });
    if (out.length >= maxCount) {
      break;
    }
  }
  return out;
}

export function userContentWithImages(
  text: string,
  images: Array<{ mime: string; data: string }>
): string | LlmContentPart[] {
  if (images.length === 0) {
    return text;
  }
  const parts: LlmContentPart[] = [{ type: "text", text }];
  for (const image of images) {
    parts.push({
      type: "image_url",
      image_url: { url: `data:${image.mime};base64,${image.data}` }
    });
  }
  return parts;
}

export function isAbortTimeout(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const name = "name" in error ? String((error as { name?: string }).name) : "";
  const message = "message" in error ? String((error as { message?: string }).message) : "";
  return (
    name === "TimeoutError" ||
    name === "AbortError" ||
    /aborted due to timeout/i.test(message) ||
    /^the operation was aborted/i.test(message)
  );
}

async function fetchLlm(input: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (error) {
    if (isAbortTimeout(error)) {
      throw new Error("模型请求超时");
    }
    throw error;
  }
}

export function mergeTimeoutSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  if (timeoutMs <= 0) {
    return signal ?? new AbortController().signal;
  }
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) {
    return timeout;
  }
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([timeout, signal]);
  }
  const merged = new AbortController();
  const onAbort = (): void => {
    merged.abort();
  };
  if (signal.aborted || timeout.aborted) {
    merged.abort();
    return merged.signal;
  }
  signal.addEventListener("abort", onAbort, { once: true });
  timeout.addEventListener("abort", onAbort, { once: true });
  return merged.signal;
}

export class OpenAiCompatClient {
  constructor(
    private config: OpenAiCompatConfig,
    private readonly recordUsage?: UsageRecorder
  ) {}

  updateConfig(config: OpenAiCompatConfig): void {
    this.config = config;
  }

  snapshot(): OpenAiCompatConfig {
    return { ...this.config };
  }

  noteUsage(purpose: UsagePurpose, usage: LlmUsage, sessionId?: string, model?: string): void {
    try {
      this.recordUsage?.({
        purpose,
        model: model ?? this.config.model,
        sessionId,
        usage
      });
    } catch {
      // ignore
    }
  }

  private resolveRequest(options?: { apiKey?: string; baseUrl?: string }): {
    apiKey: string;
    baseUrl: string;
  } {
    return {
      apiKey: options?.apiKey?.trim() || this.config.apiKey,
      baseUrl: (options?.baseUrl?.trim() || this.config.baseUrl).replace(/\/$/, "")
    };
  }

  private capture(usage: LlmUsage | undefined, options?: LlmCallOptions, model?: string): void {
    if (!usage || !options?.purpose) {
      return;
    }
    this.noteUsage(options.purpose, usage, options.sessionId, model ?? options.model);
  }

  async completeChat(
    messages: LlmMessage[],
    tools: LlmTool[] = [],
    options?: LlmCallOptions
  ): Promise<CompleteChatResult> {
    const { apiKey, baseUrl } = this.resolveRequest(options);
    const init: RequestInit = {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(
        buildChatCompletionBody(options?.model?.trim() || this.config.model, messages, {
          stream: false,
          tools,
          enableSearch: options?.enableSearch,
          temperature: options?.temperature,
          jsonObject: options?.jsonObject,
          highResolution: options?.highResolution
        })
      )
    };
    init.signal = mergeTimeoutSignal(options?.timeoutMs ?? 0, options?.signal);
    const response = await fetchLlm(`${baseUrl}/chat/completions`, init);
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`LLM request failed: ${response.status} ${text.slice(0, 200)}`);
    }
    const result = parseCompleteChatResponse((await response.json()) as unknown);
    this.capture(result.usage, options);
    return result;
  }

  async embed(
    texts: string[],
    options?: { timeoutMs?: number; model?: string; apiKey?: string; baseUrl?: string }
  ): Promise<number[][]> {
    const model = options?.model?.trim() || this.config.model;
    const apiKey = options?.apiKey?.trim() || this.config.apiKey;
    const baseUrl = (options?.baseUrl?.trim() || this.config.baseUrl).replace(/\/$/, "");
    const init: RequestInit = {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ model, input: texts })
    };
    if (options?.timeoutMs && options.timeoutMs > 0) {
      init.signal = AbortSignal.timeout(options.timeoutMs);
    }
    const response = await fetchLlm(`${baseUrl}/embeddings`, init);
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`Embedding request failed: ${response.status} ${text.slice(0, 200)}`);
    }
    const json = (await response.json()) as { data?: Array<{ embedding?: number[] }>; usage?: unknown };
    this.capture(parseUsage(json.usage), { purpose: "embed" }, model);
    const data = Array.isArray(json.data) ? json.data : [];
    return data.map((item) => (Array.isArray(item.embedding) ? item.embedding : []));
  }

  async transcribeWav(
    audioWavBase64: string,
    options?: {
      timeoutMs?: number;
      signal?: AbortSignal;
      apiKey?: string;
      baseUrl?: string;
      sessionId?: string;
    }
  ): Promise<string> {
    const raw = audioWavBase64.trim().replace(/^data:audio\/wav;base64,/i, "");
    if (!raw) {
      return "";
    }
    const timeoutMs = options?.timeoutMs ?? 20000;
    const apiKey = options?.apiKey?.trim() || this.config.apiKey;
    const baseUrl = (options?.baseUrl?.trim() || this.config.baseUrl).replace(/\/$/, "");
    const response = await fetchLlm(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: "qwen3-asr-flash",
        stream: false,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "input_audio",
                input_audio: { data: `data:audio/wav;base64,${raw}` }
              }
            ]
          }
        ],
        asr_options: { language: "zh", enable_itn: true }
      }),
      signal: mergeTimeoutSignal(timeoutMs, options?.signal)
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`ASR request failed: ${response.status} ${text.slice(0, 200)}`);
    }
    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
      usage?: unknown;
    };
    this.capture(parseUsage(json.usage), {
      purpose: "asr",
      sessionId: options?.sessionId,
      model: "qwen3-asr-flash"
    }, "qwen3-asr-flash");
    const content = json.choices?.[0]?.message?.content;
    if (typeof content === "string") {
      return content.trim();
    }
    if (Array.isArray(content)) {
      return content
        .map((part) => {
          if (typeof part === "string") {
            return part;
          }
          if (part && typeof part === "object" && "text" in part) {
            return String((part as { text?: string }).text ?? "");
          }
          return "";
        })
        .join("")
        .trim();
    }
    return "";
  }

  async *streamChat(
    messages: LlmMessage[],
    signal?: AbortSignal,
    options?: Pick<
      LlmCallOptions,
      "purpose" | "sessionId" | "enableSearch" | "model" | "apiKey" | "baseUrl" | "temperature"
    >
  ): AsyncGenerator<StreamChatPart> {
    const { apiKey, baseUrl } = this.resolveRequest(options);
    const response = await fetchLlm(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(
        buildChatCompletionBody(options?.model?.trim() || this.config.model, messages, {
          stream: true,
          enableSearch: options?.enableSearch,
          temperature: options?.temperature
        })
      ),
      signal
    });

    if (!response.ok || !response.body) {
      throw new Error(`LLM request failed: ${response.status}`);
    }

    const decoder = new TextDecoder();
    let buffer = "";
    let lastUsage: LlmUsage | undefined;
    const consumeBlock = (part: string): "done" | StreamChatPart[] => {
      const dataLine = part.split("\n").find((line) => line.startsWith("data: "));
      if (!dataLine) {
        return [];
      }
      const payload = dataLine.slice(6).trim();
      if (payload === "[DONE]") {
        return "done";
      }
      const out: StreamChatPart[] = [];
      try {
        const json = JSON.parse(payload) as {
          choices?: Array<{ delta?: { content?: string } }>;
          usage?: unknown;
        };
        const usage = parseUsage(json.usage);
        if (usage) {
          lastUsage = usage;
          out.push({ kind: "usage", usage });
        }
        const content = json.choices?.[0]?.delta?.content;
        if (content) {
          out.push({ kind: "delta", text: content });
        }
      } catch {
        return [];
      }
      return out;
    };
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        const result = consumeBlock(part);
        if (result === "done") {
          this.capture(lastUsage, options);
          return;
        }
        for (const item of result) {
          yield item;
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const result = consumeBlock(buffer);
      if (result !== "done") {
        for (const item of result) {
          yield item;
        }
      }
    }
    this.capture(lastUsage, options);
  }
}
