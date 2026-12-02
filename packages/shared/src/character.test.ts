import { describe, expect, it } from "vitest";
import {
  EMPTY_CHARACTER_VOICE,
  mergeVoice,
  renderCharacterText,
  renderUserTitle,
  resolveWakeKeyword,
  sanitizeCharacterProfile
} from "./character";
import { DEFAULT_HOSHI_SETTINGS } from "./settings";

describe("renderCharacterText", () => {
  it("替换 {user} 与 {char}", () => {
    expect(renderCharacterText("{user}，我是{char}。", { userTitle: "哥哥", charName: "小星" })).toBe(
      "哥哥，我是小星。"
    );
  });

  it("未知与未闭合占位符原样保留", () => {
    expect(renderCharacterText("{user} {other} {char", { userTitle: "哥哥", charName: "小星" })).toBe(
      "哥哥 {other} {char"
    );
  });
});

describe("renderUserTitle", () => {
  it("开头与标点后替换", () => {
    expect(renderUserTitle("老师，晚安。", "哥哥")).toBe("哥哥，晚安。");
    expect(renderUserTitle("嗯？老师你在吗", "哥哥")).toBe("嗯？哥哥你在吗");
  });

  it("紧挨 CJK 的邻居不动", () => {
    expect(renderUserTitle("韩老师很忙", "哥哥")).toBe("韩老师很忙");
  });

  it("同一句混合", () => {
    expect(renderUserTitle("老师希望被叫做韩老师", "哥哥")).toBe("哥哥希望被叫做韩老师");
  });

  it("默认称呼不处理", () => {
    expect(renderUserTitle("老师好", "老师")).toBe("老师好");
  });
});

describe("mergeVoice", () => {
  it("非空覆盖，空继承", () => {
    const merged = mergeVoice(DEFAULT_HOSHI_SETTINGS.voice, {
      ...EMPTY_CHARACTER_VOICE,
      ttsVoice: "longwan_v2",
      gsvPromptText: "角色"
    });
    expect(merged.ttsVoice).toBe("longwan_v2");
    expect(merged.ttsModel).toBe(DEFAULT_HOSHI_SETTINGS.voice.ttsModel);
    expect(merged.gsvPromptText).toBe("角色");
    expect(merged.gsvBaseUrl).toBe(DEFAULT_HOSHI_SETTINGS.voice.gsvBaseUrl);
  });

  it("不修改全局对象", () => {
    const global = { ...DEFAULT_HOSHI_SETTINGS.voice };
    mergeVoice(global, { ...EMPTY_CHARACTER_VOICE, ttsVoice: "longwan_v2" });
    expect(global.ttsVoice).toBe(DEFAULT_HOSHI_SETTINGS.voice.ttsVoice);
  });
});

describe("resolveWakeKeyword", () => {
  it("角色合法优先，非法回退默认", () => {
    expect(resolveWakeKeyword("小星", "星奈")).toBe("小星");
    expect(resolveWakeKeyword("hi", "星奈")).toBe("星奈");
    expect(resolveWakeKeyword("", "星奈")).toBe("星奈");
  });
});

describe("sanitizeCharacterProfile", () => {
  it("只有 Live2D 时 avatar 纠正为 live2d", () => {
    const profile = sanitizeCharacterProfile(
      {
        id: "a",
        name: "A",
        avatar: "sprite",
        assets: { sprite: null, live2d: { dir: "/m", fingerprint: "f" } }
      },
      "a"
    );
    expect(profile.avatar).toBe("live2d");
  });

  it("称呼清洗与回落", () => {
    const profile = sanitizeCharacterProfile({ id: "a", userTitle: "  哥{哥}\n " }, "a");
    expect(profile.userTitle).toBe("哥哥");
    expect(sanitizeCharacterProfile({ id: "a", userTitle: "  " }, "a").userTitle).toBe("老师");
  });
});
