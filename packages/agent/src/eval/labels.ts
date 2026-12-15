import type { KbEvalCase, KbEvalDoc } from "../knowledge/eval";
import type { TurnCase } from "./turns";

export interface EvalLabel {
  id: string;
  kind: "turn" | "kb";
  text: string;
  corpus?: "none" | "mit6" | "cat" | null;
  workspace?: "desk" | null;
  expect: TurnCase["expect"] & { expectEmpty?: boolean; expectDocTitle?: string };
  docTitle?: string | null;
  docText?: string | null;
}

export async function loadEvalLabels(fetchImpl: typeof fetch = fetch): Promise<EvalLabel[] | null> {
  const url = process.env.HOSHI_EVAL_LABELS_URL?.trim() ?? "";
  if (!url) {
    return null;
  }
  const token = process.env.HOSHI_EVAL_INGEST_TOKEN?.trim() ?? "";
  let response: Response;
  try {
    response = await fetchImpl(new URL("/v1/eval/labels", url), {
      headers: { authorization: `Bearer ${token}` }
    });
  } catch {
    throw new Error("eval labels failed");
  }
  if (!response.ok) {
    throw new Error("eval labels failed");
  }
  const body = (await response.json()) as { labels?: unknown };
  if (!body || !Array.isArray(body.labels)) {
    throw new Error("eval labels failed");
  }
  return body.labels as EvalLabel[];
}

export function turnLabels(labels: EvalLabel[]): TurnCase[] {
  return labels
    .filter((item) => item.kind === "turn")
    .map((item) => ({
      id: item.id,
      input: item.text,
      corpus: item.corpus ?? "none",
      ...(item.workspace === "desk" ? { workspace: "desk" as const } : {}),
      expect: item.expect
    }));
}

export function buildLatestKb(labels: EvalLabel[]): { documents: KbEvalDoc[]; cases: KbEvalCase[] } {
  const documents = new Map<string, string>();
  const cases: KbEvalCase[] = [];
  for (const item of labels) {
    if (item.kind !== "kb") {
      continue;
    }
    if (item.expect.expectEmpty === true) {
      cases.push({ id: item.id, query: item.text, expectEmpty: true });
      continue;
    }
    const title = item.docTitle ?? item.expect.expectDocTitle ?? "";
    const text = item.docText ?? "";
    if (!title || !text) {
      throw new Error("eval labels failed");
    }
    documents.set(title, text);
    cases.push({ id: item.id, query: item.text, expectDocTitle: title });
  }
  return {
    documents: [...documents].map(([title, text]) => ({ title, text })),
    cases
  };
}
