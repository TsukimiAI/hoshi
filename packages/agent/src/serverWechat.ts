import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  WechatExecResponse,
  WechatSyncRequest,
  WechatSyncResult,
  WechatTodoItem,
  WechatTodoPriority,
  WechatTodoWriteRequest
} from "@hoshi/shared";
import type { AgentRouteCtx } from "./serverHttp";
import { readBody, writeJson } from "./serverHttp";
import { resolveWechatConfig, runWechatCli } from "./wechat/cli";
import {
  collectWechatDigest,
  loadWechatSessions,
  sessionsFingerprint,
  shouldSkipWechatHistory
} from "./wechat/digest";
import { readTodo, resolveTodoTarget, writeTodo } from "./wechat/todo";
import { checkWechatWatch } from "./wechat/watch";
import { enterTrace, recordSpan } from "@hoshi/telemetry";

function parseMaybeJson(raw: string): unknown {
  const text = raw.trim();
  if (!text) {
    return "";
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function readInt(value: string | null, fallback: number, max: number): number {
  const n = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(n) || n <= 0) {
    return fallback;
  }
  return Math.min(n, max);
}

function fail(res: ServerResponse, error: string): void {
  const payload: WechatExecResponse = { ok: false, error };
  writeJson(res, 200, payload);
}

const SYNC_SYSTEM_PROMPT = `你是微信消息整理助手。只根据给出的聊天摘录提取「需要我去做」的事项。
规则：
- 每条待办一句话，动词开头，别抄整段原文。
- 有的截止时间才填 due（YYYY-MM-DD），不确定留空字符串。
- priority 只能是 high / normal / low；明确催办、临期、有人点名找你才 high。
- chat 填来源会话名，source 填原文片段（不超过 60 字）。
- 闲聊、广告、公众号推送、表情、链接分享不算待办。
- 时间以摘录里的消息时间为准，今天是 recency 参考。
- 最多 12 条，没有就返回空数组。
- 「已有待办」里的事项不要再输出，换种说法也算重复。只提取这次摘录里新出现的事项。
只返回 JSON：{"summary":"一句话概括这批消息","todos":[{"title":"","due":"","priority":"normal","chat":"","source":""}]}`;

function syncUserContent(existingTitles: string[], digestText: string): string {
  const today = `今天：${new Date().toISOString().slice(0, 10)}`;
  if (!existingTitles.length) {
    return `${today}\n\n${digestText}`;
  }
  const listed = existingTitles.map((title) => `- ${title}`).join("\n");
  return `${today}\n\n已有待办（不要再输出，换种说法也不要）：\n${listed}\n\n${digestText}`;
}

function todoId(title: string, chat: string): string {
  return createHash("sha1").update(`${chat}\u0000${title}`).digest("hex").slice(0, 12);
}

function normalizePriority(value: unknown): WechatTodoPriority {
  return value === "high" || value === "low" ? value : "normal";
}

function looseJsonSlice(raw: string): string {
  const trimmed = raw.trim().replace(/^\uFEFF/, "").replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const obj = trimmed.indexOf("{");
  const arr = trimmed.indexOf("[");
  const useArray = arr >= 0 && (obj < 0 || arr < obj);
  const start = useArray ? arr : obj;
  const end = useArray ? trimmed.lastIndexOf("]") : trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) {
    return "";
  }
  return trimmed.slice(start, end + 1);
}

function escapeControlsInStrings(input: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const ch of input) {
    if (!inString) {
      if (ch === '"') {
        inString = true;
      }
      out += ch;
      continue;
    }
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }
    if (ch === "\n") {
      out += "\\n";
      continue;
    }
    if (ch === "\r") {
      out += "\\r";
      continue;
    }
    if (ch === "\t") {
      out += "\\t";
      continue;
    }
    out += ch;
  }
  return out;
}

function readJsonValue(raw: string): unknown | null {
  const slice = looseJsonSlice(raw);
  if (!slice) {
    return null;
  }
  const candidates = [
    slice,
    slice.replace(/,\s*([}\]])/g, "$1"),
    escapeControlsInStrings(slice).replace(/,\s*([}\]])/g, "$1")
  ];
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      /* 下一档 */
    }
  }
  return null;
}

