import { describe, expect, it } from "vitest";
import { DEFAULT_HOSHI_SETTINGS, type KnowledgeSettings } from "@hoshi/shared";
import { runKbEval } from "../knowledge/eval";
import type { EmbeddingProvider } from "../knowledge/embedding";
import { buildLatestKb, loadEvalLabels, type EvalLabel } from "./labels";

function embedding(): EmbeddingProvider {
  return {
    modelKey: () => "fake:labels",
    async embed(texts: string[]): Promise<number[][]> {
      return texts.map((text) => [text.includes("猫") ? 1 : 0, text.includes("量子") ? 1 : 0]);
    }
  };
}

describe("eval labels", () => {
  it("地址空着不请求星见", async () => {
    const previous = process.env.HOSHI_EVAL_LABELS_URL;
    delete process.env.HOSHI_EVAL_LABELS_URL;
    let called = false;
    const labels = await loadEvalLabels(async () => {
      called = true;
      return new Response("{}", { status: 200 });
    });
    if (previous === undefined) {
      delete process.env.HOSHI_EVAL_LABELS_URL;
    } else {
      process.env.HOSHI_EVAL_LABELS_URL = previous;
    }
    expect(called).toBe(false);
    expect(labels).toBeNull();
  });

  it("地址不可用则失败", async () => {
    const previous = process.env.HOSHI_EVAL_LABELS_URL;
    process.env.HOSHI_EVAL_LABELS_URL = "http://127.0.0.1:9";
    await expect(loadEvalLabels(async () => new Response("no", { status: 500 }))).rejects.toThrow(/eval labels/);
    if (previous === undefined) {
      delete process.env.HOSHI_EVAL_LABELS_URL;
    } else {
      process.env.HOSHI_EVAL_LABELS_URL = previous;
    }
  });

  it("最新检索不并进固定 hit@k 分母", async () => {
    const label: EvalLabel = {
      id: "kb-trace",
      kind: "kb",
      text: "量子是什么",
      expect: { expectEmpty: true }
    };
    const latest = buildLatestKb([label]);
    expect(latest.cases).toEqual([{ id: "kb-trace", query: "量子是什么", expectEmpty: true }]);
    const fixed = await runKbEval({
      embedding: embedding(),
      settings: DEFAULT_HOSHI_SETTINGS.knowledge as KnowledgeSettings,
      documents: [{ title: "养猫手册", text: "猫砂需要每天清理。" }],
      cases: [
        { id: "q-fixed", query: "猫砂怎么清理", expectDocTitle: "养猫手册" },
        ...latest.cases
      ]
    });
    expect(fixed.total).toBe(1);
  });
});
