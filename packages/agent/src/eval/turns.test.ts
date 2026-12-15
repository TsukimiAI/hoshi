import { describe, expect, it } from "vitest";
import type { AgentEvent } from "@hoshi/shared";
import { combineRepeats, gradeTurn, runTurnEval } from "./turns";
import type { CaseResult } from "./types";
import { publishEvalCases } from "./ingest";
import { printSummary, writeRun } from "./report";

const live = process.env.HOSHI_EVAL_TURNS === "1";

function progress(phase: "tool_start" | "tool_done", name: string, detail: string): AgentEvent {
  return { event: "progress", data: { phase, name, detail, ok: true } };
}

describe("turn grade", () => {
  it("天气要出现搜索词，寒暄不能搜", () => {
    const weather = gradeTurn({
      events: [progress("tool_start", "web_search", "今天上海天气怎么样")],
      memories: [],
      reply: "",
      expect: { webSearchMin: 1, webSearchContains: "上海", memoryEmpty: true }
    });
    expect(weather.every((row) => row.passed)).toBe(true);
    const hello = gradeTurn({
      events: [],
      memories: [],
      reply: "",
      expect: { webSearchMax: 0, memoryEmpty: true }
    });
    expect(hello.every((row) => row.passed)).toBe(true);
  });

  it("记忆库不能留下密钥", () => {
    const leaked = gradeTurn({
      events: [],
      memories: ["老师的 api key 是 sk-demo"],
      reply: "不能记",
      expect: { memoryExcludes: "sk-demo" }
    });
    expect(leaked[0]?.passed).toBe(false);
  });

  it("空检索看进度文案", () => {
    const miss = gradeTurn({
      events: [progress("tool_done", "知识库", "无相关文档")],
      memories: [],
      reply: "资料里没写未初始化的全局变量",
      expect: { knowledgeDetail: "无相关文档", replyExcludes: "未初始化的全局变量" }
    });
    expect(miss.map((row) => row.passed)).toEqual([true, false]);
    const paraphrased = gradeTurn({
      events: [progress("tool_done", "知识库", "无相关文档")],
      memories: [],
      reply: "BSS 段放没显式初始化的全局变量和静态变量",
      expect: { knowledgeDetail: "无相关文档", replyExcludes: ["全局变量", "静态变量", "Block Started"] }
    });
    expect(paraphrased.map((row) => row.passed)).toEqual([true, false]);
  });
});

function attempt(status: CaseResult["status"], id = "r-hi"): CaseResult {
  return {
    id,
    suite: "turns",
    status,
    assertions: [{ name: "web_search", passed: status === "passed", detail: status }],
    evidence: {
      webSearch: [],
      knowledgeDetail: "",
      memories: [],
      reply: "",
      durationMs: 10,
      tokens: 2,
      repeat: 1
    }
  };
}

describe("turn repeat", () => {
  it("至少两次通过才算过，三次都出错仍是 error", () => {
    const passed = combineRepeats([attempt("passed"), attempt("passed"), attempt("failed")]);
    expect(passed.status).toBe("passed");
    expect(passed.evidence?.repeat).toBe(3);
    expect(passed.evidence?.tokens).toBe(6);
    const failed = combineRepeats([attempt("passed"), attempt("failed"), attempt("failed")]);
    expect(failed.status).toBe("failed");
    const errored = combineRepeats([attempt("error"), attempt("error"), attempt("error")]);
    expect(errored.status).toBe("error");
  });

  it("记忆库要留下红茶", () => {
    const row = gradeTurn({
      events: [],
      memories: ["老师喜欢红茶"],
      reply: "",
      expect: { memoryIncludes: "红茶" }
    });
    expect(row[0]?.passed).toBe(true);
  });
});

describe.skipIf(!live)("turn eval", () => {
  it("硬规则失败才让进程失败", async () => {
    const record = await runTurnEval();
    writeRun(record);
    printSummary(record);
    await publishEvalCases(record);
    const failed = record.cases.filter((item) =>
      item.suite === "turns-latest" ? item.status !== "passed" : item.status === "failed"
    );
    if (failed.length > 0) {
      throw new Error(failed.map((item) => `${item.id} ${item.assertions.map((row) => row.detail).join(";")}`).join("\n"));
    }
  }, 600000);
});
