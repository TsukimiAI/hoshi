import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface RagasHumanScore {
  id: string;
  faithfulness: number | null;
  contextRelevance: number | null;
  answerRelevance: number | null;
}

export interface RagasJudgeScore {
  id: string;
  faithfulness: number;
  contextRelevance: number;
  answerRelevance: number;
}

const MAE_MAX = 0.15;
const KEYS = ["faithfulness", "contextRelevance", "answerRelevance"] as const;

export function loadRagasHuman(): RagasHumanScore[] {
  const parsed = JSON.parse(readFileSync(join(__dirname, "datasets", "ragas-human.json"), "utf8")) as {
    cases: RagasHumanScore[];
  };
  return parsed.cases;
}

export function ragasHumanAligned(judged: RagasJudgeScore[], human: RagasHumanScore[]): boolean {
  if (judged.length !== 20) {
    return false;
  }
  const byId = new Map(human.map((row) => [row.id, row]));
  const sums = { faithfulness: 0, contextRelevance: 0, answerRelevance: 0 };
  for (const row of judged) {
    const gold = byId.get(row.id);
    if (!gold) {
      return false;
    }
    for (const key of KEYS) {
      const score = gold[key];
      if (typeof score !== "number") {
        return false;
      }
      sums[key] += Math.abs(row[key] - score);
    }
  }
  return KEYS.every((key) => sums[key] / judged.length <= MAE_MAX);
}
