import { describe, expect, it } from "vitest";
import {
  digestFingerprint,
  messageKey,
  parseWechatHistory,
  parseWechatSessions,
  pickActiveSessions,
  renderDigest,
  selectDigestSessions,
  sessionsFingerprint,
  shouldSkipWechatHistory,
  withoutSeenMessages,
  type WechatSessionSummary
} from "./digest";

const sessionsJson = JSON.stringify([
  {
    chat: "海园B405",
    username: "123@chatroom",
    is_group: true,
    unread: 3,
    last_message: "明早九点集合",
    timestamp: 1796000000
  },
  {
    chat: "导员",
    username: "wxid_a",
    is_group: false,
    unread: 0,
    last_message: "报名截止周五",
    timestamp: 1795000000
  }
]);

describe("parseWechatSessions", () => {
  it("读 chat / unread / 群标记", () => {
    const list = parseWechatSessions(sessionsJson);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ chat: "海园B405", unread: 3, isGroup: true });
    expect(parseWechatSessions("not json")).toEqual([]);
  });
});

describe("parseWechatHistory", () => {
  it("拆行内时间与发送人", () => {
    const raw = JSON.stringify({
      chat: "海园B405",
      messages: ["[2026-12-07 15:11] 林荣钦: 明早九点集合"]
    });
    expect(parseWechatHistory(raw)).toEqual([
      { time: "2026-12-07 15:11", sender: "林荣钦", text: "明早九点集合" }
    ]);
  });

  it("正文截断到 160 字", () => {
    const raw = JSON.stringify({ messages: [`[2026-12-07 15:11] a: ${"字".repeat(300)}`] });
    const text = parseWechatHistory(raw)[0]?.text ?? "";
    expect(text.length).toBeLessThanOrEqual(161);
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("sessionsFingerprint", () => {
  it("同样内容稳定，未读或末条变化就变", () => {
    const list = parseWechatSessions(sessionsJson);
    const base = sessionsFingerprint(list);
    expect(sessionsFingerprint(parseWechatSessions(sessionsJson))).toBe(base);
    const changed = list.map((item, index) =>
      index === 0 ? { ...item, unread: item.unread + 1 } : item
    );
    expect(sessionsFingerprint(changed)).not.toBe(base);
  });

  it("公众号未读变化不改变指纹", () => {
    const list = parseWechatSessions(sessionsJson);
    const base = sessionsFingerprint(list);
    const noisy: WechatSessionSummary[] = [
      ...list,
      {
        chat: "公众号",
        username: "brandsessionholder",
        isGroup: false,
        unread: 9,
        lastMessage: "广告",
        timestamp: 1
      }
    ];
    expect(sessionsFingerprint(noisy)).toBe(base);
    const bumped = noisy.map((item) =>
      item.username === "brandsessionholder" ? { ...item, unread: 12 } : item
    );
    expect(sessionsFingerprint(bumped)).toBe(base);
  });
});

describe("selectDigestSessions", () => {
  const now = 1796000000_000;

  it("不把公众号放进 history 候选", () => {
    const picked = selectDigestSessions(
      [
        {
          chat: "公众号",
          username: "brandsessionholder",
          isGroup: false,
          unread: 10,
          lastMessage: "",
          timestamp: now / 1000
        },
        { chat: "导员", username: "wxid_a", isGroup: false, unread: 1, lastMessage: "", timestamp: 0 }
      ],
      { maxChats: 8, hours: 24, now, fallback: false }
    );
    expect(picked.map((item) => item.chat)).toEqual(["导员"]);
  });

  it("没有活跃真人会话且关闭兜底时候选为空", () => {
    const picked = selectDigestSessions(
      [
        {
          chat: "公众号",
          username: "brandsessionholder",
          isGroup: false,
          unread: 10,
          lastMessage: "",
          timestamp: now / 1000
        },
        { chat: "旧", username: "wxid_old", isGroup: false, unread: 0, lastMessage: "", timestamp: 0 }
      ],
      { maxChats: 8, hours: 24, now, fallback: false }
    );
    expect(picked).toEqual([]);
  });
});

describe("withoutSeenMessages", () => {
  it("已总结过的消息不再进入摘录", () => {
    const chats = [
      {
        chat: "工作",
        isGroup: false,
        unread: 1,
        messages: [
          { time: "15:11", sender: "甲", text: "周五前交周报" },
          { time: "15:20", sender: "甲", text: "顺便把表发我" }
        ]
      }
    ];
    const seen = new Set([messageKey("工作", chats[0].messages[0])]);
    const split = withoutSeenMessages(chats, seen);
    expect(split.keys).toHaveLength(2);
    expect(split.chats).toHaveLength(1);
    expect(split.chats[0].messages.map((item) => item.text)).toEqual(["顺便把表发我"]);
    expect(renderDigest(split.chats, "fp")).not.toContain("周五前交周报");
  });
});

describe("shouldSkipWechatHistory", () => {
  it("指纹相同且非 force 时不翻历史", () => {
    expect(shouldSkipWechatHistory(false, "abc", "abc")).toBe(true);
    expect(shouldSkipWechatHistory(true, "abc", "abc")).toBe(false);
    expect(shouldSkipWechatHistory(false, "", "abc")).toBe(false);
    expect(shouldSkipWechatHistory(false, "abc", "def")).toBe(false);
  });
});

describe("pickActiveSessions", () => {
  it("优先未读，再按时间，最多 maxChats 个", () => {
    const now = 1796000000_000;
    const sessions: WechatSessionSummary[] = [
      { chat: "old", username: "old", isGroup: false, unread: 0, lastMessage: "", timestamp: 0 },
      { chat: "new", username: "new", isGroup: false, unread: 0, lastMessage: "", timestamp: now / 1000 },
      { chat: "unread", username: "unread", isGroup: true, unread: 2, lastMessage: "", timestamp: 0 }
    ];
    const picked = pickActiveSessions(sessions, { maxChats: 2, hours: 24, now });
    expect(picked.map((item) => item.chat)).toEqual(["unread", "new"]);
  });
});

describe("renderDigest", () => {
  it("标注未读、群与催办关键词，并受二级指纹约束", () => {
    const chats = [
      {
        chat: "海园B405",
        isGroup: true,
        unread: 3,
        messages: [{ time: "15:11", sender: "林荣钦", text: "报名接龙，明早交表" }]
      }
    ];
    const text = renderDigest(chats, "fp1");
    expect(text).toContain("（群，未读 3）");
    expect(text).toContain("[含“");
    const fp = digestFingerprint("fp1", chats);
    expect(digestFingerprint("fp1", chats)).toBe(fp);
    expect(digestFingerprint("fp2", chats)).not.toBe(fp);
  });
});
