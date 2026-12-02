import type { HoshiSettings } from "@hoshi/shared";
import { EMOTION_STATE_MARKER } from "./emotionState";
import type { LlmMessage, OpenAiCompatClient } from "./llm/openai";
import type { PersonaConfig } from "./persona";
import { EMOTION_MARK_RE } from "./sentence";

const EXPRESSION_TIMEOUT_MS = 5000;
const EXPRESSION_MAX_RATIO = 1.6;
/** key 填错时别每句都打一次 401：冷却一段时间再试，期间直接走原文。 */
const EXPRESSION_AUTH_COOLDOWN_MS = 60_000;

const EXPRESSION_PROMPT = `你在把一个桌宠角色的台词改写成更贴人设的说法。

要求：
1. 只改措辞与语气，不改事实。数字、金额、时间、日期、专有名词、代码、命令、文件名、路径、链接一律原样保留。
2. 不增删信息，不补充原文没有的设定、经历、承诺，也不要添加原文没有的叮嘱。
3. 长度与原句相当，最多略长一点；不要扩写成大段独白。
4. 原文有多句时逐句对应改写：句数不变、顺序不变，不要合并或另起一句。
5. 句末标点（。！？…～）必须原样保留，不得删掉或改写，否则句子会粘成一段。
6. 只输出台词正文：不要旁白、不要动作描写、不要括号说明、不要引号包裹、不要解释。
7. 不要输出任何情绪标记（例如 ⟦happy⟧ 或 ～happy～），情绪由系统另行处理。句末的语气「～」不是情绪标记，照原样留着。
8. 原文已经合适时可以几乎不改。`;

export interface ExpressionConfig {
  model: string;
  baseUrl: string;
  apiKey: string;
}

function logExpression(phase: string, data: Record<string, unknown>): void {
  console.error(JSON.stringify({ src: "hoshi.expression", phase, ...data }));
}

export interface ExpressionPort {
  available(): boolean;
  /** 返回改写后的台词；失败或不达标返回 null，由调用方回落原文。 */
  rewrite(draft: string, signal?: AbortSignal): Promise<string | null>;
}

export interface ExpressionServiceDeps {
  llm: OpenAiCompatClient;
  getSettings: () => HoshiSettings;
  getPersona: () => PersonaConfig;
}

export function buildExpressionMessages(persona: PersonaConfig, draft: string): LlmMessage[] {
  const personaText = persona.systemPrompt.trim();
  return [
    { role: "system", content: EXPRESSION_PROMPT },
    ...(personaText ? [{ role: "system" as const, content: `角色人设：\n${personaText}` }] : []),
    { role: "user", content: draft }
  ];
}

/** 去掉模型偶发的代码块包裹、成对引号、情绪标记与首尾空白。 */
export function cleanExpression(raw: string): string {
  let text = raw.trim();
  const fence = text.match(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/);
  if (fence) {
    text = fence[1].trim();
  }
  const cut = text.indexOf(EMOTION_STATE_MARKER);
  if (cut >= 0) {
    text = text.slice(0, cut).trim();
  }
  text = text.replace(EMOTION_MARK_RE, "").replace(/[ \t]{2,}/g, " ").trim();
  const quoted = text.match(/^["“「『]([\s\S]*)["”」』]$/);
  if (quoted) {
    text = quoted[1].trim();
  }
  return text;
}

/** key 填错、欠费这类错误重试也没用，退回对话通道或冷却。 */
function isAuthError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\b401\b|invalid_api_key|incorrect api key|unauthorized/i.test(message);
}

