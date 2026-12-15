import type {
  HoshiSettings,
  WechatSyncResult,
  WechatTodoItem,
  WechatTodoMeta,
  WechatWatchResult
} from "@hoshi/shared";
import { WECHAT_NOTICE_LLM_GAP_MS, WECHAT_WATCH_TICK_MS } from "@hoshi/shared";
import { pluginKvGet, pluginKvSet } from "@hoshi/agent";
import { recordFeature } from "@hoshi/telemetry";
import { HOST_TODO_ID } from "./hostUtils";
import { notifyPluginKv } from "./pluginApps";

const KV_TODOS = "todos";
const KV_META = "meta";
const KV_SEEN = "seen";
const SEEN_CAP = 800;
const WATCH_TICK_MS = WECHAT_WATCH_TICK_MS;
const NOTICE_TTL_MS = 15_000;

interface NoticeItem {
  title: string;
  body: string;
  ttlMs?: number;
}

interface SyncDeps {
  storageDir: string;
  getSettings: () => HoshiSettings;
  getAgentBaseUrl: () => string;
  getAuthToken: () => string;
  /** 由 index.ts 注入 remindToast，避免这里直接依赖窗口模块。 */
  notifyNotice: (item: NoticeItem) => void;
}

let deps: SyncDeps | null = null;
let timer: NodeJS.Timeout | null = null;
let lastRunAt = 0;
let inFlight = false;
let watching = false;
let lastNoticeLlmAt = 0;
let lastError = "";

function syncReasonText(reason: WechatSyncResult["reason"]): string {
  if (reason === "parse") return "待办格式没解析出来";
  if (reason === "no_model") return "没有配置模型";
  if (reason === "cli") return "微信读取失败";
  if (reason === "busy") return "正在同步";
  if (reason === "disabled") return "微信读取未启用";
  if (reason === "empty") return "没有可整理的消息";
  return "";
}

function decode<T>(raw: string | null, fallback: T): T {
  if (!raw) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function readWechatTodoMeta(): WechatTodoMeta {
  const raw = deps ? pluginKvGet(deps.storageDir, HOST_TODO_ID, KV_META) : null;
  const saved = decode<Partial<WechatTodoMeta>>(raw, {});
  return {
    lastSyncAt: Number(saved.lastSyncAt) || 0,
    lastError: typeof saved.lastError === "string" ? saved.lastError : "",
    count: Number(saved.count) || 0,
    sessionsFingerprint:
      typeof saved.sessionsFingerprint === "string" ? saved.sessionsFingerprint : "",
    fingerprint: typeof saved.fingerprint === "string" ? saved.fingerprint : "",
    watchFingerprint: typeof saved.watchFingerprint === "string" ? saved.watchFingerprint : ""
  };
}

function readStoredTodos(): WechatTodoItem[] {
  const raw = deps ? pluginKvGet(deps.storageDir, HOST_TODO_ID, KV_TODOS) : null;
  return decode<WechatTodoItem[]>(raw, []);
}

function readSeenKeys(): string[] {
  const raw = deps ? pluginKvGet(deps.storageDir, HOST_TODO_ID, KV_SEEN) : null;
  const list = decode<unknown>(raw, []);
  if (!Array.isArray(list)) {
    return [];
  }
  return list.filter((item): item is string => typeof item === "string" && item.length > 0).slice(-SEEN_CAP);
}

function writeSeenKeys(keys: string[]): void {
  if (!deps) {
    return;
  }
  const next = keys.filter((item) => item.length > 0).slice(-SEEN_CAP);
  pluginKvSet(deps.storageDir, HOST_TODO_ID, KV_SEEN, next);
}

function normTitle(title: string): string {
  return title
    .replace(/（[^）]*）|\([^)]*\)/g, "")
    .replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "")
    .toLowerCase();
}

function titleGrams(text: string): Set<string> {
  if (text.length < 2) {
    return new Set(text ? [text] : []);
  }
  const grams = new Set<string>();
  for (let i = 0; i < text.length - 1; i += 1) {
    grams.add(text.slice(i, i + 2));
  }
  return grams;
}

function titleScore(left: string, right: string): number {
  const aGrams = titleGrams(left);
  const bGrams = titleGrams(right);
  let inter = 0;
  for (const gram of aGrams) {
    if (bGrams.has(gram)) {
      inter += 1;
    }
  }
  const union = aGrams.size + bGrams.size - inter;
  return union > 0 ? inter / union : 0;
}

function sourceOverlap(a: string, b: string): boolean {
  const left = normTitle(a);
  const right = normTitle(b);
  if (left.length < 8 || right.length < 8) {
    return false;
  }
  const short = left.length <= right.length ? left : right;
  const long = left.length <= right.length ? right : left;
  return long.includes(short) || titleScore(left, right) >= 0.5;
}

