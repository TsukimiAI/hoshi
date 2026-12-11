import type { DatasetMeta, ExperimentRecord } from "./types";

function datasetKey(rows: DatasetMeta[]): string {
  return rows
    .map((row) => `${row.name}@${row.version}`)
    .sort()
    .join("|");
}

export function canDiff(prev: ExperimentRecord, next: ExperimentRecord): boolean {
  return (
    prev.tier === next.tier &&
    datasetKey(prev.datasets) === datasetKey(next.datasets) &&
    (prev.chatModel ?? "") === (next.chatModel ?? "") &&
    (prev.embeddingModel ?? "") === (next.embeddingModel ?? "")
  );
}

export function assertionRegressions(prev: ExperimentRecord, next: ExperimentRecord): string[] {
  if (!canDiff(prev, next)) {
    return [];
  }
  const lines: string[] = [];
  for (const item of next.cases ?? []) {
    if (item.status === "error") {
      continue;
    }
    const before = (prev.cases ?? []).find((row) => row.suite === item.suite && row.id === item.id);
    if (!before || before.status === "error") {
      continue;
    }
    for (const assertion of item.assertions) {
      const old = before.assertions.find((row) => row.name === assertion.name);
      if (old?.passed && !assertion.passed) {
        const traceId = item.traceId ?? item.evidence?.traceId;
        const head = traceId
          ? `${item.suite} ${item.id} ${assertion.name} ${traceId}`
          : `${item.suite} ${item.id} ${assertion.name}`;
        lines.push(`${head}: ${assertion.detail}`);
      }
    }
  }
  return lines;
}
