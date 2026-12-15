import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { UsagePurpose } from "@hoshi/shared";
import { OpenAiCompatClient } from "../llm/openai";
import type { LlmMessage } from "../llm/openai";
import { OpenAiCompatEmbedding } from "../knowledge/embedding";
import { KnowledgeService } from "../knowledge/service";
import { runKbEval } from "../knowledge/eval";
import { runRagasEval } from "../knowledge/ragas";
import { loadVecExtension } from "../knowledge/schema";
import { migrateDb } from "../storage/db";
import { runLiveEval } from "../memory/eval/live";
import { scoreInjectEmbedded, scoreRouter, skippedMetric } from "./evaluators";
import { withEvalSink } from "./ingest";
import { buildLatestKb, loadEvalLabels } from "./labels";
import { loadInjectDataset, loadKbCorpus, loadKbQrels, loadRouterDataset } from "./load";
import {
  EVAL_EMBEDDING_MODEL,
  EVAL_SEARCH_PIN,
  pinnedKnowledgeSettings,
  resolveApiKey,
  resolveBaseUrl,
  resolveChatModel
} from "./settings";
import type { CaseResult, ExperimentRecord, EvalTier, FailureRow, MetricScore } from "./types";

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.message === "模型请求超时";
}

async function withTimeoutRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      if (!isTimeoutError(error) || i === attempts - 1) {
        throw error;
      }
    }
  }
  throw last;
}

function completeChat(client: OpenAiCompatClient, temperature?: number, purpose?: UsagePurpose) {
  return async (messages: LlmMessage[]): Promise<string> => {
    const response = await withTimeoutRetry(() =>
      client.completeChat(messages, [], { enableSearch: false, timeoutMs: 60000, temperature, purpose })
    );
    return response.content;
  };
}

function vecAvailable(): boolean {
  const db = new DatabaseSync(":memory:", { allowExtension: true });
  const ok = loadVecExtension(db);
  db.close();
  return ok;
}