function sameTodo(
  a: { title: string; chat: string; done?: boolean; source?: string },
  b: { title: string; chat: string; done?: boolean; source?: string }
): boolean {
  const left = normTitle(a.title);
  const right = normTitle(b.title);
  if (!left || !right) {
    return false;
  }
  if (left === right) {
    return true;
  }
  const chatA = a.chat.trim();
  const chatB = b.chat.trim();
  const chatLoose = !chatA || !chatB || chatA === chatB;
  if (chatLoose && sourceOverlap(a.source ?? "", b.source ?? "")) {
    return true;
  }
  const short = left.length <= right.length ? left : right;
  const long = left.length <= right.length ? right : left;
  const contained = short.length >= 6 && long.includes(short);
  const score = titleScore(left, right);
  const doneSide = a.done === true || b.done === true;
  if (doneSide && (contained || score >= (chatLoose ? 0.16 : 0.25))) {
    return true;
  }
  if (!chatLoose) {
    return false;
  }
  return contained || score >= 0.4;
}

function priorityRank(priority: WechatTodoItem["priority"]): number {
  return priority === "high" ? 2 : priority === "low" ? 0 : 1;
}

function absorbTodo(keep: WechatTodoItem, extra: WechatTodoItem): void {
  if (!keep.due && extra.due) {
    keep.due = extra.due;
  }
  if (priorityRank(extra.priority) > priorityRank(keep.priority)) {
    keep.priority = extra.priority;
  }
  if (!keep.source && extra.source) {
    keep.source = extra.source;
  }
  if (extra.done && !keep.done) {
    keep.done = true;
    if (extra.doneAt) {
      keep.doneAt = extra.doneAt;
    }
  }
}

function dedupeTodos(items: WechatTodoItem[]): WechatTodoItem[] {
  const out: WechatTodoItem[] = [];
  for (const item of items) {
    const hit = out.find((existing) => sameTodo(existing, item));
    if (!hit) {
      out.push({ ...item });
      continue;
    }
    absorbTodo(hit, item);
  }
  return out;
}

function mergeTodos(incoming: WechatTodoItem[], previous: WechatTodoItem[]): WechatTodoItem[] {
  return dedupeTodos([...previous, ...incoming.map((item) => ({ ...item, done: false }))]);
}

/** 读-改-写一次性完成，避免同步与提醒两路互相覆盖 meta。 */
function patchMeta(patch: Partial<WechatTodoMeta>): WechatTodoMeta {
  const next = { ...readWechatTodoMeta(), ...patch };
  if (!deps) {
    return next;
  }
  pluginKvSet(deps.storageDir, HOST_TODO_ID, KV_META, next);
  notifyPluginKv(HOST_TODO_ID, KV_META, JSON.stringify(next));
  return next;
}

function writeTodos(todos: WechatTodoItem[]): void {
  if (!deps) {
    return;
  }
  pluginKvSet(deps.storageDir, HOST_TODO_ID, KV_TODOS, todos);
  notifyPluginKv(HOST_TODO_ID, KV_TODOS, JSON.stringify(todos));
}

export function configureWechatTodoSync(next: SyncDeps): void {
  deps = next;
}

export function startWechatTodoSync(): void {
  if (timer) {
    return;
  }
  timer = setInterval(() => {
    void tick();
  }, WATCH_TICK_MS);
  timer.unref?.();
}

