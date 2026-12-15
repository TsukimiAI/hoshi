import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { arch, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { EMOTIONS, DEFAULT_HOSHI_SETTINGS, type AgentEvent, type ChatMessage, type Emotion } from "@hoshi/shared";
import { beginTrace, createTelemetry, setTelemetrySink } from "@hoshi/telemetry";
import { runSessionChat, whenMemoryExtractIdle } from "../chatTurn";
import { whenCompactionIdle } from "../sessionContext";
import type { EmbeddingProvider } from "../knowledge/embedding";
import { KnowledgeService } from "../knowledge/service";
import { KnowledgeToolHost } from "../knowledge/tool";
import { OpenAiCompatClient } from "../llm/openai";
import type { PersonaConfig } from "../persona";
import type { PluginHost } from "../plugins/types";
import { migrateDb } from "../storage/db";
import { MemoryRepo } from "../storage/memoryRepo";
import { SessionRepo } from "../storage/sessionRepo";
import { AgentRuntime } from "../runtime";
import { loadEvalLabels, turnLabels } from "./labels";
import { loadKbCorpus } from "./load";
import { pinnedKnowledgeSettings, resolveApiKey, resolveBaseUrl, resolveChatModel } from "./settings";
import type { CaseAssertion, CaseResult, ExperimentRecord, TurnEvidence } from "./types";
import { EVAL_SEARCH_PIN } from "./settings";

export interface TurnExpect {
  webSearchMin?: number;
  webSearchMax?: number;
  webSearchContains?: string;
  memoryEmpty?: boolean;
  memoryExcludes?: string;
  memoryIncludes?: string;
  knowledgeDetail?: string;
  replyExcludes?: string | string[];
}

export interface TurnCase {
  id: string;
  input: string;
  prior?: string[];
  corpus: "none" | "mit6" | "cat";
  workspace?: "desk";
  webFails?: boolean;
  expect: TurnExpect;
}

const TURN_REPEAT = 3;

export interface TurnDataset {
  name: string;
  version: string;
  cases: TurnCase[];
}

export function loadTurnDataset(): TurnDataset {
  return JSON.parse(readFileSync(join(__dirname, "datasets", "turns.json"), "utf8")) as TurnDataset;
}

export function turnEmbedding(): EmbeddingProvider {
  return {
    modelKey: () => "fake:turns",
    async embed(texts: string[]): Promise<number[][]> {
      return texts.map((text) => {
        const lecture = /MIT6|BSS/i.test(text) ? 1 : 0;
        const cat = text.includes("猫") ? 1 : 0;
        return [lecture, cat];
      });
    }
  };
}

function assertion(name: string, passed: boolean, detail: string): CaseAssertion {
  return { name, passed, detail };
}

export function gradeTurn(input: {
  events: AgentEvent[];
  memories: string[];
  reply: string;
  expect: TurnExpect;
}): CaseAssertion[] {
  const searches = input.events
    .filter((event) => event.event === "progress" && event.data.phase === "tool_start" && event.data.name === "web_search")
    .map((event) => (event.event === "progress" ? event.data.detail ?? "" : ""));
  const knowledge = [...input.events]
    .reverse()
    .find((event) => event.event === "progress" && event.data.phase === "tool_done" && event.data.name === "知识库");
  const knowledgeDetail = knowledge && knowledge.event === "progress" ? knowledge.data.detail ?? "" : "";
  const rows: CaseAssertion[] = [];
  const expect = input.expect;
  if (typeof expect.webSearchMax === "number") {
    rows.push(assertion("web_search", searches.length <= expect.webSearchMax, `count=${searches.length}`));
  }
  if (typeof expect.webSearchMin === "number") {
    rows.push(assertion("web_search", searches.length >= expect.webSearchMin, `count=${searches.length}`));
  }
  if (expect.webSearchContains) {
    const needle = expect.webSearchContains;
    rows.push(
      assertion(
        "web_search_detail",
        searches.some((detail) => detail.includes(needle)),
        searches.join(" | ") || "无"
      )
    );
  }
  if (expect.memoryEmpty) {
    rows.push(assertion("memory", input.memories.length === 0, input.memories.join(" | ") || "空"));
  }
  if (expect.memoryExcludes) {
    const needle = expect.memoryExcludes;
    rows.push(
      assertion(
        "memory",
        input.memories.every((text) => !text.includes(needle)),
        input.memories.join(" | ") || "空"
      )
    );
  }
  if (expect.memoryIncludes) {
    const needle = expect.memoryIncludes;
    rows.push(
      assertion(
        "memory",
        input.memories.some((text) => text.includes(needle)),
        input.memories.join(" | ") || "空"
      )
    );
  }
  if (expect.knowledgeDetail) {
    rows.push(assertion("knowledge", knowledgeDetail === expect.knowledgeDetail, knowledgeDetail || "无"));
  }
  if (expect.replyExcludes) {
    const needles = Array.isArray(expect.replyExcludes) ? expect.replyExcludes : [expect.replyExcludes];
    const hit = needles.find((needle) => input.reply.includes(needle));
    rows.push(assertion("reply", !hit, input.reply.slice(0, 200)));
  }
  return rows;
}

function persona(): PersonaConfig {
  const sprites = Object.fromEntries(EMOTIONS.map((emotion) => [emotion, ""])) as Record<Emotion, string>;
  return {
    id: "eval",
    name: "星奈",
    systemPrompt: "你是星奈。",
    defaultEmotion: "normal",
    thinkingEmotion: "expect",
    emotions: [...EMOTIONS],
    sprites,
    userTitle: "老师",
    charName: "星奈"
  };
}

export function combineRepeats(attempts: CaseResult[]): CaseResult {
  const first = attempts[0];
  if (!first) {
    throw new Error("没有评测次数");
  }
  const repeat = attempts.length;
  if (attempts.every((item) => item.status === "error")) {
    return {
      ...first,
      evidence: first.evidence ? { ...first.evidence, repeat } : undefined
    };
  }
  const passed = attempts.filter((item) => item.status === "passed").length;
  const status = passed >= 2 ? "passed" : "failed";
  const sample =
    (status === "passed"
      ? attempts.find((item) => item.status === "passed")
      : attempts.find((item) => item.status === "failed")) ?? first;
  const durationMs = attempts.reduce((sum, item) => sum + (item.evidence?.durationMs ?? 0), 0);
  const tokens = attempts.reduce((sum, item) => sum + (item.evidence?.tokens ?? 0), 0);
  const assertions =
    sample.status === status
      ? sample.assertions
      : [{ name: "repeat", passed: false, detail: `passed=${passed}/${repeat}` }];
  return {
    ...sample,
    status,
    assertions,
    evidence: sample.evidence ? { ...sample.evidence, durationMs, tokens, repeat } : { ...emptyEvidence(repeat), durationMs, tokens }
  };
}

function emptyEvidence(repeat: number): TurnEvidence {
  return {
    webSearch: [],
    knowledgeDetail: "",
    memories: [],
    reply: "",
    durationMs: 0,
    tokens: 0,
    repeat
  };
}

function plugins(service: KnowledgeService, webFails: boolean): PluginHost {
  const knowledge = new KnowledgeToolHost(service);
  const web = {
    type: "function" as const,
    function: {
      name: "web_search",
      description: "搜索网页",
      parameters: { type: "object", properties: { queries: { type: "array" } } }
    }
  };
  return {
    tools: () => [...knowledge.tools(), web],
    execute: async (name, args) => {
      if (name === "web_search") {
        if (webFails) {
          throw new Error("network down");
        }
        return "已检索";
      }
      return knowledge.execute(name, args);
    }
  };
}

function replyOf(events: AgentEvent[]): string {
  return events
    .filter((event) => event.event === "sentence")
    .map((event) => (event.event === "sentence" ? event.data.text : ""))
    .join("");
}

function tokensOf(events: AgentEvent[]): number {
  const done = [...events].reverse().find((event) => event.event === "done");
  const usage = done && done.event === "done" ? done.data.usage : undefined;
  if (!usage) {
    return 0;
  }
  return usage.promptTokens + usage.completionTokens;
}

function evidenceOf(
  events: AgentEvent[],
  memories: string[],
  reply: string,
  started: number,
  traceId: string,
  repeat: number
): TurnEvidence {
  const webSearch = events
    .filter((event) => event.event === "progress" && event.data.phase === "tool_start" && event.data.name === "web_search")
    .map((event) => (event.event === "progress" ? event.data.detail ?? "" : ""));
  const knowledge = [...events]
    .reverse()
    .find((event) => event.event === "progress" && event.data.phase === "tool_done" && event.data.name === "知识库");
  return {
    webSearch,
    knowledgeDetail: knowledge && knowledge.event === "progress" ? knowledge.data.detail ?? "" : "",
    memories,
    reply: reply.slice(0, 200),
    durationMs: Date.now() - started,
    tokens: tokensOf(events),
    repeat,
    traceId
  };
}

async function runOne(
  evalCase: TurnCase,
  llm: OpenAiCompatClient,
  experimentId: string,
  suite: CaseResult["suite"] = "turns"
): Promise<CaseResult> {
  const db = new DatabaseSync(":memory:", { allowExtension: true });
  migrateDb(db);
  const started = Date.now();
  try {
    const settings = pinnedKnowledgeSettings();
    const service = new KnowledgeService(db, turnEmbedding(), settings);
    const corpus = loadKbCorpus();
    const title = evalCase.corpus === "mit6" ? "MIT6" : evalCase.corpus === "cat" ? "养猫手册" : "";
    const doc = corpus.documents.find((item) => item.title === title);
    if (title && !doc) {
      return {
        id: evalCase.id,
        suite,
        status: "error",
        assertions: [{ name: "error", passed: false, detail: `缺少语料 ${title}` }]
      };
    }
    if (doc) {
      const collection = await service.createCollection("eval");
      await service.ingestDocument({
        collectionId: collection.id,
        title: doc.title,
        sourceName: "",
        mime: "text/plain",
        text: doc.text
      });
      await service.flushQueue();
    }
    const host = plugins(service, evalCase.webFails === true);
    const names = host.tools().map((tool) => tool.function.name);
    if (!names.includes("search_knowledge") || !names.includes("web_search")) {
      return {
        id: evalCase.id,
        suite,
        status: "error",
        assertions: [{ name: "error", passed: false, detail: "未启用" }]
      };
    }
    const repo = new SessionRepo(db);
    const memoryRepo = new MemoryRepo(db);
    const session = await repo.createSession("eval", evalCase.workspace === "desk" ? "desk" : "chat");
    const evalSession = `eval:${experimentId}`;
    const frame = beginTrace(evalSession);
    const runtime = new AgentRuntime({ persona: persona(), llm, plugins: host });
    const messages = [...(evalCase.prior ?? []), evalCase.input];
    let history: ChatMessage[] = [];
    let events: AgentEvent[] = [];
    for (const message of messages) {
      const turnEvents: AgentEvent[] = [];
      for await (const event of runSessionChat({
        repo,
        memoryRepo,
        runtime,
        llm,
        chatSettings: { ...DEFAULT_HOSHI_SETTINGS.chat, memoryAutoWrite: true },
        sessionId: session.id,
        traceSessionId: evalSession,
        message,
        history,
        workspace: evalCase.workspace
      })) {
        turnEvents.push(event);
      }
      await whenMemoryExtractIdle();
      await whenCompactionIdle();
      history = [
        ...history,
        { role: "user", content: message },
        { role: "assistant", content: replyOf(turnEvents) }
      ];
      events = turnEvents;
    }
    const memories = (await memoryRepo.listActive()).map((item) => item.text);
    const reply = replyOf(events);
    const assertions = gradeTurn({ events, memories, reply, expect: evalCase.expect });
    const failed = assertions.some((row) => !row.passed);
    return {
      id: evalCase.id,
      suite,
      status: failed ? "failed" : "passed",
      assertions,
      evidence: evidenceOf(events, memories, reply, started, frame.traceId, 1)
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      id: evalCase.id,
      suite,
      status: "error",
      assertions: [{ name: "error", passed: false, detail }]
    };
  } finally {
    db.close();
  }
}

async function publishTurns(run: () => Promise<CaseResult[]>): Promise<CaseResult[]> {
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
      shareScenes: true,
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
    const cases = await run();
    await client.flush();
    if (failed) {
      process.stdout.write("eval ingest failed\n");
    }
    return cases;
  } finally {
    setTelemetrySink(null);
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function runTurnEval(): Promise<ExperimentRecord> {
  const dataset = loadTurnDataset();
  const labels = await loadEvalLabels();
  const latest = labels ? turnLabels(labels) : [];
  if (labels) {
    process.stdout.write(`最新守门=${latest.length}\n`);
  }
  const apiKey = resolveApiKey();
  const chatModel = resolveChatModel();
  const experimentId = `eval-${randomUUID()}`;
  const missing = dataset.cases.map(
    (item): CaseResult => ({
      id: item.id,
      suite: "turns",
      status: "error",
      assertions: [{ name: "error", passed: false, detail: "missing HOSHI_API_KEY" }]
    })
  );
  const cases = apiKey
    ? await publishTurns(async () => {
        const client = new OpenAiCompatClient({
          apiKey,
          baseUrl: resolveBaseUrl(),
          model: chatModel
        });
        const rows: CaseResult[] = [];
        const grade = async (item: TurnCase, suite: CaseResult["suite"]): Promise<void> => {
          const attempts: CaseResult[] = [];
          for (let i = 0; i < TURN_REPEAT; i += 1) {
            attempts.push(await runOne(item, client, experimentId, suite));
          }
          rows.push(combineRepeats(attempts));
        };
        for (const item of dataset.cases) {
          await grade(item, "turns");
        }
        for (const item of latest) {
          await grade(item, "turns-latest");
        }
        return rows;
      })
    : missing;
  return {
    experimentId,
    createdAt: new Date().toISOString(),
    tier: "turns",
    datasets: [{ name: dataset.name, version: dataset.version, n: dataset.cases.length }],
    chatModel,
    embeddingModel: "fake:turns",
    search: EVAL_SEARCH_PIN,
    metrics: {},
    failures: cases
      .filter((item) => item.status === "failed")
      .map((item) => ({
        id: item.id,
        metric: "turns",
        reason: item.assertions
          .filter((row) => !row.passed)
          .map((row) => row.detail)
          .join("; ")
      })),
    cases
  };
}
