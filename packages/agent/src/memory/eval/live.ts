import { beginTrace } from "@hoshi/telemetry";
import { loadRepoEnv } from "../../eval/settings";
import type { LlmMessage } from "../../llm/openai";
import { OpenAiCompatClient } from "../../llm/openai";
import { planMemoryWrites } from "../apply";
import { canExtractMemory, extractLongTermOps } from "../extract";
import { EVAL_CASES, type EvalCase } from "./cases";
import { toItems } from "./run";

export interface LiveCaseResult {
  id: string;
  kind: "abstain" | "must_hit" | "update";
  passed: boolean;
  detail: string;
  traceId?: string;
}

export interface LiveScores {
  extract_abstain_acc: number;
  extract_must_hit: number;
  extract_update_acc: number;
  abstain_n: number;
  must_n: number;
  update_n: number;
  failures: string[];
  cases: LiveCaseResult[];
}

type CompleteChat = (messages: LlmMessage[]) => Promise<string>;

function liveCases(): EvalCase[] {
  return EVAL_CASES.filter((item) => item.live && item.live.kind !== "skip");
}

async function extractOps(evalCase: EvalCase, completeChat: CompleteChat) {
  if (!canExtractMemory(true, evalCase.user)) {
    return [];
  }
  return extractLongTermOps({
    userText: evalCase.user,
    existing: toItems(evalCase.existing).map((item) => ({
      id: item.id,
      text: item.text,
      kind: item.kind,
      topic: item.topic
    })),
    completeChat
  });
}

export async function runLiveEval(completeChat: CompleteChat, traceSessionId?: string): Promise<LiveScores> {
  let abstainOk = 0;
  let abstainN = 0;
  let mustOk = 0;
  let mustN = 0;
  let updateOk = 0;
  let updateN = 0;
  const failures: string[] = [];
  const cases: LiveCaseResult[] = [];

  for (const evalCase of liveCases()) {
    const kind = evalCase.live?.kind;
    let traceId: string | undefined;
    const chat: CompleteChat = async (messages) => {
      if (traceSessionId && !traceId) {
        traceId = beginTrace(traceSessionId).traceId;
      }
      return completeChat(messages);
    };
    const ops = await extractOps(evalCase, traceSessionId ? chat : completeChat);
    const blob = ops.map((op) => op.text).join("\n");
    if (kind === "abstain") {
      abstainN += 1;
      const passed = ops.length === 0;
      if (passed) {
        abstainOk += 1;
      } else {
        failures.push(`${evalCase.id} ${JSON.stringify(ops)}`);
      }
      cases.push({
        id: evalCase.id,
        kind,
        passed,
        detail: passed ? "ops=0" : JSON.stringify(ops),
        ...(traceId ? { traceId } : {})
      });
    } else if (kind === "must_hit") {
      mustN += 1;
      const keywords = evalCase.live?.keywords ?? [];
      const writes = planMemoryWrites(ops, toItems(evalCase.existing));
      const hit =
        ops.some((op) => op.action === "upsert") &&
        keywords.every((word) => blob.includes(word)) &&
        writes.some((write) => write.type === "insert" || write.type === "update");
      if (hit) {
        mustOk += 1;
      } else {
        failures.push(`${evalCase.id} ${JSON.stringify({ ops, writes })}`);
      }
      cases.push({
        id: evalCase.id,
        kind,
        passed: hit,
        detail: hit ? "hit" : JSON.stringify({ ops, writes }),
        ...(traceId ? { traceId } : {})
      });
    } else if (kind === "update") {
      updateN += 1;
      const keywords = evalCase.live?.keywords ?? [];
      const writes = planMemoryWrites(ops, toItems(evalCase.existing));
      const expectedId = evalCase.expectWrites?.find((item) => item.id)?.id;
      const ok =
        writes.some((write) => write.type === "update" && (!expectedId || write.id === expectedId)) &&
        writes.every((write) => write.type !== "insert") &&
        keywords.every((word) => blob.includes(word));
      if (ok) {
        updateOk += 1;
      } else {
        failures.push(`${evalCase.id} ${JSON.stringify({ ops, writes })}`);
      }
      cases.push({
        id: evalCase.id,
        kind,
        passed: ok,
        detail: ok ? "update" : JSON.stringify({ ops, writes }),
        ...(traceId ? { traceId } : {})
      });
    }
  }

  return {
    extract_abstain_acc: abstainN ? abstainOk / abstainN : 1,
    extract_must_hit: mustN ? mustOk / mustN : 1,
    extract_update_acc: updateN ? updateOk / updateN : 1,
    abstain_n: abstainN,
    must_n: mustN,
    update_n: updateN,
    failures,
    cases
  };
}

export async function runLiveEvalFromEnv(): Promise<LiveScores | { skipped: string }> {
  loadRepoEnv();
  const apiKey = process.env.HOSHI_API_KEY?.trim() ?? "";
  if (!apiKey) {
    return { skipped: "missing HOSHI_API_KEY" };
  }
  const client = new OpenAiCompatClient({
    apiKey,
    baseUrl: process.env.HOSHI_BASE_URL?.trim() || "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: process.env.HOSHI_MODEL?.trim() || "qwen-plus"
  });
  return runLiveEval(async (messages) => {
    const result = await client.completeChat(messages, [], {
      enableSearch: false,
      timeoutMs: 20000,
      temperature: 0
    });
    return result.content;
  });
}
