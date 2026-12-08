import { createHash } from "node:crypto";
import type { WechatWatchResult, WechatWatchSession } from "@hoshi/shared";
import type { WechatConfig } from "./cli";
import { runWechatCli } from "./cli";
import { isNoiseSession, parseWechatSessions, type WechatSessionSummary } from "./digest";

export { isNoiseSession };

/** 只对白名单里的“人找我”算指纹，公众号和没勾的会话都不影响提醒。 */
export function watchFingerprint(sessions: WechatSessionSummary[], whitelist: string[]): string {
  const allow = new Set(whitelist.map((item) => item.trim()).filter(Boolean));
  const body = sessions
    .filter(
      (session) =>
        !isNoiseSession(session) &&
        (allow.has(session.chat) || allow.has(session.username))
    )
    .map(
      (session) =>
        `${session.username}|${session.timestamp}|${session.unread}|${session.lastMessage}`
    )
    .sort()
    .join("\n");
  return createHash("sha1").update(body).digest("hex").slice(0, 16);
}

/** 只提醒还没读过的人消息；公众号/服务号与已读的一律不弹。 */
export function pickNoticeSessions(
  sessions: WechatSessionSummary[],
  whitelist: string[],
  limit = 3
): WechatWatchSession[] {
  const allow = new Set(whitelist.map((item) => item.trim()).filter(Boolean));
  if (!allow.size) {
    return [];
  }
  return sessions
    .filter(
      (session) =>
        !isNoiseSession(session) &&
        session.unread > 0 &&
        (allow.has(session.chat) || allow.has(session.username))
    )
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, Math.max(1, limit))
    .map((session) => ({
      chat: session.chat,
      username: session.username,
      isGroup: session.isGroup,
      unread: session.unread,
      lastMessage: session.lastMessage,
      timestamp: session.timestamp
    }));
}

export async function checkWechatWatch(
  cfg: WechatConfig,
  pathEnv: string | undefined,
  knownFingerprint: string,
  whitelist: string[]
): Promise<WechatWatchResult> {
  const result = await runWechatCli(cfg.cliPath, ["sessions", "--limit", "40"], undefined, pathEnv);
  if (!result.ok) {
    return {
      ok: false,
      error: (result.stderr || result.stdout).trim() || "读不到会话",
      changed: false,
      fingerprint: knownFingerprint,
      sessions: [],
      unreadTotal: 0
    };
  }
  const sessions = parseWechatSessions(result.stdout);
  const fingerprint = watchFingerprint(sessions, whitelist);
  const changed = fingerprint !== knownFingerprint;
  const picked = changed ? pickNoticeSessions(sessions, whitelist) : [];
  return {
    ok: true,
    changed,
    fingerprint,
    sessions: picked,
    unreadTotal: picked.reduce((sum, session) => sum + session.unread, 0)
  };
}