function facts(text: string): Set<string> {
  const found = text.match(/[A-Za-z][A-Za-z0-9_./#-]*|\d+(?:[.:/-]\d+)*/g) ?? [];
  return new Set(found.map((item) => item.toLowerCase()));
}

/** 句末标点计数：改写层把「～」「。」删掉就会让相邻句子粘在一起。 */
function endMarkCount(text: string): number {
  return (text.match(/[。！？!?…～~]/g) ?? []).length;
}

/** 空、注水过多、或丢掉原文的数字与英文标识时判为不可接受。 */
export function acceptableExpression(draft: string, out: string): boolean {
  const target = out.trim();
  if (!target) {
    return false;
  }
  const source = draft.trim();
  if (target.length > source.length * EXPRESSION_MAX_RATIO + 20) {
    return false;
  }
  // 句数必须一致：改写层多造一句就会在气泡里凭空多出一个话题。
  if (endMarkCount(target) !== endMarkCount(source)) {
    return false;
  }
  const kept = facts(target);
  for (const fact of facts(source)) {
    if (!kept.has(fact)) {
      return false;
    }
  }
  return true;
}

export class ExpressionService implements ExpressionPort {
  private cooldownUntil = 0;
  /** 上一次认证失败的角色层 key 指纹；设置没变就别再试。 */
  private badKey: string | null = null;

  constructor(private readonly deps: ExpressionServiceDeps) {}

  /** 现读设置，不缓存：applySettings 后立刻生效。 */
  resolve(): ExpressionConfig | null {
    const settings = this.deps.getSettings();
    if (settings.expression.enabled !== true) {
      return null;
    }
    const model = settings.expression.model.trim();
    if (!model) {
      // 开关开着但没填模型名是配置错误，留一行日志，否则只会表现为「没生效」。
      logExpression("resolve", { ok: false, reason: "model_missing" });
      return null;
    }
    return {
      model,
      baseUrl: settings.expression.baseUrl.trim() || settings.model.baseUrl.trim(),
      apiKey: settings.expression.apiKey.trim() || settings.model.apiKey
    };
  }

  available(): boolean {
    return Date.now() >= this.cooldownUntil && this.resolve() !== null;
  }

  async rewrite(draft: string, signal?: AbortSignal): Promise<string | null> {
    const resolved = this.resolve();
    const source = draft.trim();
    if (!resolved || !source) {
      return null;
    }
    const started = Date.now();
    const fallback = this.chatFallback(resolved);
    // 记下已知失效的角色层 key：之后直接走对话通道，不再每句先撞一次 401。
    let config = resolved;
    let keySource: "expression" | "chat" = "expression";
    if (fallback && this.badKey === this.keySignature(resolved)) {
      config = fallback;
      keySource = "chat";
    }
    try {
      let content: string;
      try {
        content = await this.call(config, source, signal);
      } catch (error) {
        // 角色层 key 填错/失效时退回对话通道的 key，别再让整层静默失效。
        const retry = keySource === "expression" && isAuthError(error) ? fallback : null;
        if (!retry) {
          throw error;
        }
        this.badKey = this.keySignature(resolved);
        keySource = "chat";
        content = await this.call(retry, source, signal);
      }
      const out = cleanExpression(content);
      const ok = acceptableExpression(source, out);
      logExpression("rewrite", {
        ok,
        model: config.model,
        keySource,
        ms: Date.now() - started,
        inChars: source.length,
        outChars: out.length
      });
      return ok ? out : null;
    } catch (error) {
      const auth = isAuthError(error);
      if (auth) {
        this.cooldownUntil = Date.now() + EXPRESSION_AUTH_COOLDOWN_MS;
      }
      logExpression("rewrite", {
        ok: false,
        model: config.model,
        keySource,
        cooldown: auth,
        ms: Date.now() - started,
        message: error instanceof Error ? error.message : String(error)
      });
      return null;
    }
  }

  private async call(config: ExpressionConfig, source: string, signal?: AbortSignal): Promise<string> {
    const reply = await this.deps.llm.completeChat(
      buildExpressionMessages(this.deps.getPersona(), source),
      [],
      {
        model: config.model,
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        purpose: "expression",
        enableSearch: false,
        timeoutMs: EXPRESSION_TIMEOUT_MS,
        signal
      }
    );
    return reply.content ?? "";
  }

  /** 角色层的 key 与对话通道不同时才谈得上兜底。 */
  private chatFallback(config: ExpressionConfig): ExpressionConfig | null {
    const main = this.deps.getSettings().model;
    const apiKey = main.apiKey.trim();
    const baseUrl = main.baseUrl.trim() || config.baseUrl;
    if (!apiKey || (apiKey === config.apiKey && baseUrl === config.baseUrl)) {
      return null;
    }
    return { model: config.model, baseUrl, apiKey };
  }

  private keySignature(config: ExpressionConfig): string {
    return `${config.baseUrl}|${config.apiKey}`;
  }
}
