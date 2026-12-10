export const SPAN_NAMES = [
  "turn",
  "first_sentence",
  "memory_extract",
  "memory_retrieve",
  "compact",
  "vision",
  "knowledge",
  "web_search",
  "tool",
  "model",
  "canvas",
  "tts",
  "asr",
  "wechat_read",
  "wechat_model"
] as const;

export type SpanName = (typeof SPAN_NAMES)[number];

export const FEATURE_NAMES = [
  "knowledge_search",
  "knowledge_ingest",
  "canvas_write",
  "voice_session",
  "wake",
  "wechat_sync",
  "wechat_watch",
  "plugin_run",
  "screen_glance"
] as const;

export type FeatureName = (typeof FEATURE_NAMES)[number];

export const SCENE_TEXT_MAX = 500;
export const REPLAY_MAX_BYTES = 32 * 1024;
export const ERROR_TEXT_MAX = 2000;

const SECRET_RE = /\b(?:sk-[A-Za-z0-9_\-]{8,}|Bearer\s+[A-Za-z0-9._\-]{8,})\b/g;
const HOME_RE = /(?:\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Za-z]:\\Users\\[^\\\s]+)/g;

export function scrubSecrets(text: string): string {
  return text.replace(SECRET_RE, "[secret]");
}

export function scrubStack(stack: string): string {
  return stack
    .replace(HOME_RE, "~")
    .split("\n")
    .slice(0, 30)
    .map((line) => line.replace(/\(.*?([A-Za-z]:)?(\/|\\).*?\)/g, (chunk) => {
      const file = chunk.split(/[/\\]/).pop() ?? chunk;
      return `(${file}`;
    }))
    .join("\n")
    .slice(0, 4000);
}

export function clipText(text: string, max: number): string {
  const clean = scrubSecrets(text);
  if (clean.length <= max) {
    return clean;
  }
  return clean.slice(0, max);
}

export interface ReplayMessage {
  role: string;
  content: string;
}

export function fitReplay(
  messages: ReplayMessage[],
  output: string,
  maxBytes = REPLAY_MAX_BYTES
): { messages: ReplayMessage[]; output: string } {
  const cleaned = messages.map((message) => ({
    role: message.role,
    content: scrubSecrets(message.content)
  }));
  const clippedOutput = scrubSecrets(output);
  if (byteLength(cleaned, clippedOutput) <= maxBytes) {
    return { messages: cleaned, output: clippedOutput };
  }
  const system = cleaned.find((message) => message.role === "system");
  const tail = cleaned.filter((message) => message.role !== "system").slice(-2);
  const kept: ReplayMessage[] = [];
  if (system) {
    kept.push({ role: "system", content: system.content.slice(0, 2000) });
  }
  for (const message of tail) {
    kept.push({ role: message.role, content: message.content.slice(0, 4000) });
  }
  let nextOutput = clippedOutput.slice(0, 4000);
  while (kept.length > 1 && byteLength(kept, nextOutput) > maxBytes) {
    kept.splice(system ? 1 : 0, 1);
  }
  if (byteLength(kept, nextOutput) > maxBytes && kept[0]) {
    kept[0] = { role: kept[0].role, content: kept[0].content.slice(0, 1000) };
    nextOutput = nextOutput.slice(0, 1000);
  }
  return { messages: kept, output: nextOutput };
}

function byteLength(messages: ReplayMessage[], output: string): number {
  return Buffer.byteLength(JSON.stringify({ messages, output }), "utf8");
}

export function formatError(error: unknown): { errorMessage: string; stack: string } {
  if (typeof error === "string") {
    return { errorMessage: clipText(error, ERROR_TEXT_MAX), stack: "" };
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  const detailValue = error instanceof Error ? (error as unknown as { detail?: unknown }).detail : undefined;
  const detail = typeof detailValue === "string" ? detailValue : "";
  const cause = causeLine(error);
  const primary = detail || message;
  const text = cause && !primary.includes(cause) ? `${primary}\n${cause}` : primary;
  const stack = error instanceof Error && error.stack ? scrubStack(scrubSecrets(error.stack)) : "";
  return { errorMessage: clipText(text, ERROR_TEXT_MAX), stack };
}

function causeLine(error: unknown): string {
  if (!error || typeof error !== "object" || !("cause" in error)) {
    return "";
  }
  const cause = (error as { cause?: unknown }).cause;
  if (!cause || typeof cause !== "object") {
    return "";
  }
  const record = cause as { code?: unknown; message?: unknown };
  const code = typeof record.code === "string" ? record.code : "";
  const message = typeof record.message === "string" ? record.message : "";
  return [code, message].filter(Boolean).join(" ");
}

function containsSchema(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(containsSchema);
  }
  if (!value || typeof value !== "object") {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(record, "$schema")) {
    return true;
  }
  return Object.values(record).some(containsSchema);
}

export interface ModelReplayTool {
  name: string;
  parameters?: Record<string, unknown>;
}

export function fitModelArgs(
  input: {
    model: string;
    stream: boolean;
    temperature?: number;
    jsonObject?: boolean;
    tools?: ModelReplayTool[];
  },
  maxBytes = REPLAY_MAX_BYTES
): string {
  const head: Record<string, unknown> = { model: input.model, stream: input.stream };
  if (typeof input.temperature === "number") {
    head.temperature = input.temperature;
  }
  if (input.jsonObject) {
    head.jsonObject = true;
  }
  const tools = input.tools ?? [];
  const packed: Array<{ name: string; schema: boolean; parameters?: Record<string, unknown> }> = tools.map((tool) => ({
    name: tool.name,
    schema: containsSchema(tool.parameters)
  }));
  const encode = (): string => scrubSecrets(JSON.stringify({ ...head, tools: packed }));
  for (let index = 0; index < tools.length; index += 1) {
    const parameters = tools[index]?.parameters;
    if (!parameters) {
      continue;
    }
    const previous = packed[index];
    packed[index] = { ...previous, parameters };
    if (Buffer.byteLength(encode(), "utf8") > maxBytes) {
      packed[index] = previous;
    }
  }
  const text = encode();
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  return clipText(text, maxBytes);
}

export function classifyLlmError(error: unknown): {
  errorKind: "timeout" | "http" | "abort" | "other";
  httpStatus?: number;
} {
  if (!(error instanceof Error)) {
    return { errorKind: "other" };
  }
  if (error.name === "TimeoutError" || /timeout|超时/i.test(error.message)) {
    return { errorKind: "timeout" };
  }
  if (error.name === "AbortError" || /aborted/i.test(error.message)) {
    return { errorKind: "abort" };
  }
  const status = /failed: (\d{3})/.exec(error.message);
  if (status) {
    return { errorKind: "http", httpStatus: Number(status[1]) };
  }
  return { errorKind: "other" };
}

const SPAN_SET = new Set<string>(SPAN_NAMES);
const FEATURE_SET = new Set<string>(FEATURE_NAMES);

export function isSpanName(value: string): value is SpanName {
  return SPAN_SET.has(value);
}

export function isFeatureName(value: string): value is FeatureName {
  return FEATURE_SET.has(value);
}
