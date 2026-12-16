export interface ModelSettings {
  apiKey: string;
  baseUrl: string;
  model: string;
  /** 采样温度；null 表示不发送，跟随服务端默认。 */
  temperature: number | null;
}

/** 对话模型配置槽；三套里启用一套，内容同步到 model。 */
export interface ModelProfile {
  id: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  temperature: number | null;
}

export const MODEL_PROFILE_IDS = ["1", "2", "3"] as const;

/** 识图服务商；enabled 关闭或 model 留空表示不启用，baseUrl/apiKey 留空沿用对话模型配置。 */
export interface VisionSettings {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface ChatSettings {
  contextBudget: number;
  compactTriggerToken: number;
  compactTriggerMsgCount: number;
  compactKeepRecent: number;
  referenceSites: string;
  memoryAutoWrite: boolean;
  deepseekApiKey: string;
  searchBaseUrl: string;
  searchModel: string;
}

export interface PresentationSettings {
  typeCharMs: number;
  sentenceGapMs: number;
  maxAssistantBubbles: number;
  fadeDelayMs: number;
  panelIdleCloseMs: number;
  soundVolume: number;
  /** 气泡里是否显示括号里的动作/环境描写；关掉只留台词，语音侧另有 parenSpeech。 */
  showParenText: boolean;
}

export interface PluginSettings {
  enabled: string[];
  configs: Record<string, Record<string, string>>;
}

export type TtsBackend = "dashscope" | "gpt-sovits";
export type AsrBackend = "dashscope" | "whisper";

export interface VoiceSettings {
  ttsBackend: TtsBackend;
  asrBackend: AsrBackend;
  dashscopeApiKey: string;
  dashscopeBaseUrl: string;
  hotwords: string;
  hotwordVocabularyId: string;
  ttsModel: string;
  ttsVoice: string;
  gsvBaseUrl: string;
  gsvRefAudioPath: string;
  /** 每行 `emotion=path` 或 `emotion=path|参考音频里说的字`；留空统一用 gsvRefAudioPath 与 gsvPromptText。 */
  gsvEmotionRefAudio: string;
  /** 关闭时无视 gsvEmotionRefAudio，所有句子都用 gsvRefAudioPath。 */
  gsvEmotionRefEnabled: boolean;
  gsvPromptText: string;
  gsvPromptLang: string;
  gsvGptWeights: string;
  gsvSovitsWeights: string;
  whisperBin: string;
  whisperModelPath: string;
  ttsEnabled: boolean;
  /** 括号里的话怎么念：auto 自动跳过动作描写，always 全念，never 全不念。 */
  parenSpeech: ParenSpeech;
}

export type ParenSpeech = "auto" | "always" | "never";

export type WakeSensitivity = "sensitive" | "standard" | "strict";

export const WAKE_KEYWORD_PATTERN = /^[\u4e00-\u9fa5]{2,12}$/;
export const WAKE_SILENCE_MIN = 1000;
export const WAKE_SILENCE_MAX = 3000;

export interface WakeSettings {
  enabled: boolean;
  /** 全局默认唤醒词；当前角色自带的唤醒词由 resolveWakeKeyword 在运行期解析，不写进设置。 */
  defaultKeyword: string;
  sensitivity: WakeSensitivity;
  /** 停顿多久算一句说完（毫秒）。 */
  silenceMs: number;
}

export interface KnowledgeEmbeddingSettings {
  provider: "dashscope" | "openai-compat" | "ollama";
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface KnowledgeSearchSettings {
  topK: number;
  minScore: number;
  contextBudgetChars: number;
  queryRewrite: "off" | "rewrite" | "multi";
}

export interface KnowledgeRerankSettings {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface KnowledgeSettings {
  enabled: boolean;
  embedding: KnowledgeEmbeddingSettings;
  search: KnowledgeSearchSettings;
  rerank: KnowledgeRerankSettings;
}

export interface ScreenSettings {
  enabled: boolean;
}

/** 本机微信读取（wechat-cli）；cliPath 留空按平台自动探测。 */
export interface WechatSettings {
  enabled: boolean;
  cliPath: string;
  /** 微信 db_storage / 账号目录；留空让 CLI 自己探测。 */
  dbDir: string;
  workdir: string;
  /** 定时把新消息整理成待办，同步到应用的「待办」。 */
  autoSync: boolean;
  /** 自动同步间隔（分钟），夹在 15–240。 */
  syncIntervalMinutes: number;
  /** 新消息出现时用桌宠气泡提醒，并把重要的记进待办。 */
  notifyNewMessages: boolean;
  /** 提醒白名单：只弹这些会话（填显示名或 wxid / chatroom id）。空表示不弹。 */
  notifyChats: string[];
}

export const WECHAT_WATCH_TICK_MS = 60_000;
/** 每次气泡提醒触发后，至少隔这么久才再跑一次模型，避免消息轰炸烧额度。 */
export const WECHAT_NOTICE_LLM_GAP_MS = 5 * 60_000;

export const WECHAT_SYNC_MIN_MINUTES = 15;
export const WECHAT_SYNC_MAX_MINUTES = 240;
export const WECHAT_SYNC_DEFAULT_MINUTES = 60;

export type AvatarKind = "sprite" | "live2d";

/** auto：按模型内容判定；其余值强制指定 */
export type Live2dModeSetting = "auto" | "emotion" | "vts";

export type Live2dFramingSetting = "auto" | "full" | "half";

export interface Live2dAutoToggles {
  head: boolean;
  body: boolean;
  blink: boolean;
  pose: boolean;
  variety: boolean;
  sound: boolean;
  /** 按模型预设目录 id 的自动触发开关；缺省视为开启 */
  presets?: Record<string, boolean>;
}

export const DEFAULT_LIVE2D_AUTO: Live2dAutoToggles = {
  head: true,
  body: true,
  blink: true,
  pose: true,
  variety: true,
  sound: true
};

export interface AppearanceSettings {
  wallpaper: boolean;
  avatar: AvatarKind;
  live2dDir: string;
  live2dLibrary: string[];
  live2dMode: Live2dModeSetting;
  avatarScale: number;
  /** 模型目录 -> 常驻外观表情名 */
  live2dAppearance: Record<string, string[]>;
  /** auto：待机半身、说话特写；full/half 强制构图 */
  live2dFraming: Live2dFramingSetting;
  /** 模型目录 -> 自动行为开关 */
  live2dAuto: Record<string, Live2dAutoToggles>;
}

export interface TelemetrySettings {
  enabled: boolean;
  shareScenes: boolean;
}

export interface HoshiSettings {
  model: ModelSettings;
  modelProfiles: ModelProfile[];
  activeModelProfile: string;
  vision: VisionSettings;
  chat: ChatSettings;
  presentation: PresentationSettings;
  plugins: PluginSettings;
  voice: VoiceSettings;
  wake: WakeSettings;
  knowledge: KnowledgeSettings;
  screen: ScreenSettings;
  wechat: WechatSettings;
  telemetry: TelemetrySettings;
  appearance: AppearanceSettings;
}

export const DEFAULT_HOSHI_SETTINGS: HoshiSettings = {
  model: {
    apiKey: "",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    temperature: null
  },
  modelProfiles: [
    { id: "1", apiKey: "", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", temperature: null },
    { id: "2", apiKey: "", baseUrl: "", model: "", temperature: null },
    { id: "3", apiKey: "", baseUrl: "", model: "", temperature: null }
  ],
  activeModelProfile: "1",
  vision: {
    enabled: true,
    baseUrl: "",
    apiKey: "",
    model: ""
  },
  chat: {
    contextBudget: 8000,
    compactTriggerToken: 6000,
    compactTriggerMsgCount: 80,
    compactKeepRecent: 24,
    referenceSites: "",
    memoryAutoWrite: true,
    deepseekApiKey: "",
    searchBaseUrl: "",
    searchModel: ""
  },
  presentation: {
    typeCharMs: 38,
    sentenceGapMs: 220,
    maxAssistantBubbles: 3,
    fadeDelayMs: 4000,
    panelIdleCloseMs: 12000,
    soundVolume: 0.8,
    showParenText: true
  },
  plugins: {
    enabled: [],
    configs: {}
  },
  voice: {
    ttsBackend: "dashscope",
    asrBackend: "dashscope",
    dashscopeApiKey: "",
    dashscopeBaseUrl: "",
    hotwords: "老师",
    hotwordVocabularyId: "",
    ttsModel: "cosyvoice-v2",
    ttsVoice: "longxiaochun_v2",
    gsvBaseUrl: "http://127.0.0.1:9880",
    gsvRefAudioPath: "",
    gsvEmotionRefAudio: "",
    gsvEmotionRefEnabled: false,
    gsvPromptText: "",
    gsvPromptLang: "zh",
    gsvGptWeights: "",
    gsvSovitsWeights: "",
    whisperBin: "",
    whisperModelPath: "",
    ttsEnabled: true,
    parenSpeech: "auto"
  },
  wake: {
    enabled: false,
    defaultKeyword: "星奈",
    sensitivity: "standard",
    silenceMs: 1200
  },
  knowledge: {
    enabled: true,
    embedding: {
      provider: "dashscope",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      apiKey: "",
      model: ""
    },
    search: {
      topK: 5,
      minScore: 0,
      contextBudgetChars: 2400,
      queryRewrite: "rewrite"
    },
    rerank: {
      enabled: true,
      baseUrl: "",
      apiKey: "",
      model: "gte-rerank-v2"
    }
  },
  screen: {
    enabled: false
  },
  wechat: {
    enabled: true,
    cliPath: "",
    dbDir: "",
    workdir: "",
    autoSync: false,
    syncIntervalMinutes: WECHAT_SYNC_DEFAULT_MINUTES,
    notifyNewMessages: true,
    notifyChats: []
  },
  telemetry: {
    enabled: true,
    shareScenes: false
  },
  appearance: {
    wallpaper: false,
    avatar: "sprite",
    live2dDir: "",
    live2dLibrary: [],
    live2dMode: "auto",
    avatarScale: 1,
    live2dAppearance: {},
    live2dFraming: "auto",
    live2dAuto: {}
  }
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function readParenSpeech(value: unknown, fallback: ParenSpeech): ParenSpeech {
  return value === "auto" || value === "always" || value === "never" ? value : fallback;
}

function readBoolean(value: unknown, fallback: boolean): boolean {  if (typeof value === "boolean") {
    return value;
  }
  if (value === "true" || value === 1) {
    return true;
  }
  if (value === "false" || value === 0) {
    return false;
  }
  return fallback;
}

function readPositiveInt(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    return fallback;
  }
  return Math.floor(n);
}

function readVolume(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) {
    return fallback;
  }
  return Math.min(1, Math.max(0, n));
}

/** null 原样保留（表示不发送）；空串、非数字回落，其余 clamp 到 [0, max]。 */
function readTemperature(value: unknown, fallback: number | null, max: number): number | null {
  if (value === null) {
    return null;
  }
  if (value === undefined || value === "") {
    return fallback;
  }
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) {
    return fallback;
  }
  return Math.min(max, Math.max(0, n));
}

/** 老配置没有 modelProfiles：第一槽承接原来的 model，其余留空。 */
function readModelProfiles(value: unknown, legacy: ModelSettings): ModelProfile[] {
  const list = Array.isArray(value) ? value : [];
  return MODEL_PROFILE_IDS.map((id, index) => {
    const raw = isRecord(list[index]) ? list[index] : {};
    const fallback =
      index === 0 && list.length === 0
        ? legacy
        : { apiKey: "", baseUrl: "", model: "", temperature: null };
    return {
      id,
      apiKey: readString(raw.apiKey, fallback.apiKey).trim(),
      baseUrl: readString(raw.baseUrl, fallback.baseUrl).trim(),
      model: readString(raw.model, fallback.model).trim(),
      temperature: readTemperature(raw.temperature, fallback.temperature, 2)
    };
  });
}

function readActiveModelProfile(value: unknown, profiles: ModelProfile[]): string {
  return typeof value === "string" && profiles.some((profile) => profile.id === value)
    ? value
    : profiles[0].id;
}

export function resolveCosyVoicePair(
  model: string,
  voice: string
): { model: string; voice: string } {
  let nextModel = model.trim();
  let nextVoice = voice.trim();
  const looksVoice = (value: string): boolean =>
    /^(long|loong)/i.test(value) && !value.includes("cosyvoice");
  if (looksVoice(nextModel) && !looksVoice(nextVoice)) {
    nextVoice = nextModel;
    nextModel = "cosyvoice-v2";
  }
  if (!nextModel || nextModel.includes("v3")) {
    nextModel = "cosyvoice-v2";
    if (!nextVoice || nextVoice === "longxiaochun" || nextVoice.endsWith("_v3")) {
      nextVoice = nextVoice.endsWith("_v3")
        ? nextVoice.replace(/_v3$/, "_v2")
        : "longxiaochun_v2";
    }
  }
  if (!nextVoice) {
    nextVoice = "longxiaochun_v2";
  }
  if (nextModel.includes("v2") && (nextVoice === "longxiaochun" || nextVoice.endsWith("_v3"))) {
    nextVoice = nextVoice === "longxiaochun" ? "longxiaochun_v2" : nextVoice.replace(/_v3$/, "_v2");
  }
  return { model: nextModel, voice: nextVoice };
}

export function resolveHoshiSettings(stored: unknown): HoshiSettings {
  const seeded: HoshiSettings = {
    model: { ...DEFAULT_HOSHI_SETTINGS.model },
    modelProfiles: DEFAULT_HOSHI_SETTINGS.modelProfiles.map((profile) => ({ ...profile })),
    activeModelProfile: DEFAULT_HOSHI_SETTINGS.activeModelProfile,
    vision: { ...DEFAULT_HOSHI_SETTINGS.vision },
    chat: { ...DEFAULT_HOSHI_SETTINGS.chat },
    presentation: { ...DEFAULT_HOSHI_SETTINGS.presentation },
    plugins: {
      enabled: [],
      configs: mergePluginConfigs({})
    },
    voice: { ...DEFAULT_HOSHI_SETTINGS.voice },
    wake: { ...DEFAULT_HOSHI_SETTINGS.wake },
    knowledge: {
      enabled: DEFAULT_HOSHI_SETTINGS.knowledge.enabled,
      embedding: { ...DEFAULT_HOSHI_SETTINGS.knowledge.embedding },
      search: { ...DEFAULT_HOSHI_SETTINGS.knowledge.search },
      rerank: { ...DEFAULT_HOSHI_SETTINGS.knowledge.rerank }
    },
    screen: { ...DEFAULT_HOSHI_SETTINGS.screen },
    wechat: { ...DEFAULT_HOSHI_SETTINGS.wechat },
    telemetry: { ...DEFAULT_HOSHI_SETTINGS.telemetry },
    appearance: { ...DEFAULT_HOSHI_SETTINGS.appearance }
  };

  if (!isRecord(stored)) {
    return seeded;
  }

  const model = isRecord(stored.model) ? stored.model : {};
  const vision = isRecord(stored.vision) ? stored.vision : {};
  const chat = isRecord(stored.chat) ? stored.chat : {};
  const presentation = isRecord(stored.presentation) ? stored.presentation : {};
  const plugins = isRecord(stored.plugins) ? stored.plugins : {};
  const voice = isRecord(stored.voice) ? stored.voice : {};
  const wake = isRecord(stored.wake) ? stored.wake : {};
  const knowledge = isRecord(stored.knowledge) ? stored.knowledge : {};
  const screen = isRecord(stored.screen) ? stored.screen : {};
  const wechat = isRecord(stored.wechat) ? stored.wechat : {};
  const telemetry = isRecord(stored.telemetry) ? stored.telemetry : {};
  const appearance = isRecord(stored.appearance) ? stored.appearance : {};

  const ttsBackendRaw = readString(voice.ttsBackend, seeded.voice.ttsBackend);
  const ttsBackend: TtsBackend = ttsBackendRaw === "gpt-sovits" ? "gpt-sovits" : "dashscope";
  const asrBackendRaw = readString(voice.asrBackend, seeded.voice.asrBackend);
  const asrBackend: AsrBackend = asrBackendRaw === "whisper" ? "whisper" : "dashscope";

  const resolvedModel: ModelSettings = {
    apiKey: readString(model.apiKey, seeded.model.apiKey).trim() || seeded.model.apiKey,
    baseUrl: readString(model.baseUrl, seeded.model.baseUrl).trim() || seeded.model.baseUrl,
    model: readString(model.model, seeded.model.model).trim() || seeded.model.model,
    temperature: readTemperature(model.temperature, seeded.model.temperature, 2)
  };
  const modelProfiles = readModelProfiles(stored.modelProfiles, resolvedModel);

  return {
    model: resolvedModel,
    modelProfiles,
    activeModelProfile: readActiveModelProfile(stored.activeModelProfile, modelProfiles),
    // 旧配置把识图模型名写在 model.visionModel 或 screen.visionModel；baseUrl/apiKey 留空时运行期沿用对话配置。
    vision: {
      enabled: readBoolean(vision.enabled, seeded.vision.enabled),
      baseUrl: readString(vision.baseUrl, "").trim(),
      apiKey: readString(vision.apiKey, "").trim(),
      model:
        readString(vision.model, "").trim() ||
        readString(model.visionModel, "").trim() ||
        readString(screen.visionModel, "").trim()
    },
    chat: {
      contextBudget: readPositiveInt(chat.contextBudget, seeded.chat.contextBudget),
      compactTriggerToken: readPositiveInt(
        chat.compactTriggerToken,
        seeded.chat.compactTriggerToken
      ),
      compactTriggerMsgCount: readPositiveInt(
        chat.compactTriggerMsgCount,
        seeded.chat.compactTriggerMsgCount
      ),
      compactKeepRecent: readPositiveInt(chat.compactKeepRecent, seeded.chat.compactKeepRecent),
      referenceSites: readString(chat.referenceSites, seeded.chat.referenceSites),
      memoryAutoWrite: readBoolean(chat.memoryAutoWrite, seeded.chat.memoryAutoWrite),
      deepseekApiKey:
        readString(chat.deepseekApiKey, seeded.chat.deepseekApiKey).trim() || seeded.chat.deepseekApiKey,
      searchBaseUrl: readString(chat.searchBaseUrl, "").trim(),
      searchModel: readString(chat.searchModel, "").trim()
    },
    presentation: {
      typeCharMs: readPositiveInt(presentation.typeCharMs, seeded.presentation.typeCharMs),
      sentenceGapMs: readPositiveInt(presentation.sentenceGapMs, seeded.presentation.sentenceGapMs),
      maxAssistantBubbles: readPositiveInt(
        presentation.maxAssistantBubbles,
        seeded.presentation.maxAssistantBubbles
      ),
      fadeDelayMs: readPositiveInt(presentation.fadeDelayMs, seeded.presentation.fadeDelayMs),
      panelIdleCloseMs: readPositiveInt(
        presentation.panelIdleCloseMs,
        seeded.presentation.panelIdleCloseMs
      ),
      soundVolume: readVolume(presentation.soundVolume, seeded.presentation.soundVolume),
      showParenText: readBoolean(presentation.showParenText, seeded.presentation.showParenText)
    },
    plugins: {
      enabled: readEnabled(plugins.enabled),
      configs: mergePluginConfigs(plugins.configs)
    },
    voice: {
      ttsBackend,
      asrBackend,
      dashscopeApiKey: readString(voice.dashscopeApiKey, seeded.voice.dashscopeApiKey),
      dashscopeBaseUrl: readString(voice.dashscopeBaseUrl, seeded.voice.dashscopeBaseUrl).trim(),
      hotwords: readString(voice.hotwords, seeded.voice.hotwords),
      hotwordVocabularyId: readString(voice.hotwordVocabularyId, seeded.voice.hotwordVocabularyId).trim(),
      ...(() => {
        const pair = resolveCosyVoicePair(
          readString(voice.ttsModel, seeded.voice.ttsModel).trim() || seeded.voice.ttsModel,
          readString(voice.ttsVoice, seeded.voice.ttsVoice).trim() || seeded.voice.ttsVoice
        );
        return { ttsModel: pair.model, ttsVoice: pair.voice };
      })(),
      gsvBaseUrl: readString(voice.gsvBaseUrl, seeded.voice.gsvBaseUrl).trim() || seeded.voice.gsvBaseUrl,
      gsvRefAudioPath: readString(voice.gsvRefAudioPath, seeded.voice.gsvRefAudioPath),
      gsvEmotionRefAudio: readString(voice.gsvEmotionRefAudio, ""),
      gsvEmotionRefEnabled: readBoolean(voice.gsvEmotionRefEnabled, seeded.voice.gsvEmotionRefEnabled),
      gsvPromptText: readString(voice.gsvPromptText, seeded.voice.gsvPromptText),
      gsvPromptLang: readString(voice.gsvPromptLang, seeded.voice.gsvPromptLang).trim() || "zh",
      gsvGptWeights: readString(voice.gsvGptWeights, seeded.voice.gsvGptWeights),
      gsvSovitsWeights: readString(voice.gsvSovitsWeights, seeded.voice.gsvSovitsWeights),
      whisperBin: readString(voice.whisperBin, seeded.voice.whisperBin).trim(),
      whisperModelPath: readString(voice.whisperModelPath, seeded.voice.whisperModelPath).trim(),
      ttsEnabled: readBoolean(voice.ttsEnabled, seeded.voice.ttsEnabled),
      parenSpeech: readParenSpeech(voice.parenSpeech, seeded.voice.parenSpeech)
    },
    wake: resolveWake(wake, seeded.wake),
    knowledge: resolveKnowledge(knowledge, seeded.knowledge),
    screen: {
      enabled: readBoolean(screen.enabled, seeded.screen.enabled)
    },
    wechat: {
      enabled: readBoolean(wechat.enabled, seeded.wechat.enabled),
      cliPath: readString(wechat.cliPath, "").trim(),
      dbDir: readString(wechat.dbDir, "").trim(),
      workdir: readString(wechat.workdir, "").trim(),
      autoSync: readBoolean(wechat.autoSync, seeded.wechat.autoSync),
      notifyNewMessages: readBoolean(wechat.notifyNewMessages, seeded.wechat.notifyNewMessages),
      notifyChats: readUniqueStrings(wechat.notifyChats),
      syncIntervalMinutes: Math.min(
        WECHAT_SYNC_MAX_MINUTES,
        Math.max(
          WECHAT_SYNC_MIN_MINUTES,
          readPositiveInt(wechat.syncIntervalMinutes, seeded.wechat.syncIntervalMinutes)
        )
      )
    },
    telemetry: {
      enabled: readBoolean(telemetry.enabled, seeded.telemetry.enabled),
      shareScenes: readBoolean(telemetry.shareScenes, seeded.telemetry.shareScenes)
    },
    appearance: resolveAppearance(appearance, seeded.appearance)
  };
}

function resolveWake(value: Record<string, unknown>, seeded: WakeSettings): WakeSettings {
  const keyword = readString(
    value.defaultKeyword,
    readString(value.keyword, seeded.defaultKeyword)
  ).trim();
  const sensitivity = value.sensitivity;
  const nextSensitivity: WakeSensitivity =
    sensitivity === "sensitive" || sensitivity === "strict" || sensitivity === "standard"
      ? sensitivity
      : seeded.sensitivity;
  const rawSilence = Number(value.silenceMs);
  const silence = Number.isFinite(rawSilence) ? Math.round(rawSilence) : seeded.silenceMs;
  return {
    enabled: readBoolean(value.enabled, seeded.enabled),
    defaultKeyword: WAKE_KEYWORD_PATTERN.test(keyword) ? keyword : seeded.defaultKeyword,
    sensitivity: nextSensitivity,
    silenceMs: Math.min(WAKE_SILENCE_MAX, Math.max(WAKE_SILENCE_MIN, silence))
  };
}

function resolveAppearance(value: Record<string, unknown>, seeded: AppearanceSettings): AppearanceSettings {
  const live2dDir = readString(value.live2dDir, seeded.live2dDir).trim();
  const seen = new Set<string>();
  const live2dLibrary: string[] = [];
  const raw = Array.isArray(value.live2dLibrary) ? value.live2dLibrary : [];
  for (const item of raw) {
    if (typeof item !== "string") {
      continue;
    }
    const dir = item.trim();
    if (!dir || seen.has(dir)) {
      continue;
    }
    seen.add(dir);
    live2dLibrary.push(dir);
  }
  if (live2dDir && !seen.has(live2dDir)) {
    live2dLibrary.push(live2dDir);
  }
  return {
    wallpaper: readBoolean(value.wallpaper, seeded.wallpaper),
    avatar: value.avatar === "live2d" ? "live2d" : "sprite",
    live2dDir,
    live2dLibrary,
    live2dMode: readLive2dMode(value.live2dMode, seeded.live2dMode),
    avatarScale: readAvatarScale(value.avatarScale, seeded.avatarScale),
    live2dAppearance: readLive2dAppearance(value.live2dAppearance, seeded.live2dAppearance),
    live2dFraming: readLive2dFraming(value.live2dFraming, seeded.live2dFraming),
    live2dAuto: readLive2dAuto(value.live2dAuto, seeded.live2dAuto)
  };
}

function readLive2dFraming(value: unknown, fallback: Live2dFramingSetting): Live2dFramingSetting {
  return value === "auto" || value === "full" || value === "half" ? value : fallback;
}

function readLive2dAuto(
  value: unknown,
  fallback: Record<string, Live2dAutoToggles>
): Record<string, Live2dAutoToggles> {
  if (!isRecord(value)) {
    return { ...fallback };
  }
  const out: Record<string, Live2dAutoToggles> = {};
  for (const [key, raw] of Object.entries(value)) {
    const dir = key.trim();
    if (!dir || !isRecord(raw)) {
      continue;
    }
    const toggles: Live2dAutoToggles = { ...DEFAULT_LIVE2D_AUTO };
    for (const field of ["head", "body", "blink", "pose", "variety", "sound"] as const) {
      if (typeof raw[field] === "boolean") {
        toggles[field] = raw[field];
      }
    }
    if (isRecord(raw.presets)) {
      const presets: Record<string, boolean> = {};
      for (const [presetId, enabled] of Object.entries(raw.presets)) {
        const id = presetId.trim();
        if (id && typeof enabled === "boolean") {
          presets[id] = enabled;
        }
      }
      if (Object.keys(presets).length > 0) {
        toggles.presets = presets;
      }
    }
    out[dir] = toggles;
  }
  return out;
}

function readLive2dAppearance(
  value: unknown,
  fallback: Record<string, string[]>
): Record<string, string[]> {
  if (!isRecord(value)) {
    return { ...fallback };
  }
  const out: Record<string, string[]> = {};
  for (const [key, raw] of Object.entries(value)) {
    const dir = key.trim();
    if (!dir || !Array.isArray(raw)) {
      continue;
    }
    const names: string[] = [];
    for (const item of raw) {
      if (typeof item !== "string") {
        continue;
      }
      const name = item.trim();
      if (name && !names.includes(name)) {
        names.push(name);
      }
    }
    if (names.length > 0) {
      out[dir] = names;
    }
  }
  return out;
}

export const AVATAR_SCALE_MIN = 0.6;
export const AVATAR_SCALE_MAX = 1.6;

function readAvatarScale(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) {
    return fallback;
  }
  return Math.min(AVATAR_SCALE_MAX, Math.max(AVATAR_SCALE_MIN, Math.round(n * 100) / 100));
}

function readLive2dMode(value: unknown, fallback: Live2dModeSetting): Live2dModeSetting {
  return value === "emotion" || value === "vts" || value === "auto" ? value : fallback;
}

function resolveQueryRewrite(value: unknown): "off" | "rewrite" | "multi" {
  return value === "rewrite" || value === "multi" ? value : "off";
}

function resolveKnowledge(value: Record<string, unknown>, seeded: KnowledgeSettings): KnowledgeSettings {
  const embedding = isRecord(value.embedding) ? value.embedding : {};
  const search = isRecord(value.search) ? value.search : {};
  const rerank = isRecord(value.rerank) ? value.rerank : {};
  const providerRaw = readString(embedding.provider, seeded.embedding.provider);
  const provider: KnowledgeEmbeddingSettings["provider"] =
    providerRaw === "openai-compat" || providerRaw === "ollama" ? providerRaw : "dashscope";
  const minScoreRaw = Number(search.minScore);
  const minScore = Number.isFinite(minScoreRaw)
    ? Math.min(1, Math.max(0, minScoreRaw))
    : seeded.search.minScore;
  return {
    enabled: readBoolean(value.enabled, seeded.enabled),
    embedding: {
      provider,
      baseUrl:
        readString(embedding.baseUrl, seeded.embedding.baseUrl).trim() || seeded.embedding.baseUrl,
      apiKey: readString(embedding.apiKey, seeded.embedding.apiKey).trim(),
      model: readString(embedding.model, "").trim()
    },
    search: {
      topK: readPositiveInt(search.topK, seeded.search.topK),
      minScore,
      contextBudgetChars: readPositiveInt(search.contextBudgetChars, seeded.search.contextBudgetChars),
      queryRewrite: resolveQueryRewrite(search.queryRewrite)
    },
    rerank: {
      enabled: readBoolean(rerank.enabled, seeded.rerank.enabled),
      baseUrl: readString(rerank.baseUrl, seeded.rerank.baseUrl).trim(),
      apiKey: readString(rerank.apiKey, seeded.rerank.apiKey).trim(),
      model: readString(rerank.model, seeded.rerank.model).trim() || seeded.rerank.model
    }
  };
}

function readEnabled(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const id = item.trim();
    if (id && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}

function readStringMap(value: unknown): Record<string, string> {
  if (!isRecord(value)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") {
      result[key] = entry;
    }
  }
  return result;
}

function readUniqueStrings(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const text = item.trim();
    if (!text || seen.has(text)) {
      continue;
    }
    seen.add(text);
    out.push(text);
  }
  return out;
}

function mergePluginConfigs(value: unknown): Record<string, Record<string, string>> {
  const configs: Record<string, Record<string, string>> = {};
  if (isRecord(value)) {
    for (const [id, entry] of Object.entries(value)) {
      if (id === "web_search") {
        continue;
      }
      configs[id] = readStringMap(entry);
    }
  }
  return configs;
}