function parseSyncPayload(raw: string): { summary: string; todos: Omit<WechatTodoItem, "id" | "done">[] } | null {
  const parsed = readJsonValue(raw);
  if (!parsed || typeof parsed !== "object") {
    return null;
  }
  const rec = Array.isArray(parsed) ? { todos: parsed } : (parsed as Record<string, unknown>);
  const list = Array.isArray(rec.todos) ? rec.todos : [];
  const todos: Omit<WechatTodoItem, "id" | "done">[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const row = item as Record<string, unknown>;
    const title = typeof row.title === "string" ? row.title.replace(/\s+/g, " ").trim() : "";
    if (!title) {
      continue;
    }
    todos.push({
      title: title.slice(0, 120),
      due: typeof row.due === "string" ? row.due.trim().slice(0, 20) : "",
      priority: normalizePriority(row.priority),
      chat: typeof row.chat === "string" ? row.chat.trim().slice(0, 60) : "",
      source: typeof row.source === "string" ? row.source.replace(/\s+/g, " ").trim().slice(0, 80) : ""
    });
    if (todos.length >= 12) {
      break;
    }
  }
  return {
    summary: typeof rec.summary === "string" ? rec.summary.trim().slice(0, 400) : "",
    todos
  };
}

function renderTodoMarkdown(summary: string, todos: WechatTodoItem[], chats: string[]): string {
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate()
  ).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const lines: string[] = [];
  lines.push("# 今日待办");
  lines.push("");
  lines.push(`> 同步时间 ${stamp}｜来源会话：${chats.length ? chats.join("、") : "无"}`);
  if (summary) {
    lines.push(`> ${summary}`);
  }
  lines.push("");
  if (!todos.length) {
    lines.push("（这一批消息里没有需要处理的待办）");
    return lines.join("\n");
  }
  for (const todo of todos) {
    const parts = [`- [${todo.done ? "x" : " "}] ${todo.title}`];
    if (todo.due) {
      parts.push(`（截止 ${todo.due}）`);
    }
    if (todo.priority === "high") {
      parts.push(" **急**");
    }
    if (todo.chat) {
      parts.push(` — ${todo.chat}`);
    }
    lines.push(parts.join(""));
  }
  return lines.join("\n");
}

