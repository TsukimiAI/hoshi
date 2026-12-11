import { describe, expect, it } from "vitest";
import { evalCaseDrafts } from "./ingest";
import type { ExperimentRecord } from "./types";

function record(): ExperimentRecord {
  return {
    experimentId: "eval-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    tier: "turns",
    datasets: [],
    search: { topK: 5, queryRewrite: "off", rerank: false, embeddingModel: "fake" },
    metrics: {},
    failures: [],
    cases: [
      {
        id: "g-weather",
        suite: "turns",
        status: "passed",
        assertions: [{ name: "web_search", passed: true, detail: "count=1" }],
        evidence: {
          webSearch: [],
          knowledgeDetail: "",
          memories: [],
          reply: "",
          durationMs: 1,
          tokens: 1,
          repeat: 3,
          traceId: "trace-1"
        }
      },
      {
        id: "r-hi",
        suite: "turns",
        status: "error",
        assertions: [{ name: "error", passed: false, detail: "missing" }]
      },
      {
        id: "q1",
        suite: "router",
        status: "failed",
        assertions: [{ name: "kb", passed: false, detail: "miss" }]
      }
    ]
  };
}

describe("eval case drafts", () => {
  it("error 不发，守门题带 traceId", () => {
    const drafts = evalCaseDrafts(record());
    expect(drafts.map((item) => item.props.case)).toEqual(["g-weather", "q1"]);
    expect(drafts[0]?.traceId).toBe("trace-1");
    expect(drafts[0]?.sessionId).toBe("eval:eval-1");
    expect(drafts[0]?.props.passed).toBe(true);
    expect(drafts[1]?.traceId).toBeUndefined();
    expect(drafts[1]?.props).toMatchObject({
      suite: "router",
      assertion: "kb",
      passed: false,
      experimentId: "eval-1"
    });
  });

  it("题目上的 traceId 优先", () => {
    const row = record();
    row.cases[0] = {
      ...row.cases[0]!,
      traceId: "trace-case",
      evidence: { ...row.cases[0]!.evidence!, traceId: "trace-evidence" }
    };
    row.cases.push({
      id: "q-cat",
      suite: "kb",
      status: "failed",
      assertions: [{ name: "hit", passed: false, detail: "miss" }],
      traceId: "trace-kb"
    });
    const drafts = evalCaseDrafts(row);
    expect(drafts.find((item) => item.props.case === "g-weather")?.traceId).toBe("trace-case");
    expect(drafts.find((item) => item.props.case === "q-cat")?.traceId).toBe("trace-kb");
    expect(drafts.find((item) => item.props.case === "q1")?.traceId).toBeUndefined();
  });
});
