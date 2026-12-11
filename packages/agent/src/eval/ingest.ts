import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { arch, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { createTelemetry, setTelemetrySink, type TelemetryDraft } from "@hoshi/telemetry";
import type { ExperimentRecord } from "./types";

export function evalCaseDrafts(record: ExperimentRecord): TelemetryDraft[] {
  const sessionId = `eval:${record.experimentId}`;
  const drafts: TelemetryDraft[] = [];
  for (const item of record.cases ?? []) {
    if (item.status === "error") {
      continue;
    }
    for (const assertion of item.assertions) {
      const draft: TelemetryDraft = {
        name: "eval_case",
        sessionId,
        props: {
          suite: item.suite,
          case: item.id,
          assertion: assertion.name,
          passed: assertion.passed,
          experimentId: record.experimentId
        }
      };
      const traceId = item.traceId ?? item.evidence?.traceId;
      if (traceId) {
        draft.traceId = traceId;
      }
      drafts.push(draft);
    }
  }
  return drafts;
}

export async function withEvalSink<T>(run: () => Promise<T>): Promise<T> {
  const url = process.env.HOSHI_EVAL_INGEST_URL?.trim() ?? "";
  if (!url) {
    return run();
  }
  const dir = mkdtempSync(join(tmpdir(), "hoshi-eval-"));
  writeFileSync(join(dir, "telemetry.json"), `${JSON.stringify({ deviceId: "eval", launched: true })}\n`);
  let failed = false;
  const client = createTelemetry({
    dir,
    version: "eval",
    os: platform(),
    arch: arch(),
    locale: "zh-CN",
    getSettings: () => ({
      enabled: true,
      shareScenes: false,
      endpoint: url,
      token: process.env.HOSHI_EVAL_INGEST_TOKEN?.trim() ?? ""
    }),
    fetchImpl: async (input, init) => {
      try {
        const response = await fetch(input, init);
        if (!response.ok) {
          failed = true;
        }
        return response;
      } catch {
        failed = true;
        throw new Error("eval ingest failed");
      }
    }
  });
  setTelemetrySink(client.sink);
  try {
    const result = await run();
    await client.flush();
    if (failed) {
      process.stdout.write("eval ingest failed\n");
    }
    return result;
  } finally {
    setTelemetrySink(null);
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function publishEvalCases(record: ExperimentRecord): Promise<void> {
  const url = process.env.HOSHI_EVAL_INGEST_URL?.trim() ?? "";
  if (!url) {
    process.stdout.write("eval ingest skipped\n");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "hoshi-eval-"));
  writeFileSync(join(dir, "telemetry.json"), `${JSON.stringify({ deviceId: "eval", launched: true })}\n`);
  let failed = false;
  const client = createTelemetry({
    dir,
    version: "eval",
    os: platform(),
    arch: arch(),
    locale: "zh-CN",
    getSettings: () => ({
      enabled: true,
      shareScenes: false,
      endpoint: url,
      token: process.env.HOSHI_EVAL_INGEST_TOKEN?.trim() ?? ""
    }),
    fetchImpl: async (input, init) => {
      try {
        const response = await fetch(input, init);
        if (!response.ok) {
          failed = true;
        }
        return response;
      } catch {
        failed = true;
        throw new Error("eval ingest failed");
      }
    }
  });
  setTelemetrySink(client.sink);
  try {
    for (const draft of evalCaseDrafts(record)) {
      client.sink.record(draft);
    }
    await client.flush();
    if (failed) {
      process.stdout.write("eval ingest failed\n");
    }
  } catch {
    process.stdout.write("eval ingest failed\n");
  } finally {
    setTelemetrySink(null);
    rmSync(dir, { recursive: true, force: true });
  }
}
