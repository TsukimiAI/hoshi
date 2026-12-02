import { describe, expect, it } from "vitest";
import { DEFAULT_HOSHI_SETTINGS, resolveHoshiSettings } from "./settings";

describe("resolveHoshiSettings", () => {
  it("无存储时使用代码默认值", () => {
    expect(resolveHoshiSettings(null)).toEqual(DEFAULT_HOSHI_SETTINGS);
  });

  it("已存字段优先，缺省用代码默认值，空 Key 保持空", () => {
    const resolved = resolveHoshiSettings({
      model: { apiKey: "", model: "qwen-file" },
      chat: { contextBudget: 5000, deepseekApiKey: "" }
    });
    expect(resolved.model.apiKey).toBe("");
    expect(resolved.model.model).toBe("qwen-file");
    expect(resolved.model.baseUrl).toBe(DEFAULT_HOSHI_SETTINGS.model.baseUrl);
    expect(resolved.chat.contextBudget).toBe(5000);
    expect(resolved.chat.compactKeepRecent).toBe(24);
    expect(resolved.chat.referenceSites).toBe("");
    expect(resolved.chat.memoryAutoWrite).toBe(true);
    expect(resolved.chat.deepseekApiKey).toBe("");
    expect(resolved.chat.searchBaseUrl).toBe(DEFAULT_HOSHI_SETTINGS.chat.searchBaseUrl);
    expect(resolved.chat.searchModel).toBe(DEFAULT_HOSHI_SETTINGS.chat.searchModel);
    expect(resolved.plugins.enabled).toEqual([]);
    expect(resolved.plugins.configs.web_search).toBeUndefined();
  });

  it("非法数字回退默认值", () => {
    const resolved = resolveHoshiSettings({
      presentation: { typeCharMs: 0, fadeDelayMs: "bad" }
    });
    expect(resolved.presentation.typeCharMs).toBe(
      DEFAULT_HOSHI_SETTINGS.presentation.typeCharMs
    );
    expect(resolved.presentation.fadeDelayMs).toBe(
      DEFAULT_HOSHI_SETTINGS.presentation.fadeDelayMs
    );
  });

  it("保存时忽略人设字段并校验数字", () => {
    expect(
      resolveHoshiSettings(
        { persona: { systemPrompt: "自定义人设" }, chat: { contextBudget: 0 } },
        {}
      )
    ).toMatchObject({
      chat: { contextBudget: DEFAULT_HOSHI_SETTINGS.chat.contextBudget }
    });
    expect(
      resolveHoshiSettings({ persona: { systemPrompt: "自定义人设" } })
    ).not.toHaveProperty("persona");
  });

  it("插件启用与参考站点独立，丢弃旧 web_search 配置", () => {
    const resolved = resolveHoshiSettings({
      chat: { referenceSites: "https://a.com\nhttps://b.com" },
      plugins: {
        enabled: ["echo_tool", "echo_tool", ""],
        configs: { web_search: { apiKey: "x" }, echo_tool: { token: "t" } }
      }
    });
    expect(resolved.plugins.enabled).toEqual(["echo_tool"]);
    expect(resolved.plugins.configs.web_search).toBeUndefined();
    expect(resolved.plugins.configs.echo_tool).toEqual({ token: "t" });
    expect(resolved.chat.referenceSites).toBe("https://a.com\nhttps://b.com");
    expect(resolved.chat.memoryAutoWrite).toBe(true);
  });

  it("解析语音后端与热词", () => {
    expect(resolveHoshiSettings(null).voice.hotwords).toBe("老师");
    expect(resolveHoshiSettings({ voice: { ttsBackend: "gpt-sovits" } }).voice.ttsBackend).toBe(
      "gpt-sovits"
    );
    expect(resolveHoshiSettings({ voice: { ttsBackend: "bad" } }).voice.ttsBackend).toBe("dashscope");
    expect(
      resolveHoshiSettings({ voice: { hotwordVocabularyId: " vocab-1 " } }).voice.hotwordVocabularyId
    ).toBe("vocab-1");
    expect(resolveHoshiSettings(null).voice.ttsModel).toBe("cosyvoice-v2");
    expect(resolveHoshiSettings(null).voice.ttsVoice).toBe("longxiaochun_v2");
    expect(resolveHoshiSettings(null).voice.ttsEnabled).toBe(true);
    expect(resolveHoshiSettings({ voice: { ttsEnabled: false } }).voice.ttsEnabled).toBe(false);
    expect(resolveHoshiSettings({ voice: { ttsEnabled: "false" } }).voice.ttsEnabled).toBe(false);
    expect(
      resolveHoshiSettings({
        voice: { ttsModel: "cosyvoice-v3-flash", ttsVoice: "longxiaochun" }
      }).voice
    ).toMatchObject({ ttsModel: "cosyvoice-v2", ttsVoice: "longxiaochun_v2" });
    expect(
      resolveHoshiSettings({
        voice: { ttsModel: "longxiaochun_v3", ttsVoice: "" }
      }).voice
    ).toMatchObject({ ttsModel: "cosyvoice-v2", ttsVoice: "longxiaochun_v2" });
  });

  it("唤醒设置兼容旧配置并夹非法值", () => {
    expect(resolveHoshiSettings(null).wake).toEqual({
      enabled: false,
      defaultKeyword: "星奈",
      sensitivity: "standard",
      silenceMs: 1200
    });
    expect(resolveHoshiSettings({ model: { model: "x" } }).wake.defaultKeyword).toBe("星奈");
    expect(resolveHoshiSettings({ wake: { enabled: true } }).wake.enabled).toBe(true);
    expect(resolveHoshiSettings({ wake: { defaultKeyword: "hi" } }).wake.defaultKeyword).toBe("星奈");
    expect(resolveHoshiSettings({ wake: { defaultKeyword: " 小星 " } }).wake.defaultKeyword).toBe("小星");
    expect(resolveHoshiSettings({ wake: { keyword: " 小星 " } }).wake.defaultKeyword).toBe("小星");
    expect(resolveHoshiSettings({ wake: { sensitivity: "loud" as never } }).wake.sensitivity).toBe(
      "standard"
    );
    expect(resolveHoshiSettings({ wake: { sensitivity: "strict" } }).wake.sensitivity).toBe("strict");
    expect(resolveHoshiSettings({ wake: { silenceMs: 10 } }).wake.silenceMs).toBe(1000);
    expect(resolveHoshiSettings({ wake: { silenceMs: 99999 } }).wake.silenceMs).toBe(3000);
    expect(resolveHoshiSettings({ wake: { silenceMs: 1700 } }).wake.silenceMs).toBe(1700);
  });

  it("旧配置没有看着桌面时为关", () => {
    expect(resolveHoshiSettings(null).screen.enabled).toBe(false);
    expect(resolveHoshiSettings({ model: { model: "x" } }).screen.enabled).toBe(false);
    expect(resolveHoshiSettings({ screen: { enabled: true } }).screen.enabled).toBe(true);
  });

  it("识图配置独立保存，旧识图模型名迁移到新字段", () => {
    expect(resolveHoshiSettings(null).vision).toEqual({
      enabled: true,
      baseUrl: "",
      apiKey: "",
      model: ""
    });
    expect(
      resolveHoshiSettings({
        vision: { baseUrl: " https://dashscope.aliyuncs.com/compatible-mode/v1 ", apiKey: " sk-vl ", model: " qwen3-vl-plus " }
      }).vision
    ).toEqual({
      enabled: true,
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      apiKey: "sk-vl",
      model: "qwen3-vl-plus"
    });
    expect(resolveHoshiSettings({ model: { visionModel: "qwen3-vl-plus" } }).vision.model).toBe(
      "qwen3-vl-plus"
    );
    expect(resolveHoshiSettings({ screen: { visionModel: "qwen-vl-max" } }).vision.model).toBe(
      "qwen-vl-max"
    );
    expect(
      resolveHoshiSettings({
        vision: { model: "new-vl" },
        model: { visionModel: "old-vl" },
        screen: { visionModel: "screen-vl" }
      }).vision.model
    ).toBe("new-vl");
    expect(
      resolveHoshiSettings({ model: { visionModel: "old-vl" }, screen: { visionModel: "screen-vl" } })
        .vision.model
    ).toBe("old-vl");
    expect(resolveHoshiSettings(null).vision.baseUrl).toBe("");
    expect(resolveHoshiSettings({ vision: {} }).vision.baseUrl).toBe("");
  });

  it("识图开关默认开，人设输出层默认关且字段为空", () => {
    expect(resolveHoshiSettings(null).vision.enabled).toBe(true);
    expect(resolveHoshiSettings({ vision: { enabled: false } }).vision.enabled).toBe(false);
    expect(resolveHoshiSettings({ vision: { model: "qwen3-vl-plus" } }).vision.enabled).toBe(true);
    expect(resolveHoshiSettings(null).expression).toEqual({
      enabled: false,
      baseUrl: "",
      apiKey: "",
      model: ""
    });
    expect(
      resolveHoshiSettings({
        expression: {
          enabled: true,
          baseUrl: " https://api.example.com/v1 ",
          apiKey: " sk-rp ",
          model: " my-rp-model "
        }
      }).expression
    ).toEqual({
      enabled: true,
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-rp",
      model: "my-rp-model"
    });
  });

  it("壁纸只保留开关", () => {
    expect(resolveHoshiSettings(null).appearance).toEqual({
      wallpaper: false,
      avatar: "sprite",
      live2dDir: "",
      live2dLibrary: [],
      live2dMode: "auto",
      avatarScale: 1,
      live2dAppearance: {},
      live2dFraming: "auto",
      live2dAuto: {}
    });
    expect(
      resolveHoshiSettings({
        appearance: { wallpaper: true, history: ["abc12345", "../no"] }
      }).appearance
    ).toEqual({
      wallpaper: true,
      avatar: "sprite",
      live2dDir: "",
      live2dLibrary: [],
      live2dMode: "auto",
      avatarScale: 1,
      live2dAppearance: {},
      live2dFraming: "auto",
      live2dAuto: {}
    });
  });

  it("形象模式和模型目录分开保存", () => {
    expect(
      resolveHoshiSettings({
        appearance: { avatar: "live2d", live2dDir: " /tmp/haru " }
      }).appearance
    ).toEqual({
      wallpaper: false,
      avatar: "live2d",
      live2dDir: "/tmp/haru",
      live2dLibrary: ["/tmp/haru"],
      live2dMode: "auto",
      avatarScale: 1,
      live2dAppearance: {},
      live2dFraming: "auto",
      live2dAuto: {}
    });
    expect(resolveHoshiSettings({ appearance: { avatar: "nope" } }).appearance.avatar).toBe("sprite");
    expect(
      resolveHoshiSettings({
        appearance: { live2dDir: "/tmp/haru", live2dLibrary: [" /tmp/other ", "/tmp/haru", ""] }
      }).appearance.live2dLibrary
    ).toEqual(["/tmp/other", "/tmp/haru"]);
  });

  it("常驻外观按模型目录保存并去重", () => {
    expect(resolveHoshiSettings(null).appearance.live2dAppearance).toEqual({});
    expect(
      resolveHoshiSettings({
        appearance: { live2dAppearance: { " /tmp/a ": ["眼镜", "眼镜", "", 3], "": ["x"], "/tmp/b": "no" } }
      }).appearance.live2dAppearance
    ).toEqual({ "/tmp/a": ["眼镜"] });
  });

  it("live2d 模式默认为自动并拒绝非法值", () => {
    expect(resolveHoshiSettings(null).appearance.live2dMode).toBe("auto");
    expect(resolveHoshiSettings({ appearance: { live2dMode: "vts" } }).appearance.live2dMode).toBe(
      "vts"
    );
    expect(
      resolveHoshiSettings({ appearance: { live2dMode: "emotion" } }).appearance.live2dMode
    ).toBe("emotion");
    expect(resolveHoshiSettings({ appearance: { live2dMode: "nope" } }).appearance.live2dMode).toBe(
      "auto"
    );
  });

  it("可关闭记忆自动写入", () => {
    expect(resolveHoshiSettings({ chat: { memoryAutoWrite: false } }).chat.memoryAutoWrite).toBe(
      false
    );
    expect(resolveHoshiSettings({ chat: { deepseekApiKey: "" } }).chat.deepseekApiKey).toBe("");
  });
});