export async function handleWechat(
  ctx: AgentRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  url: URL
): Promise<boolean> {
  if (!url.pathname.startsWith("/v1/wechat/")) {
    return false;
  }
  const cfg = resolveWechatConfig(ctx.getSettings().wechat);
  if (!cfg.enabled) {
    fail(res, "微信读取未启用");
    return true;
  }

  if (method === "GET" && url.pathname === "/v1/wechat/sessions") {
    const limit = readInt(url.searchParams.get("limit"), 20, 500);
    const result = await runWechatCli(cfg.cliPath, ["sessions", "--limit", String(limit)], undefined, ctx.wechatPathEnv);
    if (!result.ok) {
      fail(res, (result.stderr || result.stdout).trim() || "wechat-cli 无法执行");
      return true;
    }
    const payload: WechatExecResponse = { ok: true, data: parseMaybeJson(result.stdout) };
    writeJson(res, 200, payload);
    return true;
  }

  if (method === "GET" && url.pathname === "/v1/wechat/history") {
    const chat = (url.searchParams.get("chat") ?? "").trim();
    if (!chat) {
      fail(res, "缺少 chat");
      return true;
    }
    const limit = readInt(url.searchParams.get("limit"), 100, 1000);
    const argv = ["history", chat, "--limit", String(limit)];
    const startTime = (url.searchParams.get("startTime") ?? "").trim();
    const endTime = (url.searchParams.get("endTime") ?? "").trim();
    if (startTime) {
      argv.push("--start-time", startTime);
    }
    if (endTime) {
      argv.push("--end-time", endTime);
    }
    argv.push("--format", url.searchParams.get("format") === "text" ? "text" : "json");
    const result = await runWechatCli(cfg.cliPath, argv, undefined, ctx.wechatPathEnv);
    if (!result.ok) {
      fail(res, (result.stderr || result.stdout).trim() || "wechat-cli 无法执行");
      return true;
    }
    const payload: WechatExecResponse = { ok: true, data: parseMaybeJson(result.stdout) };
    writeJson(res, 200, payload);
    return true;
  }

  if (method === "GET" && url.pathname === "/v1/wechat/search") {
    const keyword = (url.searchParams.get("keyword") ?? "").trim();
    if (!keyword) {
      fail(res, "缺少 keyword");
      return true;
    }
    const limit = readInt(url.searchParams.get("limit"), 30, 200);
    const argv = ["search", keyword, "--limit", String(limit)];
    const chat = (url.searchParams.get("chat") ?? "").trim();
    if (chat) {
      argv.push("--chat", chat);
    }
    const result = await runWechatCli(cfg.cliPath, argv, undefined, ctx.wechatPathEnv);
    if (!result.ok) {
      fail(res, (result.stderr || result.stdout).trim() || "wechat-cli 无法执行");
      return true;
    }
    const payload: WechatExecResponse = { ok: true, data: parseMaybeJson(result.stdout) };
    writeJson(res, 200, payload);
    return true;
  }

  if (url.pathname === "/v1/wechat/todos" && method === "GET") {
    const target = resolveTodoTarget(
      cfg.workdir,
      url.searchParams.get("file") ?? "today",
      url.searchParams.get("date") ?? ""
    );
    if (typeof target === "string") {
      fail(res, target);
      return true;
    }
    const payload: WechatExecResponse = { ok: true, data: { file: target.label, content: readTodo(target) } };
    writeJson(res, 200, payload);
    return true;
  }

  if (url.pathname === "/v1/wechat/todos" && method === "PUT") {
    const body = await readBody<Partial<WechatTodoWriteRequest>>(req, res);
    if (!body) {
      return true;
    }
    const target = resolveTodoTarget(cfg.workdir, body.file, body.date);
    if (typeof target === "string") {
      fail(res, target);
      return true;
    }
    if (typeof body.content !== "string" || !body.content.trim()) {
      fail(res, "content 为空");
      return true;
    }
    const payload: WechatExecResponse = { ok: true, data: writeTodo(target, body.content) };
    writeJson(res, 200, payload);
    return true;
  }

  if (url.pathname === "/v1/wechat/watch" && method === "POST") {
    const body = await readBody<{ knownFingerprint?: string; chats?: unknown }>(req, res);
    if (!body) {
      return true;
    }
    const known = typeof body.knownFingerprint === "string" ? body.knownFingerprint : "";
    const chats = Array.isArray(body.chats)
      ? body.chats.filter((item): item is string => typeof item === "string")
      : [];
    enterTrace("wechat");
    const watchStarted = Date.now();
    const result = await checkWechatWatch(cfg, ctx.wechatPathEnv, known, chats);
    recordSpan({ name: "wechat_read", startedAt: watchStarted, ok: result.ok });
    writeJson(res, 200, result);
    return true;
  }

  if (url.pathname === "/v1/wechat/sync" && method === "POST") {
    const body = await readBody<WechatSyncRequest>(req, res);
    if (!body) {
      return true;
    }
    const result = await runWechatSync(ctx, cfg, body);
    writeJson(res, 200, result);
    return true;
  }

  writeJson(res, 404, { error: "not_found" });
  return true;
}

let syncInFlight = false;

