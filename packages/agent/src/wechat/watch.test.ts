import { describe, expect, it } from "vitest";
import type { WechatSessionSummary } from "./digest";
import { isNoiseSession, pickNoticeSessions, watchFingerprint } from "./watch";

function session(patch: Partial<WechatSessionSummary>): WechatSessionSummary {
  return {
    chat: "海园B405",
    username: "123@chatroom",
    isGroup: true,
    unread: 1,
    lastMessage: "明早交表",
    timestamp: 1796000000,
    ...patch
  };
}

describe("isNoiseSession", () => {
  it("公众号、服务通知、企微应用不算人找我", () => {
    expect(isNoiseSession(session({ chat: "新消息", username: "brandsessionholder" }))).toBe(true);
    expect(isNoiseSession(session({ chat: "好想来零食乐园", username: "gh_b57de1beb7bd" }))).toBe(true);
    expect(isNoiseSession(session({ chat: "新闻", username: "newsapp" }))).toBe(true);
    expect(isNoiseSession(session({ chat: "文件传输助手", username: "filehelper" }))).toBe(true);
    expect(isNoiseSession(session({ chat: "订阅号", username: "gh_x" }))).toBe(true);
    expect(isNoiseSession(session({ chat: "服务通知", username: "brandservicesessionholder" }))).toBe(true);
    expect(isNoiseSession(session({ chat: "ww1@qy_g", username: "ww1@qy_g" }))).toBe(true);
    expect(isNoiseSession(session({ chat: "导员", username: "wxid_a", isGroup: false }))).toBe(false);
  });
});

describe("watchFingerprint", () => {
  const allow = ["海园B405", "123@chatroom"];
  it("公众号刷屏不改变指纹", () => {
    const base = [session({}), session({ chat: "公众号", username: "brandsessionholder", unread: 9 })];
    const fp = watchFingerprint(base, allow);
    const noisy = [session({}), session({ chat: "公众号", username: "brandsessionholder", unread: 12 })];
    expect(watchFingerprint(noisy, allow)).toBe(fp);
  });

  it("白名单外的人来消息也不变", () => {
    const fp = watchFingerprint([session({})], allow);
    const other = [session({}), session({ chat: "广告群", username: "999@chatroom", unread: 30 })];
    expect(watchFingerprint(other, allow)).toBe(fp);
    expect(watchFingerprint([session({})], [])).not.toBe(fp);
  });

  it("有人来消息就变", () => {
    const fp = watchFingerprint([session({})], allow);
    expect(watchFingerprint([session({ unread: 2 })], allow)).not.toBe(fp);
    expect(watchFingerprint([session({ lastMessage: "换个说法" })], allow)).not.toBe(fp);
  });
});

describe("pickNoticeSessions", () => {
  it("只留白名单里的未读，按时间倒序", () => {
    const picked = pickNoticeSessions([
      session({ chat: "老消息", username: "a", unread: 2, timestamp: 9 }),
      session({ chat: "公众号", username: "brandsessionholder", unread: 5, timestamp: 9 }),
      session({ chat: "新消息", username: "b", unread: 0, timestamp: 8 }),
      session({ chat: "未读群", username: "c", unread: 2, timestamp: 2 }),
      session({ chat: "第二个未读", username: "d", unread: 1, timestamp: 3 })
    ], ["c", "d"]);
    expect(picked.map((item) => item.chat)).toEqual(["第二个未读", "未读群"]);
    expect(pickNoticeSessions([session({})], [])).toEqual([]);
  });
});
