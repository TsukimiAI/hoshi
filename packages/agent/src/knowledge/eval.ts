import { DatabaseSync } from "node:sqlite";
import { beginTrace } from "@hoshi/telemetry";
import type { KnowledgeSettings } from "@hoshi/shared";
import { migrateDb } from "../storage/db";
import type { EmbeddingProvider } from "./embedding";
import { isKnowledgeHitOnTopic } from "./relevance";
import { KnowledgeService } from "./service";

export interface KbEvalDoc {
  title: string;
  text: string;
}

export interface KbEvalCase {
  id?: string;
  query: string;
  expectDocTitle?: string;
  expectEmpty?: boolean;
  paraphrase?: boolean;
  heldOut?: boolean;
}

export interface KbEvalRow {
  id: string;
  passed: boolean;
  detail: string;
  traceId?: string;
}

export interface KbEvalResult {
  hitAtK: number;
  mrr: number;
  total: number;
  falseHit: number;
  paraphrase: number;
  failures: string[];
  rows: KbEvalRow[];
}

export async function runKbEval(opts: {
  embedding: EmbeddingProvider;
  settings: KnowledgeSettings;
  documents: KbEvalDoc[];
  cases: KbEvalCase[];
  topK?: number;
  traceSessionId?: string;
}): Promise<KbEvalResult> {
  const db = new DatabaseSync(":memory:", { allowExtension: true });
  migrateDb(db);
  const service = new KnowledgeService(db, opts.embedding, opts.settings);
  const collection = await service.createCollection("eval");
  for (const doc of opts.documents) {
    await service.ingestDocument({
      collectionId: collection.id,
      title: doc.title,
      sourceName: "",
      mime: "text/plain",
      text: doc.text
    });
  }
  await service.flushQueue();

  const topK = opts.topK ?? opts.settings.search.topK;
  let rrSum = 0;
  let hits = 0;
  let positive = 0;
  let falseHit = 0;
  let paraphraseHits = 0;
  let paraphraseN = 0;
  const failures: string[] = [];
  const rows: KbEvalRow[] = [];
  for (const testCase of opts.cases) {
    const traceId = opts.traceSessionId ? beginTrace(opts.traceSessionId).traceId : undefined;
    const results = await service.search(testCase.query, { topK });
    const actual = results.map((hit) => hit.documentTitle).join(", ") || "无";
    if (testCase.expectEmpty) {
      const onTopic = results.filter((hit) =>
        isKnowledgeHitOnTopic(testCase.query, `${hit.documentTitle}\n${hit.text}`)
      );
      const passed = onTopic.length === 0;
      const actualOnTopic = onTopic.map((hit) => hit.documentTitle).join(", ") || "无";
      const detail = `${testCase.query} -> 空（实际: ${actualOnTopic}）`;
      if (!passed) {
        falseHit += 1;
        failures.push(detail);
      }
      rows.push({ id: testCase.id || testCase.query, passed, detail, ...(traceId ? { traceId } : {}) });
      continue;
    }
    if (testCase.paraphrase) {
      paraphraseN += 1;
      const rank = results.findIndex((hit) => hit.documentTitle === testCase.expectDocTitle);
      const passed = rank >= 0;
      const detail = `${testCase.heldOut ? "held-out " : ""}${testCase.query} -> ${testCase.expectDocTitle}（实际: ${actual}）`;
      if (passed) {
        paraphraseHits += 1;
      } else {
        failures.push(detail);
      }
      rows.push({ id: testCase.id || testCase.query, passed, detail, ...(traceId ? { traceId } : {}) });
      continue;
    }
    positive += 1;
    const rank = results.findIndex((hit) => hit.documentTitle === testCase.expectDocTitle);
    const detail = `${testCase.query} -> ${testCase.expectDocTitle}（实际: ${actual}）`;
    const passed = rank >= 0;
    if (passed) {
      hits += 1;
      rrSum += 1 / (rank + 1);
    } else {
      failures.push(detail);
    }
    rows.push({ id: testCase.id || testCase.query, passed, detail, ...(traceId ? { traceId } : {}) });
  }
  db.close();
  return {
    hitAtK: positive > 0 ? hits / positive : 0,
    mrr: positive > 0 ? rrSum / positive : 0,
    total: positive,
    falseHit,
    paraphrase: paraphraseN > 0 ? paraphraseHits / paraphraseN : 1,
    failures,
    rows
  };
}