export function stopWechatTodoSync(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

/** 设置改动后让间隔立即生效：只重置计时起点，不主动请求。 */
export function restartWechatTodoSync(): void {
  lastRunAt = 0;
}

async function tick(): Promise<void> {
  await watchTick();
  if (!deps || inFlight) {
    return;
  }
  const wechat = deps.getSettings().wechat;
  if (!wechat.enabled || !wechat.autoSync) {
    return;
  }
  const intervalMs = Math.max(1, wechat.syncIntervalMinutes) * 60_000;
  if (lastRunAt > 0 && Date.now() - lastRunAt < intervalMs) {
    return;
  }
  await syncNow(false);
}

function noticeBody(result: WechatWatchResult): string {
  const first = result.sessions[0];
  if (!first) {
    return "微信有新消息";
  }
  const who = first.isGroup ? `群「${first.chat}」` : first.chat;
  const snippet = first.lastMessage.replace(/\s+/g, " ").trim().slice(0, 60);
  const head = result.unreadTotal > 0 ? `微信有 ${result.unreadTotal} 条未读` : "微信有新消息";
  const body = snippet ? `${head}\n${who}：${snippet}` : `${head}\n${who}`;
  const others = result.sessions.length - 1;
  return others > 0 ? `${body}\n另有 ${others} 个会话也有动静` : body;
}

function isHighPriority(todo: WechatTodoItem): boolean {
  return todo.priority === "high";
}

/** 列表里已有的（含已划掉）不再当新待办提醒。 */
export function unstoredTodos(incoming: WechatTodoItem[], stored: WechatTodoItem[]): WechatTodoItem[] {
  return incoming.filter((todo) => !stored.some((existing) => sameTodo(existing, todo)));
}

async function watchTick(): Promise<void> {
  if (!deps || watching) {
    return;
  }
  const wechat = deps.getSettings().wechat;
  if (!wechat.enabled || !wechat.notifyNewMessages) {
    return;
  }
  // 白名单为空就完全不检查，省下每分钟一次的解密。
  if (!wechat.notifyChats.some((item) => item.trim())) {
    return;
  }
  watching = true;
  try {
    const known = readWechatTodoMeta().watchFingerprint;
    const response = await fetch(`${deps.getAgentBaseUrl()}/v1/wechat/watch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${deps.getAuthToken()}`
      },
      body: JSON.stringify({
        knownFingerprint: known,
        chats: wechat.notifyChats
      })
    });
    const result = (await response.json()) as WechatWatchResult;
    recordFeature("wechat_watch", result.ok);
    if (!result.ok || !result.changed) {
      return;
    }
    patchMeta({ watchFingerprint: result.fingerprint });
    // 首次运行只记指纹，不把历史未读当成“刚来”。
    if (!known || !result.sessions.length) {
      return;
    }
    try {
      deps.notifyNotice({
        title: "微信",
        body: noticeBody(result),
        ttlMs: NOTICE_TTL_MS
      });
    } catch {
      /* 气泡失败不影响待办 */
    }
    if (Date.now() - lastNoticeLlmAt < WECHAT_NOTICE_LLM_GAP_MS) {
      return;
    }
    lastNoticeLlmAt = Date.now();
    const stored = readStoredTodos();
    const synced = await syncWechatTodosNow(false);
    if (!synced.ok || synced.skipped || !synced.todos?.length) {
      return;
    }
    const fresh = unstoredTodos(synced.todos, stored);
    const high = fresh.filter(isHighPriority);
    const picked = high.length ? high[0] : fresh[0];
    if (!picked) {
      return;
    }
    try {
      deps.notifyNotice({
        title: "待办",
        body: `${high.length ? "这条挺急，已记进待办" : "已记进待办"}\n${picked.title}`,
        ttlMs: NOTICE_TTL_MS
      });
    } catch {
      /* 同上 */
    }
  } catch {
    /* 网络或 CLI 抖动：下一分钟再试 */
  } finally {
    watching = false;
  }
}

export async function syncWechatTodosNow(force = true): Promise<WechatSyncResult> {
  return syncNow(force);
}

async function syncNow(force: boolean): Promise<WechatSyncResult> {
  if (!deps) {
    return { ok: false, reason: "disabled" };
  }
  if (inFlight) {
    return { ok: false, reason: "busy" };
  }
  const wechat = deps.getSettings().wechat;
  if (!wechat.enabled) {
    return { ok: false, reason: "disabled" };
  }
  inFlight = true;
  lastRunAt = Date.now();
  try {
    const meta = readWechatTodoMeta();
    const response = await fetch(`${deps.getAgentBaseUrl()}/v1/wechat/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${deps.getAuthToken()}`
      },
      body: JSON.stringify({
        force,
        knownSessionsFingerprint: meta.sessionsFingerprint,
        knownFingerprint: meta.fingerprint,
        seenKeys: readSeenKeys(),
        existingTitles: readStoredTodos().map((item) => item.title)
      }),
      signal: AbortSignal.timeout(180_000)
    });
    const result = (await response.json()) as WechatSyncResult;
    recordFeature("wechat_sync", result.ok);
    if (!result.ok) {
      const message = result.error || syncReasonText(result.reason) || "同步失败";
      if (message !== lastError) {
        lastError = message;
        patchMeta({ lastError: message });
      }
      return result;
    }
    lastError = "";
    if (result.seenKeys?.length) {
      writeSeenKeys(result.seenKeys);
    }
    const stored = readStoredTodos();
    const merged = !result.skipped && result.todos ? mergeTodos(result.todos, stored) : dedupeTodos(stored);
    if (JSON.stringify(merged) !== JSON.stringify(stored)) {
      writeTodos(merged);
    }
    const openCount = merged.filter((item) => !item.done).length;
    patchMeta({
      lastError: "",
      ...(result.skipped
        ? {}
        : {
            lastSyncAt: Date.now(),
            count: openCount
          }),
      ...(result.sessionsFingerprint ? { sessionsFingerprint: result.sessionsFingerprint } : {}),
      ...(result.fingerprint ? { fingerprint: result.fingerprint } : {})
    });
    return result;
  } catch (error) {
    const message = error instanceof Error
      ? (error.name === "TimeoutError" ? "同步超时" : error.message.slice(0, 200))
      : "同步失败";
    if (message !== lastError) {
      lastError = message;
      patchMeta({ lastError: message });
    }
    recordFeature("wechat_sync", false);
    return { ok: false, error: message };
  } finally {
    inFlight = false;
  }
}
