import type { VisionIdentifyResult } from "./types";
import { appearanceQuery, capVerified, evidenceConfirms } from "./parse";

const SEARCH_TIMEOUT_MS = 8000;

export interface IdentityVerdict {
  result: VisionIdentifyResult;
  verified: boolean;
}

function withTimeout<T>(job: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([job, timeout]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

/**
 * 认出了名字才反查一次资料，用代码验收，不信模型自评。
 * 对不上就保留原来的低置信结论，绝不让检索覆盖「看到了什么」。
 */
export async function verifyIdentity(input: {
  result: VisionIdentifyResult;
  search?: (query: string) => Promise<string>;
  log: (phase: string, data: Record<string, unknown>) => void;
}): Promise<IdentityVerdict> {
  const { result, search, log } = input;
  if (result.kind !== "anime" || !result.name || !search) {
    return { result, verified: false };
  }
  const query = appearanceQuery(result);
  if (!query) {
    return { result, verified: false };
  }
  let evidence = "";
  log("verify_search", { query });
  try {
    evidence = await withTimeout(search(query), SEARCH_TIMEOUT_MS, "");
  } catch (error) {
    log("verify_search", {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    });
    return { result, verified: false };
  }
  if (!evidence.trim() || evidence.startsWith("联网失败")) {
    log("verify_search", { ok: false, message: evidence.slice(0, 80) });
    return { result, verified: false };
  }
  if (!evidenceConfirms(result, evidence, result.name)) {
    log("verify_reject", { name: result.name, head: evidence.slice(0, 160) });
    return { result, verified: false };
  }
  log("verify_ok", { name: result.name, chars: evidence.length });
  return {
    result: { ...result, alt: "", confidence: capVerified(result.confidence) },
    verified: true
  };
}
