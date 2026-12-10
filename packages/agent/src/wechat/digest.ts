import { createHash } from "node:crypto";
import type { WechatConfig } from "./cli";
import { runWechatCli } from "./cli";

export interface WechatSessionSummary {
  chat: string;
  username: string;
  isGroup: boolean;
  unread: number;
  lastMessage: string;
  timestamp: number;
}

export interface WechatDigestMessage {
  sender: string;
  text: string;
  time: string;
}

export interface WechatDigestChat {
  chat: string;
  isGroup: boolean;
  unread: number;
  messages: WechatDigestMessage[];
}

export interface WechatDigest {
  sessionsFingerprint: string;
  fingerprint: string;
  text: string;
  /** 这一窗全部消息的键，含已见过的。 */
  messageKeys: string[];
  scanned: { sessions: number; chats: number; messages: number };
  sessions: WechatSessionSummary[];
}

/** 公众号 / 服务通知 / 企微应用消息，不当作“有人找我”。 */
const NOISE_USERNAMES = new Set([
  "brandsessionholder",
  "brandservicesessionholder",
  "newsapp",
  "filehelper"
]);
const NOISE_CHATS = new Set(["公众号", "订阅号", "服务通知", "微信团队", "文件传输助手"]);

export function isNoiseSession(session: WechatSessionSummary): boolean {
  const username = session.username.trim();
  if (NOISE_USERNAMES.has(username)) {
    return true;
  }
  // gh_ 是公众号；@qy_g 是企微应用消息。
  if (username.startsWith("gh_") || username.endsWith("@qy_g")) {
    return true;
  }
  return NOISE_CHATS.has(session.chat.trim());
}

/** 通知类关键词，只用来在摘要里打标，让模型别漏掉。 */
const URGENT_KEYWORDS = [
  "截止",
  "报名",
  "接龙",
  "收到请回复",
  "交",
  "提交",
  "会议",
  "地点",
  "时间",
  "明早",
  "今晚"
];

const TEXT_MAX = 160;
const DIGEST_MAX_CHARS = 12_000;
const ACTIVE_WINDOW_HOURS = 24;

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function sha1(input: string): string {
  return createHash("sha1").update(input).digest("hex").slice(0, 16);
}

function clipText(raw: string): string {
  const oneLine = raw.replace(/\s+/g, " ").trim();
  return oneLine.length > TEXT_MAX ? `${oneLine.slice(0, TEXT_MAX)}…` : oneLine;
}

export function parseWechatSessions(raw: string): WechatSessionSummary[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }
  const out: WechatSessionSummary[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const chat = text(rec.chat || rec.username).trim();
    if (!chat) {
      continue;
    }
    out.push({
      chat,
      username: text(rec.username).trim() || chat,
      isGroup: rec.is_group === true,
      unread: num(rec.unread),
      lastMessage: text(rec.last_message),
      timestamp: num(rec.timestamp)
    });
  }
  return out;
}

export function parseWechatHistory(raw: string): WechatDigestMessage[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return [];
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { messages?: unknown }).messages)
      ? ((parsed as { messages: unknown[] }).messages)
      : [];
  const out: WechatDigestMessage[] = [];
  for (const item of list) {
    if (typeof item === "string") {
      const match = /^\[([^\]]*)\]\s*([^:：]{1,32})[:：]\s*([\s\S]*)$/.exec(item);
      const body = clipText(match ? match[3] : item);
      if (body) {
        out.push({ time: match ? match[1] : "", sender: match ? match[2] : "", text: body });
      }
      continue;
    }
    if (!item || typeof item !== "object") {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const body = clipText(text(rec.content) || text(rec.text) || text(rec.message));
    if (!body) {
      continue;
    }
    out.push({
      sender: text(rec.sender) || text(rec.sender_name) || "",
      text: body,
      time: text(rec.time) || text(rec.timestamp)
    });
  }
  return out;
}

/** 只哈希真人会话。公众号刷屏不会让同步重跑。 */
export function sessionsFingerprint(sessions: WechatSessionSummary[]): string {
  const parts = sessions
    .filter((item) => !isNoiseSession(item))
    .map((item) => `${item.username}|${item.timestamp}|${item.unread}|${item.lastMessage}`)
    .sort()
    .join("\n");
  return sha1(parts);
}

export function messageKey(chat: string, msg: WechatDigestMessage): string {
  return sha1(`${chat}\n${msg.time}\n${msg.sender}\n${msg.text}`);
}

/** 丢掉已经总结过的消息。键按原窗口顺序返回，供客户端整窗替换。 */
export function withoutSeenMessages(
  chats: WechatDigestChat[],
  seen: ReadonlySet<string>
): { chats: WechatDigestChat[]; keys: string[] } {
  const keys: string[] = [];
  const fresh: WechatDigestChat[] = [];
  for (const chat of chats) {
    const messages: WechatDigestMessage[] = [];
    for (const msg of chat.messages) {
      const key = messageKey(chat.chat, msg);
      keys.push(key);
      if (!seen.has(key)) {
        messages.push(msg);
      }
    }
    if (messages.length) {
      fresh.push({ ...chat, messages });
    }
  }
  return { chats: fresh, keys };
}

export function digestFingerprint(sessionFp: string, chats: WechatDigestChat[]): string {
  const body = chats
    .map((chat) => `${chat.chat}|${chat.messages.map((msg) => `${msg.time}:${msg.text}`).join(";")}`)
    .join("\n");
  return sha1(`${sessionFp}\n${body}`);
}