export async function runExperiment(tier: EvalTier): Promise<ExperimentRecord> {
  const router = loadRouterDataset();
  const inject = loadInjectDataset();
  const corpus = loadKbCorpus();
  const qrels = loadKbQrels();
  const datasets = [
    { name: router.name, version: router.version, n: router.cases.length },
    { name: inject.name, version: inject.version, n: inject.cases.length }
  ];
  if (tier === "live") {
    datasets.push(
      { name: corpus.name, version: corpus.version, n: corpus.documents.length },
      { name: qrels.name, version: qrels.version, n: qrels.cases.length }
    );
  }

  const metrics: Record<string, MetricScore> = {};
  const failures: FailureRow[] = [];
  const cases: CaseResult[] = [];

  const routerScores = scoreRouter(router.cases);
  Object.assign(metrics, routerScores.metrics);
  failures.push(...routerScores.failures);
  cases.push(...routerScores.cases);

  metrics["memory.inject.precision"] = skippedMetric("code", "needs embeddings", inject.cases.length);
  metrics["memory.inject.recall"] = skippedMetric("code", "needs embeddings", inject.cases.length);

  const record: ExperimentRecord = {
    experimentId: `eval-${randomUUID()}`,
    createdAt: new Date().toISOString(),
    tier,
    datasets,
    search: EVAL_SEARCH_PIN,
    metrics,
    failures,
    cases
  };

  if (tier !== "live") {
    return record;
  }

  const labels = await loadEvalLabels();
  const latestKb = labels?.filter((item) => item.kind === "kb") ?? [];
  if (labels) {
    process.stdout.write(`最新检索=${latestKb.length}\n`);
  }

  const apiKey = resolveApiKey();
  const chatModel = resolveChatModel();
  record.chatModel = chatModel;
  record.embeddingModel = EVAL_EMBEDDING_MODEL;

  if (!apiKey) {
    const skip = "missing HOSHI_API_KEY";
    metrics["memory.extract.abstain"] = skippedMetric("model", skip);
    metrics["memory.extract.must_hit"] = skippedMetric("model", skip);
    metrics["memory.extract.update"] = skippedMetric("model", skip);
    metrics["kb.hit_at_k"] = skippedMetric("code", skip);
    metrics["kb.mrr"] = skippedMetric("code", skip);
    metrics["ragas.faithfulness"] = skippedMetric("model", skip);
    metrics["ragas.answer_relevancy"] = skippedMetric("model", skip);
    metrics["ragas.context_relevancy"] = skippedMetric("model", skip);
    return record;
  }

  const client = new OpenAiCompatClient({
    apiKey,
    baseUrl: resolveBaseUrl(),
    model: chatModel
  });

  const traceSessionId = process.env.HOSHI_EVAL_INGEST_URL?.trim() ? `eval:${record.experimentId}` : undefined;

  try {
    const memory = await withEvalSink(() => runLiveEval(completeChat(client, 0, "extract"), traceSessionId));
    metrics["memory.extract.abstain"] = {
      value: memory.extract_abstain_acc,
      n: memory.abstain_n,
      kind: "model"
    };
    metrics["memory.extract.must_hit"] = {
      value: memory.extract_must_hit,
      n: memory.must_n,
      kind: "model"
    };
    metrics["memory.extract.update"] = {
      value: memory.extract_update_acc,
      n: memory.update_n,
      kind: "model"
    };
    for (const line of memory.failures) {
      failures.push({ id: "memory_live", metric: "memory.extract", reason: line });
    }
    for (const row of memory.cases) {
      cases.push({
        id: row.id,
        suite: "memory-extract",
        status: row.passed ? "passed" : "failed",
        assertions: [{ name: row.kind, passed: row.passed, detail: row.detail }],
        ...(row.traceId ? { traceId: row.traceId } : {})
      });
    }
  } catch (error) {
    const skip = error instanceof Error ? error.message : String(error);
    metrics["memory.extract.abstain"] = skippedMetric("model", skip);
    metrics["memory.extract.must_hit"] = skippedMetric("model", skip);
    metrics["memory.extract.update"] = skippedMetric("model", skip);
    failures.push({ id: "memory_live", metric: "memory.extract", reason: skip });
  }

  const embedding = new OpenAiCompatEmbedding(client, () => ({
    model: EVAL_EMBEDDING_MODEL,
    apiKey: "",
    baseUrl: ""
  }));

  try {
    const injectScores = await scoreInjectEmbedded(inject.cases, embedding);
    Object.assign(metrics, injectScores.metrics);
    failures.push(...injectScores.failures);
    cases.push(...injectScores.cases);
  } catch (error) {
    const skip = error instanceof Error ? error.message : String(error);
    metrics["memory.inject.precision"] = skippedMetric("code", skip, inject.cases.length);
    metrics["memory.inject.recall"] = skippedMetric("code", skip, inject.cases.length);
    failures.push({ id: "memory_inject", metric: "memory.inject.recall", reason: skip });
  }

  if (!vecAvailable()) {
    const skip = "sqlite-vec unavailable";
    metrics["kb.hit_at_k"] = skippedMetric("code", skip, qrels.cases.length);
    metrics["kb.mrr"] = skippedMetric("code", skip, qrels.cases.length);
  } else {
    const retrieval = await withEvalSink(() =>
      runKbEval({
        embedding,
        settings: pinnedKnowledgeSettings(),
        documents: corpus.documents,
        cases: qrels.cases.map((item) => ({
          id: item.id,
          query: item.query,
          expectDocTitle: item.expectDocTitle
        })),
        topK: EVAL_SEARCH_PIN.topK,
        traceSessionId
      })
    );
    metrics["kb.hit_at_k"] = { value: retrieval.hitAtK, n: retrieval.total, kind: "code" };
    metrics["kb.mrr"] = { value: retrieval.mrr, n: retrieval.total, kind: "code" };
    for (const row of retrieval.rows) {
      if (!row.passed) {
        failures.push({ id: row.id, metric: "kb.hit_at_k", reason: row.detail });
      }
      cases.push({
        id: row.id,
        suite: "kb",
        status: row.passed ? "passed" : "failed",
        assertions: [{ name: "hit", passed: row.passed, detail: row.detail }],
        ...(row.traceId ? { traceId: row.traceId } : {})
      });
    }
  }

  const db = new DatabaseSync(":memory:", { allowExtension: true });
  migrateDb(db);
  const service = new KnowledgeService(db, embedding, pinnedKnowledgeSettings());
  const collection = await service.createCollection("eval");
  for (const doc of corpus.documents) {
    await service.ingestDocument({
      collectionId: collection.id,
      title: doc.title,
      sourceName: "",
      mime: "text/plain",
      text: doc.text
    });
  }
  await service.flushQueue();
  try {
    const ragas = await runRagasEval({
      service,
      completeChat: completeChat(client, 0),
      cases: qrels.cases.map((item) => ({ id: item.id, query: item.query })),
      topK: EVAL_SEARCH_PIN.topK
    });
    if (ragas.cases.length === 0) {
      const skip = ragas.skipped[0]?.reason || "ragas 全部失败";
      metrics["ragas.faithfulness"] = skippedMetric("model", skip, qrels.cases.length);
      metrics["ragas.answer_relevancy"] = skippedMetric("model", skip, qrels.cases.length);
      metrics["ragas.context_relevancy"] = skippedMetric("model", skip, qrels.cases.length);
    } else {
      metrics["ragas.faithfulness"] = {
        value: ragas.avgFaithfulness,
        n: ragas.cases.length,
        kind: "model"
      };
      metrics["ragas.answer_relevancy"] = {
        value: ragas.avgAnswerRelevance,
        n: ragas.cases.length,
        kind: "model"
      };
      metrics["ragas.context_relevancy"] = {
        value: ragas.avgContextRelevance,
        n: ragas.cases.length,
        kind: "model"
      };
    }
    for (const row of ragas.cases) {
      cases.push({
        id: row.id,
        suite: "ragas",
        status: "passed",
        assertions: [],
        scores: {
          faithfulness: row.faithfulness,
          contextRelevance: row.contextRelevance,
          answerRelevance: row.answerRelevance
        }
      });
    }
    for (const row of ragas.skipped) {
      failures.push({ id: row.id, metric: "ragas", reason: row.reason });
      cases.push({
        id: row.id,
        suite: "ragas",
        status: "error",
        assertions: [{ name: "error", passed: false, detail: row.reason }]
      });
    }
  } catch (error) {
    const skip = error instanceof Error ? error.message : String(error);
    metrics["ragas.faithfulness"] = skippedMetric("model", skip, qrels.cases.length);
    metrics["ragas.answer_relevancy"] = skippedMetric("model", skip, qrels.cases.length);
    metrics["ragas.context_relevancy"] = skippedMetric("model", skip, qrels.cases.length);
    failures.push({ id: "ragas", metric: "ragas", reason: skip });
  }
  db.close();

  if (latestKb.length > 0) {
    if (!vecAvailable()) {
      cases.push({
        id: "kb-latest",
        suite: "kb-latest",
        status: "failed",
        assertions: [{ name: "hit", passed: false, detail: "sqlite-vec unavailable" }]
      });
    } else {
      const built = buildLatestKb(latestKb);
      const latest = await runKbEval({
        embedding,
        settings: pinnedKnowledgeSettings(),
        documents: built.documents,
        cases: built.cases,
        topK: EVAL_SEARCH_PIN.topK
      });
      const emptyIds = new Set(built.cases.filter((item) => item.expectEmpty).map((item) => item.id));
      for (const row of latest.rows) {
        cases.push({
          id: row.id,
          suite: "kb-latest",
          status: row.passed ? "passed" : "failed",
          assertions: [{ name: emptyIds.has(row.id) ? "false_hit" : "hit", passed: row.passed, detail: row.detail }]
        });
      }
    }
  }
  return record;
}
