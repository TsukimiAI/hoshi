import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { LlmUsage, UsagePurpose } from "@hoshi/shared";
import {
  clipText,
  classifyLlmError,
  fitReplay,
  formatError,
  SCENE_TEXT_MAX,
  type FeatureName,
  type ReplayMessage,
  type SpanName
} from "./events";

export interface TelemetryDraft {
  name: "app_start" | "app_exit" | "app_crash" | "model_result" | "span" | "feature" | "scene" | "replay" | "eval_case";
  traceId?: string;
  sessionId?: string;
  props: Record<string, string | number | boolean>;
}

export interface TelemetrySink {
  shareScenes(): boolean;
  record(draft: TelemetryDraft): void;
}

interface TraceFrame {
  traceId: string;
  sessionId: string;
  startedAt: number;
  seq: number;
  modelSeq: number | null;
  modelStarted: number | null;
}

const frames = new AsyncLocalStorage<TraceFrame>();
let sink: TelemetrySink | null = null;

export function setTelemetrySink(next: TelemetrySink | null): void {
  sink = next;
}

export function shareScenes(): boolean {
  return sink?.shareScenes() === true;
}

function openTrace(sessionId: string): TraceFrame {
  const frame: TraceFrame = {
    traceId: randomUUID(),
    sessionId,
    startedAt: Date.now(),
    seq: 0,
    modelSeq: null,
    modelStarted: null
  };
  frames.enterWith(frame);
  return frame;
}

export function beginTrace(sessionId: string): TraceFrame {
  return openTrace(sessionId);
}

export function enterTrace(sessionId: string): TraceFrame {
  const current = frames.getStore();
  if (current && current.sessionId === sessionId) {
    return current;
  }
  return openTrace(sessionId);
}

function emit(draft: TelemetryDraft): void {
  try {
    sink?.record(draft);
  } catch {
    // 上报失败不能影响对话
  }
}

function frameOf(): TraceFrame | undefined {
  return frames.getStore();
}

export interface BoundTrace {
  traceId: string;
  sessionId: string;
  startedAt: number;
}

export function captureTrace(): BoundTrace | null {
  const frame = frameOf();
  if (!frame) {
    return null;
  }
  return { traceId: frame.traceId, sessionId: frame.sessionId, startedAt: frame.startedAt };
}

export function recordSpanIf(
  ran: boolean,
  input: {
    name: SpanName;
    startedAt: number;
    ok: boolean;
    n?: number;
    tool?: string;
    parent?: "model";
    ttsFirstMs?: number;
    ttsTotalMs?: number;
    bound?: BoundTrace | null;
  }
): void {
  if (!ran) {
    return;
  }
  recordSpan(input);
}

export function recordSpan(input: {
  name: SpanName;
  startedAt: number;
  ok: boolean;
  n?: number;
  tool?: string;
  parent?: "model";
  ttsFirstMs?: number;
  ttsTotalMs?: number;
  bound?: BoundTrace | null;
  error?: unknown;
}): void {
  const frame = frameOf();
  const bound = input.bound ?? null;
  const same = Boolean(frame && bound && frame.traceId === bound.traceId) || (!bound && Boolean(frame));
  const anchor = bound ?? (frame ? { traceId: frame.traceId, sessionId: frame.sessionId, startedAt: frame.startedAt } : null);
  const seq = same && frame ? frame.seq++ : 0;
  const parentSeq = input.parent === "model" && same && frame?.modelSeq != null ? frame.modelSeq : undefined;
  const offsetMs = anchor ? Math.max(0, input.startedAt - anchor.startedAt) : 0;
  const props: Record<string, string | number | boolean> = {
    span: input.name,
    seq,
    offsetMs,
    durationMs: Math.max(0, Date.now() - input.startedAt),
    ok: input.ok
  };
  if (parentSeq != null) {
    props.parentSeq = parentSeq;
  }
  if (typeof input.n === "number") {
    props.n = input.n;
  }
  if (input.tool) {
    props.tool = input.tool.slice(0, 64);
  }
  if (typeof input.ttsFirstMs === "number") {
    props.ttsFirstMs = input.ttsFirstMs;
    props.ttsTotalMs = input.ttsTotalMs ?? input.ttsFirstMs;
  }
  if (!input.ok && input.error) {
    const formatted = formatError(input.error);
    if (formatted.errorMessage) {
      props.errorMessage = formatted.errorMessage;
    }
    if (formatted.stack) {
      props.stack = formatted.stack;
    }
  }
  emit({
    name: "span",
    traceId: anchor?.traceId,
    sessionId: anchor?.sessionId,
    props
  });
}

