import { describe, expect, it } from "vitest";
import { loadRagasHuman, ragasHumanAligned, type RagasJudgeScore } from "./ragasHuman";

function judged(score: number): RagasJudgeScore[] {
  return loadRagasHuman().map((row) => ({
    id: row.id,
    faithfulness: score,
    contextRelevance: score,
    answerRelevance: score
  }));
}

function filled(delta: number) {
  return loadRagasHuman().map((row) => ({
    id: row.id,
    faithfulness: delta,
    contextRelevance: delta,
    answerRelevance: delta
  }));
}

describe("ragas human", () => {
  it("有空分时不算对齐", () => {
    const human = loadRagasHuman().map((row) => ({ ...row, faithfulness: null }));
    expect(ragasHumanAligned(judged(1), human)).toBe(false);
  });

  it("三项误差都在 0.15 内才算对齐", () => {
    const rows = judged(0.8);
    expect(ragasHumanAligned(rows, filled(0.9))).toBe(true);
    const wide = filled(0.8);
    for (const row of wide) {
      row.faithfulness = 1;
    }
    expect(ragasHumanAligned(rows, wide)).toBe(false);
  });
});
