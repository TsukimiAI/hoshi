import { rmSync, writeFileSync } from "node:fs";
import { describe, it } from "vitest";
import { compareBaseline, loadBaseline } from "./compare";
import { assertionRegressions } from "./diff";
import { runExperiment } from "./experiment";
import { publishEvalCases } from "./ingest";
import { loadRagasHuman, ragasHumanAligned } from "./ragasHuman";
import { loadPrevious, printSummary, writeRun } from "./report";

const live = process.env.HOSHI_EVAL_LIVE === "1";

describe("hoshi eval experiment", () => {
  it(live ? "live" : "offline", async () => {
    rmSync("eval-ragas-only", { force: true });
    const record = await runExperiment(live ? "live" : "offline");
    const previous = loadPrevious(record);
    writeRun(record);
    printSummary(record);
    await publishEvalCases(record);
    if (previous) {
      for (const line of assertionRegressions(previous, record)) {
        process.stdout.write(`退步 ${line}\n`);
      }
    }
    const compared = compareBaseline(record, loadBaseline());
    const latestFailed = record.cases.filter((item) => item.suite === "kb-latest" && item.status !== "passed");
    if (!compared.ok || latestFailed.length > 0) {
      const ragasOnly = !compared.ok && latestFailed.length === 0 && compared.reasons.every((line) => line.startsWith("ragas."));
      const judged = record.cases
        .filter((item) => item.suite === "ragas" && item.scores)
        .map((item) => ({ id: item.id, ...item.scores! }));
      if (ragasOnly && !ragasHumanAligned(judged, loadRagasHuman())) {
        writeFileSync("eval-ragas-only", `${compared.reasons.join("\n")}\n`);
      }
      const latestReasons = latestFailed.map((item) => `${item.id} ${item.assertions.map((row) => row.detail).join(";")}`);
      throw new Error([...compared.reasons, ...latestReasons].join("\n"));
    }
  }, live ? 600000 : 30000);
});