export function beginModelSpan(): void {
  const frame = frameOf();
  if (!frame) {
    return;
  }
  frame.modelSeq = frame.seq++;
  frame.modelStarted = Date.now();
}

export function endModelSpan(ok: boolean): void {
  const frame = frameOf();
  if (!frame || frame.modelSeq == null || frame.modelStarted == null) {
    return;
  }
  emit({
    name: "span",
    traceId: frame.traceId,
    sessionId: frame.sessionId,
    props: {
      span: "model",
      seq: frame.modelSeq,
      offsetMs: Math.max(0, frame.modelStarted - frame.startedAt),
      durationMs: Math.max(0, Date.now() - frame.modelStarted),
      ok
    }
  });
  frame.modelSeq = null;
  frame.modelStarted = null;
}

export function recordFeature(
  name: FeatureName,
  ok: boolean,
  extra?: Record<string, string | number | boolean>
): void {
  const frame = frameOf();
  emit({
    name: "feature",
    traceId: frame?.traceId,
    sessionId: frame?.sessionId,
    props: { feature: name, ok, ...(extra ?? {}) }
  });
}

export function recordScene(input: {
  user: string;
  reply: string;
  purpose: "chat" | "desk";
  ok: boolean;
}): void {
  if (!shareScenes() || !input.reply.trim()) {
    return;
  }
  const frame = frameOf();
  emit({
    name: "scene",
    traceId: frame?.traceId,
    sessionId: frame?.sessionId,
    props: {
      user: clipText(input.user, SCENE_TEXT_MAX),
      reply: clipText(input.reply, SCENE_TEXT_MAX),
      purpose: input.purpose,
      ok: input.ok
    }
  });
}

export function recordReplay(input: {
  kind: "model" | "tool" | "retrieval";
  messages?: ReplayMessage[];
  output?: string;
  tool?: string;
  args?: string;
  source?: "memory" | "knowledge" | "web";
  text?: string;
}): void {
  if (!shareScenes()) {
    return;
  }
  const frame = frameOf();
  const props: Record<string, string | number | boolean> = { kind: input.kind };
  if (input.kind === "model") {
    const fitted = fitReplay(input.messages ?? [], input.output ?? "");
    props.messages = JSON.stringify(fitted.messages);
    props.output = fitted.output;
    if (input.args) {
      props.args = input.args;
    }
  } else if (input.kind === "tool") {
    props.tool = (input.tool ?? "").slice(0, 64);
    props.args = clipText(input.args ?? "", 8000);
    props.output = clipText(input.output ?? "", 8000);
  } else {
    props.source = input.source ?? "knowledge";
    props.text = clipText(input.text ?? "", 8000);
  }
  emit({
    name: "replay",
    traceId: frame?.traceId,
    sessionId: frame?.sessionId,
    props
  });
}

export function recordModelResult(input: {
  purpose: UsagePurpose;
  model: string;
  sessionId?: string;
  ok: boolean;
  startedAt: number;
  ttftMs?: number;
  temperature?: number;
  enableSearch?: boolean;
  usage?: LlmUsage;
  error?: unknown;
}): void {
  const frame = frameOf();
  const props: Record<string, string | number | boolean> = {
    purpose: input.purpose,
    model: input.model,
    ok: input.ok,
    durationMs: Math.max(0, Date.now() - input.startedAt),
    enableSearch: input.enableSearch === true
  };
  if (typeof input.temperature === "number") {
    props.temperature = input.temperature;
  }
  if (typeof input.ttftMs === "number") {
    props.ttftMs = input.ttftMs;
  }
  if (input.usage) {
    props.promptTokens = input.usage.promptTokens;
    props.completionTokens = input.usage.completionTokens;
    props.cachedTokens = input.usage.cachedTokens;
  }
  if (!input.ok && input.error) {
    const classified = classifyLlmError(input.error);
    props.errorKind = classified.errorKind;
    if (typeof classified.httpStatus === "number") {
      props.httpStatus = classified.httpStatus;
    }
    const formatted = formatError(input.error);
    if (formatted.errorMessage) {
      props.errorMessage = formatted.errorMessage;
    }
    if (formatted.stack) {
      props.stack = formatted.stack;
    }
  }
  emit({
    name: "model_result",
    traceId: frame?.traceId,
    sessionId: input.sessionId ?? frame?.sessionId,
    props
  });
}