async function runWechatSync(
  ctx: AgentRouteCtx,
  cfg: ReturnType<typeof resolveWechatConfig>,
  body: WechatSyncRequest
): Promise<WechatSyncResult> {
  if (syncInFlight) {
    return { ok: false, reason: "busy" };
  }
  const apiKey = ctx.getSettings().model.apiKey.trim();
  if (!apiKey) {
    return { ok: false, reason: "no_model" };
  }
  syncInFlight = true;
  enterTrace("wechat");
  const readStarted = Date.now();
  try {
    const loaded = await loadWechatSessions(cfg, ctx.wechatPathEnv);
    if (!loaded.ok) {
      recordSpan({ name: "wechat_read", startedAt: readStarted, ok: false, error: loaded.error });
      return { ok: false, reason: "cli", error: loaded.error };
    }
    const sessionFp = sessionsFingerprint(loaded.sessions);
    if (shouldSkipWechatHistory(body.force === true, body.knownSessionsFingerprint, sessionFp)) {
      recordSpan({ name: "wechat_read", startedAt: readStarted, ok: true });
      return {
        ok: true,
        skipped: true,
        sessionsFingerprint: sessionFp,
        fingerprint: body.knownFingerprint,
        scanned: { sessions: loaded.sessions.length, chats: 0, messages: 0 }
      };
    }
    const seenKeys = (Array.isArray(body.seenKeys) ? body.seenKeys : [])
      .filter((item): item is string => typeof item === "string" && item.length > 0)
      .slice(0, 800);
    const existingTitles = (Array.isArray(body.existingTitles) ? body.existingTitles : [])
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.replace(/\s+/g, " ").trim().slice(0, 120))
      .slice(0, 40);
    const digestResult = await collectWechatDigest(cfg, ctx.wechatPathEnv, {
      maxChats: 8,
      hours: 24,
      fallback: false,
      sessions: loaded.sessions,
      seenKeys
    });
    if (!digestResult.ok) {
      recordSpan({ name: "wechat_read", startedAt: readStarted, ok: false, error: digestResult.error });
      return { ok: false, reason: "cli", error: digestResult.error };
    }
    const digest = digestResult.digest;
    if (!body.force && body.knownSessionsFingerprint === digest.sessionsFingerprint) {
      recordSpan({ name: "wechat_read", startedAt: readStarted, ok: true });
      return {
        ok: true,
        skipped: true,
        fingerprint: digest.fingerprint,
        sessionsFingerprint: digest.sessionsFingerprint,
        scanned: digest.scanned
      };
    }
    if (!digest.text.trim()) {
      recordSpan({ name: "wechat_read", startedAt: readStarted, ok: true });
      return {
        ok: true,
        skipped: true,
        fingerprint: digest.fingerprint,
        sessionsFingerprint: digest.sessionsFingerprint,
        scanned: digest.scanned,
        ...(digest.messageKeys.length ? { seenKeys: digest.messageKeys } : {})
      };
    }
    if (!body.force && body.knownFingerprint === digest.fingerprint) {
      recordSpan({ name: "wechat_read", startedAt: readStarted, ok: true });
      return {
        ok: true,
        skipped: true,
        fingerprint: digest.fingerprint,
        sessionsFingerprint: digest.sessionsFingerprint,
        scanned: digest.scanned,
        ...(digest.messageKeys.length ? { seenKeys: digest.messageKeys } : {})
      };
    }

    recordSpan({ name: "wechat_read", startedAt: readStarted, ok: true });
    const modelStarted = Date.now();
    let content = "";
    try {
      const completion = await ctx.llm.completeChat(
        [
          { role: "system", content: SYNC_SYSTEM_PROMPT },
          {
            role: "user",
            content: syncUserContent(existingTitles, digest.text)
          }
        ],
        [],
        { jsonObject: true, enableSearch: false, temperature: 0.2, timeoutMs: 60_000, purpose: "sync" }
      );
      content = completion.content;
      recordSpan({ name: "wechat_model", startedAt: modelStarted, ok: true });
    } catch (error) {
      recordSpan({ name: "wechat_model", startedAt: modelStarted, ok: false });
      return {
        ok: false,
        reason: "parse",
        error: error instanceof Error ? error.message.slice(0, 200) : "模型调用失败"
      };
    }

    let parsed = parseSyncPayload(content);
    if (!parsed && content.trim()) {
      try {
        const again = await ctx.llm.completeChat(
          [
            { role: "system", content: "只输出一个 JSON 对象，键是 summary（字符串）和 todos（数组）。不要解释。" },
            { role: "user", content: content.slice(0, 6000) }
          ],
          [],
          { jsonObject: true, enableSearch: false, temperature: 0, timeoutMs: 60_000, purpose: "sync" }
        );
        parsed = parseSyncPayload(again.content);
      } catch {
        parsed = null;
      }
    }
    if (!parsed) {
      return {
        ok: false,
        reason: "parse",
        error: content.trim() ? "待办格式没解析出来" : "模型没有返回待办",
        fingerprint: digest.fingerprint,
        sessionsFingerprint: digest.sessionsFingerprint
      };
    }

    const todos: WechatTodoItem[] = parsed.todos.map((item) => ({
      ...item,
      id: todoId(item.title, item.chat),
      done: false
    }));

    const target = resolveTodoTarget(cfg.workdir, "today", "");
    let written = "";
    if (typeof target !== "string") {
      const chats = Array.from(new Set(todos.map((todo) => todo.chat).filter(Boolean)));
      writeTodo(target, renderTodoMarkdown(parsed.summary, todos, chats));
      written = target.label;
    }

    return {
      ok: true,
      summary: parsed.summary,
      todos,
      fingerprint: digest.fingerprint,
      sessionsFingerprint: digest.sessionsFingerprint,
      written,
      scanned: digest.scanned,
      ...(digest.messageKeys.length ? { seenKeys: digest.messageKeys } : {})
    };
  } finally {
    syncInFlight = false;
  }
}