export function pickActiveSessions(
  sessions: WechatSessionSummary[],
  opts: { maxChats: number; hours: number; now?: number; fallback?: boolean }
): WechatSessionSummary[] {
  const now = opts.now ?? Date.now();
  const since = now / 1000 - opts.hours * 3600;
  const active = sessions.filter(
    (item) => item.unread > 0 || item.timestamp >= since
  );
  if (!active.length && opts.fallback === false) {
    return [];
  }
  const pool = active.length ? active : sessions;
  return pool
    .slice()
    .sort((a, b) => Number(b.unread > 0) - Number(a.unread > 0) || b.timestamp - a.timestamp)
    .slice(0, Math.max(1, opts.maxChats));
}

function markUrgent(msg: WechatDigestMessage): string {
  const hit = URGENT_KEYWORDS.find((keyword) => msg.text.includes(keyword));
  return hit ? `[含“${hit}”] ` : "";
}

export function renderDigest(chats: WechatDigestChat[], sessionFp: string): string {
  const lines: string[] = [];
  for (const chat of chats) {
    const tag = chat.isGroup ? "群" : "私聊";
    const unread = chat.unread > 0 ? `未读 ${chat.unread}` : "已读";
    lines.push(`## ${chat.chat}（${tag}，${unread}）`);
    for (const msg of chat.messages) {
      const who = msg.sender ? `${msg.sender}：` : "";
      lines.push(`- ${msg.time ? `[${msg.time}] ` : ""}${who}${markUrgent(msg)}${msg.text}`);
    }
    lines.push("");
  }
  const joined = lines.join("\n").trim();
  return joined.length > DIGEST_MAX_CHARS
    ? `${joined.slice(0, DIGEST_MAX_CHARS)}\n…（已截断）`
    : joined;
}

/** 先丢掉公众号，再挑活跃会话。fallback 关闭且 24h 内没人说话时返回空，同步据此不翻历史。 */
export function selectDigestSessions(
  sessions: WechatSessionSummary[],
  opts: { maxChats: number; hours: number; now?: number; fallback?: boolean }
): WechatSessionSummary[] {
  return pickActiveSessions(
    sessions.filter((item) => !isNoiseSession(item)),
    opts
  );
}

export function shouldSkipWechatHistory(
  force: boolean,
  knownFingerprint: string | undefined,
  fingerprint: string
): boolean {
  return !force && Boolean(knownFingerprint) && knownFingerprint === fingerprint;
}

export interface CollectDigestOptions {
  maxChats?: number;
  hours?: number;
  messageLimit?: number;
  now?: number;
  /** 没有活跃真人会话时是否退回最近的真人会话。同步传 false。 */
  fallback?: boolean;
  /** 已经拉过的会话列表，避免再付一次 CLI。 */
  sessions?: WechatSessionSummary[];
  /** 这些消息不再写进摘录。指纹仍按整窗计算。 */
  seenKeys?: string[];
}

export async function loadWechatSessions(
  cfg: WechatConfig,
  pathEnv: string | undefined
): Promise<{ ok: true; sessions: WechatSessionSummary[] } | { ok: false; error: string }> {
  const sessionResult = await runWechatCli(
    cfg.cliPath,
    ["sessions", "--limit", "40"],
    undefined,
    pathEnv
  );
  if (!sessionResult.ok) {
    return { ok: false, error: (sessionResult.stderr || sessionResult.stdout).trim() || "读不到会话" };
  }
  const sessions = parseWechatSessions(sessionResult.stdout);
  if (!sessions.length) {
    return { ok: false, error: "会话列表为空，确认微信已登录" };
  }
  return { ok: true, sessions };
}

export async function collectWechatDigest(
  cfg: WechatConfig,
  pathEnv: string | undefined,
  options: CollectDigestOptions = {}
): Promise<{ ok: true; digest: WechatDigest } | { ok: false; error: string }> {
  const maxChats = Math.min(20, Math.max(1, options.maxChats ?? 8));
  const hours = Math.min(168, Math.max(1, options.hours ?? ACTIVE_WINDOW_HOURS));
  const messageLimit = Math.min(200, Math.max(5, options.messageLimit ?? 30));
  const now = options.now ?? Date.now();
  const fallback = options.fallback !== false;

  let sessions = options.sessions;
  if (!sessions) {
    const loaded = await loadWechatSessions(cfg, pathEnv);
    if (!loaded.ok) {
      return loaded;
    }
    sessions = loaded.sessions;
  } else if (!sessions.length) {
    return { ok: false, error: "会话列表为空，确认微信已登录" };
  }
  const sessionFp = sessionsFingerprint(sessions);
  const picked = selectDigestSessions(sessions, { maxChats, hours, now, fallback });
  const since = new Date((now - hours * 3600_000)).toISOString().slice(0, 10);

  const chats: WechatDigestChat[] = [];
  for (const session of picked) {
    const result = await runWechatCli(
      cfg.cliPath,
      [
        "history",
        session.chat,
        "--limit",
        String(messageLimit),
        "--start-time",
        since,
        "--format",
        "json"
      ],
      undefined,
      pathEnv
    );
    if (!result.ok) {
      continue;
    }
    const messages = parseWechatHistory(result.stdout);
    if (!messages.length) {
      continue;
    }
    chats.push({
      chat: session.chat,
      isGroup: session.isGroup,
      unread: session.unread,
      messages
    });
  }

  const messageCount = chats.reduce((sum, chat) => sum + chat.messages.length, 0);
  const seen = new Set((options.seenKeys ?? []).filter((item) => item.length > 0));
  const visible = withoutSeenMessages(chats, seen);
  return {
    ok: true,
    digest: {
      sessionsFingerprint: sessionFp,
      fingerprint: digestFingerprint(sessionFp, chats),
      text: renderDigest(visible.chats, sessionFp),
      messageKeys: visible.keys,
      scanned: { sessions: sessions.length, chats: chats.length, messages: messageCount },
      sessions
    }
  };
}
