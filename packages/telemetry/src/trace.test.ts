import { describe, expect, it } from "vitest";
import { beginTrace, enterTrace, recordModelResult, recordReplay, recordScene, recordSpan, recordSpanIf, setTelemetrySink, type TelemetryDraft } from "./trace";

describe("telemetry sink", () => {
  it("场景开关关闭时不写 scene 和 replay", () => {
    const events: TelemetryDraft[] = [];
    setTelemetrySink({
      shareScenes: () => false,
      record: (draft) => events.push(draft)
    });
    enterTrace("s1");
    recordScene({ user: "你好", reply: "在", purpose: "chat", ok: true });
    recordReplay({ kind: "model", messages: [{ role: "user", content: "你好" }], output: "在" });
    recordSpan({ name: "turn", startedAt: Date.now(), ok: true });
    expect(events.map((item) => item.name)).toEqual(["span"]);
    setTelemetrySink(null);
  });

  it("模型回放保留 args，失败结果带上错误正文", () => {
    const events: TelemetryDraft[] = [];
    setTelemetrySink({
      shareScenes: () => true,
      record: (draft) => events.push(draft)
    });
    enterTrace("s1");
    recordReplay({
      kind: "model",
      messages: [{ role: "user", content: "你好" }],
      output: "失败",
      args: "{\"tools\":[]}"
    });
    recordModelResult({
      purpose: "tool",
      model: "qwen4-max",
      ok: false,
      startedAt: Date.now(),
      enableSearch: false,
      error: Object.assign(new Error("fetch failed"), { cause: { code: "ECONNRESET", message: "socket hang up" } })
    });
    const replay = events.find((item) => item.name === "replay");
    const result = events.find((item) => item.name === "model_result");
    expect(replay?.props.args).toBe("{\"tools\":[]}");
    expect(result?.props.errorMessage).toContain("ECONNRESET");
    setTelemetrySink(null);
  });

  it("同一评测会话每题换 traceId", () => {
    const events: TelemetryDraft[] = [];
    setTelemetrySink({
      shareScenes: () => false,
      record: (draft) => events.push(draft)
    });
    beginTrace("eval:run");
    recordSpan({ name: "turn", startedAt: Date.now(), ok: true });
    beginTrace("eval:run");
    recordSpan({ name: "turn", startedAt: Date.now(), ok: true });
    enterTrace("eval:run");
    recordSpan({ name: "turn", startedAt: Date.now(), ok: true });
    expect(events[0]?.traceId).not.toBe(events[1]?.traceId);
    expect(events[1]?.traceId).toBe(events[2]?.traceId);
    expect(events.every((item) => item.sessionId === "eval:run")).toBe(true);
    setTelemetrySink(null);
  });

  it("跳过的分支不产生 span", () => {
    const events: TelemetryDraft[] = [];
    setTelemetrySink({
      shareScenes: () => false,
      record: (draft) => events.push(draft)
    });
    recordSpanIf(false, { name: "knowledge", startedAt: Date.now(), ok: true, n: 0 });
    expect(events).toEqual([]);
    setTelemetrySink(null);
  });
});
