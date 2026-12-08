import { describe, expect, it } from "vitest";
import { continuesGlance, GLANCE_INTERVAL_MS, matchGlanceInterval, PET_SCREEN_TURN_NOTE, screenForTurn, userContentWithScreen } from "./content";

describe("screenForTurn", () => {
  const screen = { mime: "image/jpeg" as const, data: "QQ==" };

  it("普通聊天不带屏幕", () => {
    expect(screenForTurn("句子切分还是不准", screen)).toBeNull();
    expect(screenForTurn("你好", screen)).toBeNull();
    expect(screenForTurn("看这个", null)).toBeNull();
  });

  it("话里指着画面时才带上", () => {
    expect(screenForTurn("这个报错什么意思", screen)).toEqual(screen);
    expect(screenForTurn("看这个", screen)).toEqual(screen);
  });
});

describe("matchGlanceInterval", () => {
  const open = { id: "interval-1", sessionId: "s", at: 1_000 };

  it("接话进入当前区间", () => {
    expect(continuesGlance("你又懂了")).toBe(true);
    expect(continuesGlance("真的吗")).toBe(true);
    expect(
      matchGlanceInterval({
        enabled: true,
        kind: "chat",
        sessionId: "s",
        message: "你又懂了",
        now: 1_000,
        open
      })
    ).toBe("interval-1");
  });

  it("附和和纯指代算接话，带内容的短句不算", () => {
    expect(continuesGlance("嗯")).toBe(true);
    expect(continuesGlance("继续")).toBe(true);
    expect(continuesGlance("所以呢")).toBe(true);
    expect(continuesGlance("是吗")).toBe(true);
    expect(continuesGlance("好的")).toBe(true);
    expect(continuesGlance("这个呢")).toBe(true);
    expect(continuesGlance("刚才那个")).toBe(true);
    expect(continuesGlance("你晚饭吃了吗")).toBe(false);
    expect(continuesGlance("我们去吃饭好不好")).toBe(false);
    expect(continuesGlance("你好")).toBe(false);
    expect(continuesGlance("那里呢")).toBe(false);
  });

  it("屏幕关闭、别的会话、旧区间和普通话题都不进入", () => {
    expect(continuesGlance("今天吃什么")).toBe(false);
    expect(continuesGlance("帮我解释一下")).toBe(false);
    expect(continuesGlance("看这个报错")).toBe(false);
    const base = { kind: "chat" as const, sessionId: "s", message: "你又懂了", now: 1_000, open };
    expect(matchGlanceInterval({ ...base, enabled: false })).toBeNull();
    expect(matchGlanceInterval({ ...base, enabled: true, kind: "desk" })).toBeNull();
    expect(matchGlanceInterval({ ...base, enabled: true, sessionId: "other" })).toBeNull();
    expect(
      matchGlanceInterval({
        ...base,
        enabled: true,
        now: 2_000,
        open: { id: "new-interval", sessionId: "s", at: 2_000 }
      })
    ).toBe("new-interval");
    expect(
      matchGlanceInterval({
        ...base,
        enabled: true,
        now: 1_000 + GLANCE_INTERVAL_MS + 1
      })
    ).toBeNull();
    expect(matchGlanceInterval({ ...base, enabled: true, message: "今天吃什么" })).toBeNull();
  });
});

describe("userContentWithScreen", () => {
  it("没有屏幕时与只带附图的结果相同", () => {
    expect(userContentWithScreen("你好", [], null)).toBe("你好");
    const images = [{ mime: "image/png", data: "YQ==" }];
    expect(userContentWithScreen("你好", images, undefined)).toEqual([
      { type: "text", text: "你好" },
      { type: "image_url", image_url: { url: "data:image/png;base64,YQ==" } }
    ]);
  });

  it("没有附图时仍是内容数组，说明在屏幕图前面", () => {
    expect(userContentWithScreen("这个报错", [], { mime: "image/jpeg", data: "QQ==" })).toEqual([
      { type: "text", text: "这个报错" },
      { type: "text", text: PET_SCREEN_TURN_NOTE },
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,QQ==" } }
    ]);
  });

  it("附图和屏幕都在时，说明夹在中间", () => {
    const parts = userContentWithScreen(
      "看这个",
      [{ mime: "image/png", data: "YQ==" }],
      { mime: "image/jpeg", data: "QQ==" }
    );
    expect(parts).toEqual([
      { type: "text", text: "看这个" },
      { type: "image_url", image_url: { url: "data:image/png;base64,YQ==" } },
      { type: "text", text: PET_SCREEN_TURN_NOTE },
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,QQ==" } }
    ]);
  });
});
