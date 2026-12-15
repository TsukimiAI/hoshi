type FormSettings = {
  model: { apiKey: string; baseUrl: string; model: string; temperature: number | null };
  modelProfiles: Array<{
    id: string;
    apiKey: string;
    baseUrl: string;
    model: string;
    temperature: number | null;
  }>;
  activeModelProfile: string;
  vision: { enabled: boolean; baseUrl: string; apiKey: string; model: string };
  chat: {
    contextBudget: number;
    compactTriggerToken: number;
    compactTriggerMsgCount: number;
    compactKeepRecent: number;
    referenceSites: string;
    memoryAutoWrite: boolean;
    deepseekApiKey: string;
    searchBaseUrl: string;
    searchModel: string;
  };
  presentation: {
    typeCharMs: number;
    sentenceGapMs: number;
    maxAssistantBubbles: number;
    fadeDelayMs: number;
    panelIdleCloseMs: number;
    soundVolume: number;
    showParenText: boolean;
  };
  plugins: {
    enabled: string[];
    configs: Record<string, Record<string, string>>;
  };
  voice: {
    ttsBackend: "dashscope" | "gpt-sovits";
    asrBackend: "dashscope" | "whisper";
    dashscopeApiKey: string;
    dashscopeBaseUrl: string;
    hotwords: string;
    hotwordVocabularyId: string;
    ttsModel: string;
    ttsVoice: string;
    gsvBaseUrl: string;
    gsvRefAudioPath: string;
    gsvEmotionRefAudio: string;
    gsvEmotionRefEnabled: boolean;
    gsvPromptText: string;
    gsvPromptLang: string;
    gsvGptWeights: string;
    gsvSovitsWeights: string;
    whisperBin: string;
    whisperModelPath: string;
    ttsEnabled: boolean;
    parenSpeech: "auto" | "always" | "never";
  };
  wake: {
    enabled: boolean;
    defaultKeyword: string;
    sensitivity: "sensitive" | "standard" | "strict";
    silenceMs: number;
  };
  knowledge: {
    enabled: boolean;
    embedding: {
      provider: "dashscope" | "openai-compat" | "ollama";
      baseUrl: string;
      apiKey: string;
      model: string;
    };
    search: { topK: number; minScore: number; contextBudgetChars: number; queryRewrite: "off" | "rewrite" | "multi" };
    rerank: { enabled: boolean; baseUrl: string; apiKey: string; model: string };
  };
  screen: {
    enabled: boolean;
  };
  wechat: {
    enabled: boolean;
    cliPath: string;
    dbDir: string;
    workdir: string;
    autoSync: boolean;
    syncIntervalMinutes: number;
    notifyNewMessages: boolean;
    notifyChats: string[];
  };
  telemetry: {
    enabled: boolean;
    shareScenes: boolean;
  };
  appearance: {
    wallpaper: boolean;
    avatar: "sprite" | "live2d";
    live2dDir: string;
    live2dLibrary?: string[];
    live2dMode?: "auto" | "emotion" | "vts";
    avatarScale?: number;
    live2dAppearance?: Record<string, string[]>;
  };
};

type PluginContributesView = {
  tools: Array<{ id: string; description?: string }>;
  ui: Array<{ id: string; slot: string; title: string; entry?: string }>;
  events: string[];
};

type PluginMarketItem = {
  key: string;
  id: string;
  name: string;
  description: string;
  version: string;
  author?: string;
  source: "builtin" | "local" | "workshop";
  enabled: boolean;
  error?: string;
  settingsFields: Array<{
    key: string;
    label: string;
    type: "text" | "password" | "textarea";
    placeholder?: string;
    required?: boolean;
    secret?: boolean;
    default?: string;
  }>;
  config: Record<string, string>;
  permissions: string[];
  contributes: PluginContributesView;
  hoshi?: string;
  preview?: boolean;
  installRef?: string;
  installedCommit?: string;
  canRollback?: boolean;
};

type WorkshopCatalogItem = {
  id: string;
  name?: string;
  description?: string;
  author?: string;
  version: string;
  hoshi?: string;
  permissions?: string[];
  contributes?: Partial<PluginContributesView>;
};

type WorkshopInstalledRecord = {
  id: string;
  name: string;
  version: string;
  sourceUrl: string;
  sourceRef: string;
  commit: string;
  preview: boolean;
  installedAt: number;
  permissions: string[];
  rollback: Array<{ version: string; installedAt: number; commit: string }>;
};

type WorkshopPreviewCandidate = {
  id: string;
  manifest: {
    id: string;
    name: string;
    description: string;
    version: string;
    author?: string;
    permissions: string[];
    contributes: PluginContributesView;
    settings: Array<{ key: string; label: string; type: string; required?: boolean; secret?: boolean; default?: string }>;
  };
  commit: string;
  sourceRef: string;
  preview: boolean;
};

type WorkshopPreviewData = {
  url: string;
  commit: string;
  sourceRef: string;
  preview: boolean;
  candidates: WorkshopPreviewCandidate[];
};

type WorkshopActionResult = {
  ok: boolean;
  error?: string;
  autoEnabled?: boolean;
  record?: { id: string; version: string; preview: boolean };
};

type WechatCheck = {
  id: string;
  label: string;
  status: "ok" | "warn" | "fail" | "skip";
  detail: string;
  action?: string;
};

type WechatDiagnostic = {
  ready: boolean;
  checks: WechatCheck[];
  cliPath: string;
  dbDir: string;
  detectedDbDirs: string[];
  terminalCommand?: string;
  platform: string;
};

type WechatTodoMeta = {
  lastSyncAt: number;
  lastError: string;
  count: number;
};

type MemoryItem = {
  id: string;
  text: string;
  kind: string;
  topic: string;
  scope?: "user" | "character";
  status: string;
  sourceSessionId: string | null;
  createdAt: string;
  updatedAt: string;
  ackedAt?: string | null;
  meta?: { source?: string; documentTitle?: string } | null;
};

type UsageTotals = {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  turns: number;
};

type UsageSummary = {
  all: UsageTotals;
  today: UsageTotals;
  byPurpose: Record<
    string,
    { all: UsageTotals; today: UsageTotals }
  >;
  sessions: Array<{
    sessionId: string;
    title: string;
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number;
    totalTokens: number;
    turns: number;
  }>;
};

interface CharacterSummaryView {
  id: string;
  name: string;
  avatar: "sprite" | "live2d";
  hasSprite: boolean;
  hasLive2d: boolean;
  active: boolean;
  configured: boolean;
  builtin: boolean;
}

interface CharacterVoiceView {
  ttsBackend: string;
  ttsModel: string;
  ttsVoice: string;
  gsvRefAudioPath: string;
  gsvEmotionRefAudio: string;
  gsvPromptText: string;
  gsvPromptLang: string;
  gsvGptWeights: string;
  gsvSovitsWeights: string;
}

interface CharacterProfileView {
  id: string;
  name: string;
  userTitle: string;
  prompt: string;
  defaultEmotion: string;
  thinkingEmotion: string;
  avatar: "sprite" | "live2d";
  avatarScale: number;
  live2dMode: "auto" | "emotion" | "vts";
  live2dFraming: "auto" | "full" | "half";
  live2dAppearance: string[];
  live2dAuto: unknown;
  assets: {
    sprite: { kind: "builtin" | "pack"; id: string } | null;
    live2d: { dir: string; fingerprint: string } | null;
  };
  voice: CharacterVoiceView;
  wakeKeyword: string;
  builtin: boolean;
  configured: boolean;
}

type CharacterResult = { ok: true; character: CharacterProfileView } | { ok: false; error: string };

interface SettingsApi {
  getSettings: () => Promise<FormSettings>;
  saveSettings: (settings: FormSettings) => Promise<FormSettings>;
  setAvatar?: (mode: "sprite" | "live2d") => Promise<FormSettings["appearance"]>;
  setLive2dMode?: (mode: "auto" | "emotion" | "vts") => Promise<FormSettings["appearance"]>;
  setAvatarScale?: (scale: number) => Promise<FormSettings["appearance"]>;
  listCharacters?: () => Promise<CharacterSummaryView[]>;
  getCharacter?: (id: string) => Promise<CharacterResult>;
  updateCharacter?: (id: string, patch: Partial<CharacterProfileView>) => Promise<CharacterResult>;
  activateCharacter?: (id: string) => Promise<CharacterResult>;
  createCharacter?: (name: string) => Promise<CharacterResult>;
  characterEmotions?: (id: string) => Promise<string[]>;
  polishCharacterPrompt?: (text: string) => Promise<string>;
  testCharacterVoice?: (id: string) => Promise<{ ok: true }>;
  duplicateCharacter?: (id: string) => Promise<CharacterResult>;
  removeCharacter?: (id: string) => Promise<
    { ok: true; stats: { sessions: number; memories: number } } | { ok: false; error: string }
  >;
  characterStats?: (id: string) => Promise<{ sessions: number; memories: number }>;
  importCharacterSprite?: () => Promise<
    | { ok: true; packId: string; missing: string[]; ignored: string[] }
    | { ok: false; error?: string }
  >;
  importCharacterLive2d?: () => Promise<
    | { ok: true; pending: { dir: string; fingerprint: string; ownerId: string | null } }
    | { ok: false; error?: string }
  >;
  exportCharacterFile?: (id: string) => Promise<{ ok: true } | { ok: false; error?: string }>;
  importCharacterFile?: () => Promise<{ ok: true; character: CharacterProfileView } | { ok: false; error?: string }>;
  live2dManifest?: (dir?: string) => Promise<
    { ok: true; manifest: { mode: "emotion" | "vts" } } | { ok: false; error: string }
  >;
  pickLive2dDir?: () => Promise<{ ok: boolean; dir?: string }>;
  useLive2dDir?: (dir: string) => Promise<{ ok: boolean }>;
  removeLive2dDir?: (dir: string) => Promise<{ ok: boolean }>;
  clearLive2dDir?: () => Promise<{ ok: true }>;
  onSettingsUpdated: (handler: (settings: FormSettings) => void) => void;
  listPlugins: () => Promise<{ plugins: PluginMarketItem[] }>;
  openPluginsDir: () => Promise<void>;
  listWorkshopCatalog: () => Promise<{
    plugins: WorkshopCatalogItem[];
    fetchedAt: number;
    fromCache: boolean;
  }>;
  listWorkshopInstalled: () => Promise<Record<string, WorkshopInstalledRecord>>;
  previewWorkshopUrl: (
    url: string
  ) => Promise<{ ok: true; preview: WorkshopPreviewData } | { ok: false; error: string }>;
  installWorkshopPlugin: (url: string) => Promise<WorkshopActionResult>;
  updateWorkshopPlugin: (pluginId: string) => Promise<WorkshopActionResult>;
  rollbackWorkshopPlugin: (pluginId: string) => Promise<WorkshopActionResult>;
  uninstallWorkshopPlugin: (pluginId: string) => Promise<{ ok: boolean; error?: string }>;
  listMemories: () => Promise<{ memories: MemoryItem[] }>;
  getUsage: () => Promise<UsageSummary>;
  deleteMemory: (id: string) => Promise<void>;
  updateMemory: (id: string, text: string) => Promise<MemoryItem>;
  testGsv: (baseUrl: string) => Promise<{ ok: true }>;
  wechatProbe?: (cliPath: string) => Promise<{ ok: boolean; log: string }>;
  wechatSyncStatus?: () => Promise<WechatTodoMeta>;
  wechatChatList?: (limit?: number) => Promise<
    { chat: string; username: string; isGroup: boolean; unread: number }[]
  >;
  wechatInstall?: () => Promise<{ ok: boolean; log: string }>;
  wechatInit?: (payload: { cliPath: string; dbDir: string }) => Promise<{ ok: boolean; log: string }>;
  wechatInitAdmin?: (payload: { cliPath: string; dbDir: string }) => Promise<{ ok: boolean; log: string }>;
  detectWechatDbDirs?: () => Promise<string[]>;
  pickWechatDbDir?: () => Promise<string>;
  openWechatWorkdir?: (workdir: string) => Promise<{ ok: boolean }>;
  wechatDiagnose?: (payload: {
    cliPath: string;
    dbDir: string;
    deep?: boolean;
  }) => Promise<WechatDiagnostic>;
  wechatFixOwner?: () => Promise<{ ok: boolean; log: string }>;
  saveWechatDbDir?: (dbDir: string) => Promise<{ ok: boolean }>;
  openWechatApp?: () => Promise<{ ok: boolean }>;
  copyText?: (text: string) => Promise<{ ok: boolean }>;
  whisperModelStatus: () => Promise<{
    ready: boolean;
    partialBytes: number;
    residualBytes: number;
    downloading: boolean;
    loaded: number;
    total: number;
  }>;
  downloadWhisperModel: () => Promise<{
    ok: true;
    path: string;
    skipped: boolean;
    stopped: boolean;
    busy: boolean;
  }>;
  stopWhisperDownload: () => Promise<{ ok: true }>;
  deleteWhisperModel: () => Promise<{ ok: boolean; removed: number }>;
  onWhisperDownloadProgress: (
    handler: (progress: { loaded: number; total: number }) => void
  ) => () => void;
  wakeModelStatus: () => Promise<{
    ready: boolean;
    partialBytes: number;
    downloading: boolean;
    loaded: number;
    total: number;
  }>;
  downloadWakeModels: () => Promise<{ ok: true; skipped: boolean; stopped: boolean; busy: boolean }>;
  stopWakeDownload: () => Promise<{ ok: true }>;
  deleteWakeModels: () => Promise<{ ok: boolean; removed: number }>;
  onWakeDownloadProgress: (
    handler: (progress: { loaded: number; total: number }) => void
  ) => () => void;
  getWallpaper?: () => Promise<string>;
  setWallpaper?: (dataUrl: string) => Promise<{ ok: true }>;
  clearWallpaper?: () => Promise<{ ok: true }>;
  getWallpaperHistory?: () => Promise<Array<{ id: string; url: string }>>;
  useWallpaperHistory?: (id: string) => Promise<{ ok: true }>;
}

function num(id: string): number {
  const value = Number((document.getElementById(id) as HTMLInputElement).value);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 1;
}

function numOrNull(id: string): number | null {
  const raw = (document.getElementById(id) as HTMLInputElement).value.trim();
  if (!raw) {
    return null;
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function text(id: string): string {
  return (document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement).value;
}

function fixTtsPair(model: string, voice: string): { model: string; voice: string } {
  let nextModel = model.trim();
  let nextVoice = voice.trim();
  const looksVoice = (value: string): boolean =>
    /^(long|loong)/i.test(value) && !value.includes("cosyvoice");
  if (looksVoice(nextModel) && !looksVoice(nextVoice)) {
    nextVoice = nextModel;
    nextModel = "cosyvoice-v2";
  }
  if (!nextModel || nextModel.includes("v3") || looksVoice(nextModel)) {
    nextModel = "cosyvoice-v2";
    if (!nextVoice || nextVoice === "longxiaochun" || nextVoice.endsWith("_v3")) {
      nextVoice = nextVoice.endsWith("_v3") ? nextVoice.replace(/_v3$/, "_v2") : "longxiaochun_v2";
    }
  }
  if (!nextVoice || nextVoice === "longxiaochun" || nextVoice.endsWith("_v3")) {
    nextVoice = nextVoice.endsWith("_v3") ? nextVoice.replace(/_v3$/, "_v2") : "longxiaochun_v2";
  }
  return { model: nextModel, voice: nextVoice };
}

function setText(id: string, value: string | number | null): void {
  (document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement).value =
    value === null ? "" : String(value);
}

function checkbox(id: string, fallback: boolean): boolean {
  const el = document.getElementById(id) as HTMLInputElement | null;
  return el ? el.checked : fallback;
}

const MODEL_SLOTS = [1, 2, 3] as const;

function updateModelSlotTitle(index: number): void {
  const title = document.getElementById(`model-slot-title-${index}`);
  if (!title) {
    return;
  }
  const name = (document.getElementById(`modelModel${index}`) as HTMLInputElement | null)?.value.trim();
  title.textContent = name ? `配置 ${index} · ${name}` : `配置 ${index}`;
}

function fillModelSlots(settings: FormSettings): void {
  const profiles = settings.modelProfiles?.length
    ? settings.modelProfiles
    : [{ ...settings.model, id: "1" }];
  const active = settings.activeModelProfile || "1";
  for (const index of MODEL_SLOTS) {
    const profile = profiles[index - 1] ?? {
      id: String(index),
      apiKey: "",
      baseUrl: "",
      model: "",
      temperature: null
    };
    setText(`modelApiKey${index}`, profile.apiKey);
    setText(`modelBaseUrl${index}`, profile.baseUrl);
    setText(`modelModel${index}`, profile.model);
    setText(`modelTemperature${index}`, profile.temperature ?? "");
    const enabled = document.getElementById(`modelSlotEnabled${index}`) as HTMLInputElement | null;
    const checked = profile.id === active;
    if (enabled) {
      enabled.checked = checked;
    }
    const slot = document.getElementById(`model-slot-${index}`) as HTMLDetailsElement | null;
    if (slot) {
      slot.open = checked;
    }
    updateModelSlotTitle(index);
  }
}

function readModelSlots(): { profiles: FormSettings["modelProfiles"]; active: string } {
  const profiles = MODEL_SLOTS.map((index) => ({
    id: String(index),
    apiKey: text(`modelApiKey${index}`).trim(),
    baseUrl: text(`modelBaseUrl${index}`).trim(),
    model: text(`modelModel${index}`).trim(),
    temperature: numOrNull(`modelTemperature${index}`)
  }));
  const active = MODEL_SLOTS.find((index) => checkbox(`modelSlotEnabled${index}`, false));
  return { profiles, active: active ? String(active) : profiles[0].id };
}

function bindModelSlots(): void {
  for (const index of MODEL_SLOTS) {
    const label = document.querySelector(`#model-slot-${index} .model-slot-enable`);
    label?.addEventListener("click", (event) => event.stopPropagation());
    const enabled = document.getElementById(`modelSlotEnabled${index}`) as HTMLInputElement | null;
    enabled?.addEventListener("change", () => {
      if (!enabled.checked) {
        return;
      }
      for (const other of MODEL_SLOTS) {
        if (other === index) {
          continue;
        }
        const input = document.getElementById(`modelSlotEnabled${other}`) as HTMLInputElement | null;
        if (input) {
          input.checked = false;
        }
      }
    });
    document
      .getElementById(`modelModel${index}`)
      ?.addEventListener("input", () => updateModelSlotTitle(index));
  }
}

function readPluginSettings(fallback: FormSettings["plugins"]): FormSettings["plugins"] {
  const boxes = document.querySelectorAll("[data-plugin-enable]");
  if (boxes.length === 0) {
    return fallback;
  }
  const enabled: string[] = [];
  boxes.forEach((input) => {
    const checkboxEl = input as HTMLInputElement;
    if (checkboxEl.checked && checkboxEl.dataset.pluginEnable) {
      enabled.push(checkboxEl.dataset.pluginEnable);
    }
  });
  const configs: Record<string, Record<string, string>> = {};
  document.querySelectorAll("[data-plugin-id][data-field-key]").forEach((node) => {
    const el = node as HTMLInputElement | HTMLTextAreaElement;
    const id = el.dataset.pluginId;
    const key = el.dataset.fieldKey;
    if (!id || !key) {
      return;
    }
    if (!configs[id]) {
      configs[id] = {};
    }
    configs[id][key] = el.value;
  });
  return { enabled, configs };
}

function readTtsBackend(): FormSettings["voice"]["ttsBackend"] {
  const checked = document.querySelector(
    'input[name="ttsBackend"]:checked'
  ) as HTMLInputElement | null;
  return checked?.value === "gpt-sovits" ? "gpt-sovits" : "dashscope";
}

function readAsrBackend(): FormSettings["voice"]["asrBackend"] {
  const checked = document.querySelector(
    'input[name="asrBackend"]:checked'
  ) as HTMLInputElement | null;
  return checked?.value === "whisper" ? "whisper" : "dashscope";
}

function kbQueryRewriteValue(): "off" | "rewrite" | "multi" {
  const el = document.getElementById("kbQueryRewrite") as HTMLSelectElement | null;
  const value = el?.value;
  return value === "rewrite" || value === "multi" ? value : "off";
}

function syncVoicePanels(): void {
  const gsv = readTtsBackend() === "gpt-sovits";
  document.getElementById("dashscope-fields")?.classList.toggle("hidden", gsv);
  document.getElementById("gsv-fields")?.classList.toggle("hidden", !gsv);
  document.getElementById("whisper-fields")?.classList.toggle("hidden", readAsrBackend() !== "whisper");
  const paths = document.getElementById("whisper-paths") as HTMLDetailsElement | null;
  if (paths) {
    const hasOverride = Boolean(
      (document.getElementById("whisperBin") as HTMLInputElement | null)?.value.trim() ||
        (document.getElementById("whisperModelPath") as HTMLInputElement | null)?.value.trim()
    );
    paths.open = hasOverride;
  }
}

let currentUserTitle = "老师";
let refreshCharacterPanel: (() => Promise<void>) | null = null;
let saveCharacterDraft: (() => Promise<void>) | null = null;

async function bootstrapSettings() {
  const hoshi = (window as Window & { hoshi?: SettingsApi }).hoshi;
  const form = document.getElementById("settings-form") as HTMLFormElement;
  const status = document.getElementById("save-status") as HTMLSpanElement;
  if (!hoshi) {
    status.textContent = "preload 未就绪";
    return;
  }

  let lastSettings: FormSettings | null = null;
  const refreshWallpaperPreview = async (): Promise<void> => {
    const preview = document.getElementById("wallpaper-preview");
    if (!preview) {
      return;
    }
    const url = lastSettings?.appearance.wallpaper && hoshi.getWallpaper ? await hoshi.getWallpaper() : "";
    if (!url) {
      preview.classList.add("hidden");
      preview.style.backgroundImage = "";
      return;
    }
    preview.classList.remove("hidden");
    preview.style.backgroundImage = `url("${url}")`;
  };
  const refreshWallpaperHistory = async (): Promise<void> => {
    const list = document.getElementById("wallpaper-history");
    if (!list) {
      return;
    }
    const items = hoshi.getWallpaperHistory ? await hoshi.getWallpaperHistory() : [];
    if (items.length === 0) {
      list.innerHTML = `<p class="memory-empty">暂无历史壁纸</p>`;
      return;
    }
    list.replaceChildren(
      ...items.map((item) => {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.wallpaperHistory = item.id;
        button.title = "使用这张";
        button.style.backgroundImage = `url("${item.url}")`;
        return button;
      })
    );
  };
  const fill = (settings: FormSettings): void => {
    lastSettings = settings;
    fillModelSlots(settings);
    setText("visionBaseUrl", settings.vision.baseUrl);
    setText("visionApiKey", settings.vision.apiKey);
    setText("visionModel", settings.vision.model);
    const visionEnabled = document.getElementById("visionEnabled") as HTMLInputElement | null;
    if (visionEnabled) {
      visionEnabled.checked = settings.vision.enabled === true;
    }
    setText("contextBudget", settings.chat.contextBudget);
    setText("compactTriggerToken", settings.chat.compactTriggerToken);
    setText("compactTriggerMsgCount", settings.chat.compactTriggerMsgCount);
    setText("compactKeepRecent", settings.chat.compactKeepRecent);
    setText("referenceSites", settings.chat.referenceSites);
    setText("deepseekApiKey", settings.chat.deepseekApiKey);
    setText("searchBaseUrl", settings.chat.searchBaseUrl);
    setText("searchModel", settings.chat.searchModel);
    const autoWrite = document.getElementById("memoryAutoWrite") as HTMLInputElement | null;
    if (autoWrite) {
      autoWrite.checked = settings.chat.memoryAutoWrite === true;
    }
    setText("typeCharMs", settings.presentation.typeCharMs);
    setText("sentenceGapMs", settings.presentation.sentenceGapMs);
    setText("maxAssistantBubbles", settings.presentation.maxAssistantBubbles);
    setText("fadeDelayMs", settings.presentation.fadeDelayMs);
    setText("panelIdleCloseMs", settings.presentation.panelIdleCloseMs);
    const showParenText = document.getElementById("showParenText") as HTMLInputElement | null;
    if (showParenText) {
      showParenText.checked = settings.presentation.showParenText !== false;
    }
    setText("hotwords", settings.voice.hotwords);
    setText("hotwordVocabularyId", settings.voice.hotwordVocabularyId);
    setText("dashscopeApiKey", settings.voice.dashscopeApiKey);
    setText("dashscopeBaseUrl", settings.voice.dashscopeBaseUrl);
    setText("whisperBin", settings.voice.whisperBin);
    setText("whisperModelPath", settings.voice.whisperModelPath);
    const tts = fixTtsPair(settings.voice.ttsModel, settings.voice.ttsVoice);
    setText("ttsModel", tts.model);
    setText("ttsVoice", tts.voice);
    const ttsEnabled = document.getElementById("ttsEnabled") as HTMLInputElement | null;
    if (ttsEnabled) {
      ttsEnabled.checked = settings.voice.ttsEnabled === true;
    }
    (document.getElementById("parenSpeech") as HTMLSelectElement).value = settings.voice.parenSpeech;
    setText("gsvBaseUrl", settings.voice.gsvBaseUrl);
    setText("gsvRefAudioPath", settings.voice.gsvRefAudioPath);
    setText("gsvEmotionRefAudio", settings.voice.gsvEmotionRefAudio);
    const gsvEmotionRefEnabled = document.getElementById("gsvEmotionRefEnabled") as HTMLInputElement | null;
    if (gsvEmotionRefEnabled) {
      gsvEmotionRefEnabled.checked = settings.voice.gsvEmotionRefEnabled === true;
    }
    setText("gsvPromptText", settings.voice.gsvPromptText);
    setText("gsvPromptLang", settings.voice.gsvPromptLang);
    setText("gsvGptWeights", settings.voice.gsvGptWeights);
    setText("gsvSovitsWeights", settings.voice.gsvSovitsWeights);
    const wakeEnabled = document.getElementById("wakeEnabled") as HTMLInputElement | null;
    if (wakeEnabled) {
      wakeEnabled.checked = settings.wake.enabled === true;
    }
    setText("wakeKeyword", settings.wake.defaultKeyword);
    const wakeSensitivity = document.getElementById("wakeSensitivity") as HTMLSelectElement | null;
    if (wakeSensitivity) {
      wakeSensitivity.value = settings.wake.sensitivity;
    }
    const wakeSilence = document.getElementById("wakeSilence") as HTMLSelectElement | null;
    if (wakeSilence) {
      wakeSilence.value = String(settings.wake.silenceMs);
    }
    const screenEnabled = document.getElementById("screenEnabled") as HTMLInputElement | null;
    if (screenEnabled) {
      screenEnabled.checked = settings.screen.enabled === true;
    }
    const wechatEnabled = document.getElementById("wechatEnabled") as HTMLInputElement | null;
    if (wechatEnabled) {
      wechatEnabled.checked = settings.wechat.enabled === true;
    }
    const wechatAutoSync = document.getElementById("wechatAutoSync") as HTMLInputElement | null;
    if (wechatAutoSync) {
      wechatAutoSync.checked = settings.wechat.autoSync === true;
    }
    const wechatNotifyNew = document.getElementById("wechatNotifyNew") as HTMLInputElement | null;
    if (wechatNotifyNew) {
      wechatNotifyNew.checked = settings.wechat.notifyNewMessages === true;
    }
    wechatNotifyChats = [...settings.wechat.notifyChats];
    renderChatPicker();
    const wechatSyncInterval = document.getElementById("wechatSyncInterval") as HTMLInputElement | null;
    if (wechatSyncInterval) {
      wechatSyncInterval.value = String(settings.wechat.syncIntervalMinutes);
    }
    const telemetryEnabled = document.getElementById("telemetryEnabled") as HTMLInputElement | null;
    if (telemetryEnabled) {
      telemetryEnabled.checked = settings.telemetry.enabled !== false;
    }
    const telemetryShareScenes = document.getElementById("telemetryShareScenes") as HTMLInputElement | null;
    if (telemetryShareScenes) {
      telemetryShareScenes.checked = settings.telemetry.shareScenes === true;
    }
    setText("wechatCliPath", settings.wechat.cliPath);
    setText("wechatDbDir", settings.wechat.dbDir);
    setText("wechatWorkdir", settings.wechat.workdir);
    void refreshWallpaperPreview();
    void refreshWallpaperHistory();
    const asr = settings.voice.asrBackend === "whisper" ? "whisper" : "dashscope";
    const asrRadio = document.querySelector(
      `input[name="asrBackend"][value="${asr}"]`
    ) as HTMLInputElement | null;
    if (asrRadio) {
      asrRadio.checked = true;
    }
    const backend = settings.voice.ttsBackend === "gpt-sovits" ? "gpt-sovits" : "dashscope";
    const radio = document.querySelector(
      `input[name="ttsBackend"][value="${backend}"]`
    ) as HTMLInputElement | null;
    if (radio) {
      radio.checked = true;
    }
    syncVoicePanels();
    setText("kbEmbeddingModel", settings.knowledge.embedding.model);
    setText("kbEmbeddingBaseUrl", settings.knowledge.embedding.baseUrl);
    setText("kbEmbeddingApiKey", settings.knowledge.embedding.apiKey);
    setText("kbTopK", settings.knowledge.search.topK);
    setText("kbMinScore", settings.knowledge.search.minScore);
    setText("kbQueryRewrite", settings.knowledge.search.queryRewrite);
    setText("kbRerankModel", settings.knowledge.rerank.model);
    const kbEnabled = document.getElementById("kbEnabled") as HTMLInputElement | null;
    if (kbEnabled) {
      kbEnabled.checked = settings.knowledge.enabled === true;
    }
    const kbRerankEnabled = document.getElementById("kbRerankEnabled") as HTMLInputElement | null;
    if (kbRerankEnabled) {
      kbRerankEnabled.checked = settings.knowledge.rerank.enabled === true;
    }
    paintAvatar(settings.appearance);
  };

  let workshopBusy = false;
  const workshopStatus = document.getElementById("workshop-status") as HTMLParagraphElement | null;
  const setWorkshopStatus = (message: string): void => {
    if (workshopStatus) {
      workshopStatus.textContent = message;
    }
  };
  const loadPlugins = async (): Promise<void> => {
    const [data, installed, catalog] = await Promise.all([
      hoshi.listPlugins(),
      hoshi.listWorkshopInstalled().catch(() => ({}) as Record<string, WorkshopInstalledRecord>),
      hoshi
        .listWorkshopCatalog()
        .catch(() => ({ plugins: [] as WorkshopCatalogItem[], fetchedAt: 0, fromCache: false }))
    ]);
    renderPlugins(data.plugins, installed);
    renderWorkshopCatalog(catalog.plugins, installed);
  };
  const refreshWorkshopCards = async (): Promise<void> => {
    try {
      await loadPlugins();
    } catch {
      // 错误由列表各自读取时忽略
    }
    window.setTimeout(() => void loadPlugins().catch(() => undefined), 350);
  };
  let lastPreviewUrl = "";
  const clearWorkshopPreview = (): void => {
    lastPreviewUrl = "";
    const box = document.getElementById("workshop-preview");
    if (box) {
      box.innerHTML = "";
    }
  };
  const runWorkshopAction = async (
    busyText: string,
    action: () => Promise<WorkshopActionResult | { ok: boolean; error?: string }>,
    successText: (result: { autoEnabled?: boolean; record?: { id: string; version: string; preview: boolean } }) => string
  ): Promise<void> => {
    if (workshopBusy) return;
    workshopBusy = true;
    setWorkshopStatus(busyText);
    try {
      const result = await action();
      if (!result.ok) {
        setWorkshopStatus(result.error || "操作失败");
        return;
      }
      setWorkshopStatus(successText(result as { autoEnabled?: boolean; record?: { id: string; version: string; preview: boolean } }));
      await refreshWorkshopCards();
    } catch (error) {
      setWorkshopStatus(error instanceof Error ? error.message : "操作失败");
    } finally {
      workshopBusy = false;
    }
  };
  const installWorkshopUrl = async (url: string): Promise<void> => {
    const raw = url.trim();
    if (!raw) {
      setWorkshopStatus("请先粘贴插件地址");
      return;
    }
    await runWorkshopAction(
      "安装中…",
      () => hoshi.installWorkshopPlugin(raw),
      (result) => {
        const name = result.record ? `${result.record.id} ${result.record.version}` : "插件";
        return result.autoEnabled
          ? `已安装 ${name} 并启用`
          : `已安装 ${name}，请填写下方必填配置后再启用`;
      }
    );
    clearWorkshopPreview();
  };
  const previewWorkshop = async (): Promise<void> => {
    const input = document.getElementById("workshop-url") as HTMLInputElement | null;
    const raw = input ? input.value.trim() : "";
    if (!raw) {
      setWorkshopStatus("请先粘贴插件地址");
      return;
    }
    if (workshopBusy) return;
    workshopBusy = true;
    setWorkshopStatus("解析中…");
    try {
      const result = await hoshi.previewWorkshopUrl(raw);
      if (!result.ok) {
        clearWorkshopPreview();
        setWorkshopStatus(result.error || "解析失败");
        return;
      }
      lastPreviewUrl = result.preview.url || raw;
      renderWorkshopPreview(result.preview);
      setWorkshopStatus(
        result.preview.preview
          ? `已解析预览版 ${result.preview.sourceRef}（${result.preview.commit.slice(0, 7)}）`
          : `已解析 ${result.preview.sourceRef}（${result.preview.commit.slice(0, 7)}）`
      );
    } catch (error) {
      clearWorkshopPreview();
      setWorkshopStatus(error instanceof Error ? error.message : "解析失败");
    } finally {
      workshopBusy = false;
    }
  };
  document.getElementById("workshop-preview-btn")?.addEventListener("click", () => {
    void previewWorkshop();
  });
  document.getElementById("workshop-install-btn")?.addEventListener("click", () => {
    const input = document.getElementById("workshop-url") as HTMLInputElement | null;
    void installWorkshopUrl(input ? input.value : "");
  });
  document.getElementById("workshop-refresh-btn")?.addEventListener("click", async () => {
    setWorkshopStatus("刷新中…");
    try {
      await loadPlugins();
      setWorkshopStatus("已刷新");
    } catch (error) {
      setWorkshopStatus(error instanceof Error ? error.message : "刷新失败");
    }
  });
  const handleWorkshopClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    const button = target?.closest("button") as HTMLButtonElement | null;
    if (!button) return;
    const installUrl = button.dataset.workshopInstallUrl;
    if (installUrl) {
      void installWorkshopUrl(installUrl);
      return;
    }
    const updateId = button.dataset.pluginUpdate;
    if (updateId) {
      void runWorkshopAction(
        "更新中…",
        () => hoshi.updateWorkshopPlugin(updateId),
        (result) => {
          const name = result.record ? `${result.record.id} ${result.record.version}` : updateId;
          return result.autoEnabled ? `已更新 ${name}` : `已更新 ${name}，请填写必填配置`;
        }
      );
      return;
    }
    const rollbackId = button.dataset.pluginRollback;
    if (rollbackId) {
      void runWorkshopAction(
        "回滚中…",
        () => hoshi.rollbackWorkshopPlugin(rollbackId),
        (result) => {
          const name = result.record ? `${result.record.id} ${result.record.version}` : rollbackId;
          return `已回滚到 ${name}`;
        }
      );
      return;
    }
    const uninstallId = button.dataset.pluginUninstall;
    if (uninstallId) {
      if (!window.confirm(`卸载插件 ${uninstallId}？配置也会一起删除`)) return;
      void runWorkshopAction(
        "卸载中…",
        () => hoshi.uninstallWorkshopPlugin(uninstallId),
        () => "已卸载"
      );
    }
  };
  document.getElementById("plugin-list")?.addEventListener("click", handleWorkshopClick);
  document.getElementById("workshop-catalog")?.addEventListener("click", handleWorkshopClick);
  document.getElementById("workshop-preview")?.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    const button = target?.closest("button[data-workshop-install-url]") as HTMLButtonElement | null;
    if (button) {
      void installWorkshopUrl(button.dataset.workshopInstallUrl || lastPreviewUrl);
    }
  });

  const loadMemories = async (): Promise<void> => {
    const listFn = hoshi.listMemories;
    if (!listFn) {
      return;
    }
    if (hoshi.listCharacters) {
      try {
        const list = await hoshi.listCharacters();
        const active = list.find((item) => item.active);
        if (active) {
          const detail = await hoshi.getCharacter?.(active.id);
          if (detail?.ok) {
            currentUserTitle = detail.character.userTitle || "老师";
          }
        }
      } catch {
        // 取不到就按默认称呼显示
      }
    }
    const active = await listFn.call(hoshi);
    renderMemories(active.memories, currentUserTitle);
  };

  document.querySelectorAll('input[name="ttsBackend"], input[name="asrBackend"]').forEach((input) => {
    input.addEventListener("change", () => {
      syncVoicePanels();
    });
  });

  const downloadWhisperBtn = document.getElementById("download-whisper") as HTMLButtonElement | null;
  const stopWhisperBtn = document.getElementById("stop-whisper") as HTMLButtonElement | null;
  const deleteWhisperBtn = document.getElementById("delete-whisper") as HTMLButtonElement | null;
  const whisperProgress = document.getElementById("whisper-progress") as HTMLProgressElement | null;
  const paintWhisperBar = (loaded: number, total: number): void => {
    if (!whisperProgress || total <= 0) {
      whisperProgress?.classList.add("hidden");
      return;
    }
    whisperProgress.classList.remove("hidden");
    whisperProgress.max = total;
    whisperProgress.value = Math.min(loaded, total);
  };
  const applyWhisperControls = async (): Promise<void> => {
    const cache = await hoshi.whisperModelStatus();
    const hasFile = cache.ready || cache.partialBytes > 0 || cache.residualBytes > 0;
    if (downloadWhisperBtn) {
      downloadWhisperBtn.disabled = cache.downloading || cache.ready;
      downloadWhisperBtn.textContent =
        !cache.ready && cache.partialBytes > 0 ? "继续下载" : "下载 Whisper 模型";
    }
    if (stopWhisperBtn) {
      stopWhisperBtn.disabled = !cache.downloading;
    }
    if (deleteWhisperBtn) {
      deleteWhisperBtn.disabled = cache.downloading || !hasFile;
    }
    if (cache.downloading) {
      paintWhisperBar(cache.loaded || cache.partialBytes, cache.total);
      return;
    }
    if (!cache.ready && cache.partialBytes > 0) {
      paintWhisperBar(cache.partialBytes, cache.total);
      return;
    }
    whisperProgress?.classList.add("hidden");
  };
  hoshi.onWhisperDownloadProgress(({ loaded, total }) => {
    paintWhisperBar(loaded, total);
    if (total > 0) {
      const pct = Math.min(100, Math.floor((loaded / total) * 100));
      status.textContent = `下载 Whisper 模型中 ${pct}%`;
    }
  });
  downloadWhisperBtn?.addEventListener("click", async () => {
    status.textContent = "检查本地模型";
    downloadWhisperBtn.disabled = true;
    if (stopWhisperBtn) {
      stopWhisperBtn.disabled = false;
    }
    if (deleteWhisperBtn) {
      deleteWhisperBtn.disabled = true;
    }
    try {
      const result = await hoshi.downloadWhisperModel();
      if (result.busy) {
        status.textContent = "正在下载";
      } else if (result.stopped) {
        status.textContent = "已停止";
      } else if (result.skipped) {
        status.textContent = "本地已有模型，未下载";
      } else {
        status.textContent = `已保存 ${result.path}`;
      }
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "下载失败";
    } finally {
      await applyWhisperControls();
    }
  });
  stopWhisperBtn?.addEventListener("click", async () => {
    status.textContent = "正在停止";
    try {
      await hoshi.stopWhisperDownload();
      status.textContent = "已停止";
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "停止失败";
    } finally {
      await applyWhisperControls();
    }
  });
  deleteWhisperBtn?.addEventListener("click", async () => {
    deleteWhisperBtn.disabled = true;
    status.textContent = "正在删除";
    try {
      const result = await hoshi.deleteWhisperModel();
      status.textContent = result.ok
        ? result.removed > 0
          ? "已删除模型"
          : "没有可删除的文件"
        : "正在下载，无法删除";
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "删除失败";
    } finally {
      await applyWhisperControls();
    }
  });
  const downloadWakeBtn = document.getElementById("download-wake") as HTMLButtonElement | null;
  const stopWakeBtn = document.getElementById("stop-wake") as HTMLButtonElement | null;
  const deleteWakeBtn = document.getElementById("delete-wake") as HTMLButtonElement | null;
  const wakeProgress = document.getElementById("wake-progress") as HTMLProgressElement | null;
  const paintWakeBar = (loaded: number, total: number): void => {
    if (!wakeProgress || total <= 0) {
      wakeProgress?.classList.add("hidden");
      return;
    }
    wakeProgress.classList.remove("hidden");
    wakeProgress.max = total;
    wakeProgress.value = Math.min(loaded, total);
  };
  const applyWakeControls = async (): Promise<void> => {
    const cache = await hoshi.wakeModelStatus();
    const hasFile = cache.ready || cache.partialBytes > 0;
    if (downloadWakeBtn) {
      downloadWakeBtn.disabled = cache.downloading || cache.ready;
      downloadWakeBtn.textContent =
        !cache.ready && cache.partialBytes > 0 ? "继续下载" : "下载唤醒模型";
    }
    if (stopWakeBtn) {
      stopWakeBtn.disabled = !cache.downloading;
    }
    if (deleteWakeBtn) {
      deleteWakeBtn.disabled = cache.downloading || !hasFile;
    }
    if (cache.downloading) {
      paintWakeBar(cache.loaded || cache.partialBytes, cache.total);
      return;
    }
    if (!cache.ready && cache.partialBytes > 0) {
      paintWakeBar(cache.partialBytes, cache.total);
      return;
    }
    wakeProgress?.classList.add("hidden");
  };
  hoshi.onWakeDownloadProgress(({ loaded, total }) => {
    paintWakeBar(loaded, total);
    if (total > 0) {
      const pct = Math.min(100, Math.floor((loaded / total) * 100));
      status.textContent = `下载唤醒模型中 ${pct}%`;
    }
  });
  downloadWakeBtn?.addEventListener("click", async () => {
    status.textContent = "检查唤醒模型";
    downloadWakeBtn.disabled = true;
    if (stopWakeBtn) {
      stopWakeBtn.disabled = false;
    }
    if (deleteWakeBtn) {
      deleteWakeBtn.disabled = true;
    }
    try {
      const result = await hoshi.downloadWakeModels();
      if (result.busy) {
        status.textContent = "正在下载";
      } else if (result.stopped) {
        status.textContent = "已停止";
      } else if (result.skipped) {
        status.textContent = "本地已有唤醒模型，未下载";
      } else {
        status.textContent = "唤醒模型已就绪";
      }
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "下载失败";
    } finally {
      await applyWakeControls();
    }
  });
  stopWakeBtn?.addEventListener("click", async () => {
    status.textContent = "正在停止";
    try {
      await hoshi.stopWakeDownload();
      status.textContent = "已停止";
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "停止失败";
    } finally {
      await applyWakeControls();
    }
  });
  deleteWakeBtn?.addEventListener("click", async () => {
    deleteWakeBtn.disabled = true;
    status.textContent = "正在删除";
    try {
      const result = await hoshi.deleteWakeModels();
      status.textContent = result.ok
        ? result.removed > 0
          ? "已删除唤醒模型"
          : "没有可删除的文件"
        : "正在下载，无法删除";
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "删除失败";
    } finally {
      await applyWakeControls();
    }
  });
  void applyWakeControls();

  const wechatLog = document.getElementById("wechat-log") as HTMLPreElement | null;
  const logWechat = (text: string): void => {
    if (wechatLog) {
      wechatLog.textContent = text;
      wechatLog.classList.toggle("hidden", !text.trim());
    }
  };
  const wechatChecksList = document.getElementById("wechat-checks") as HTMLUListElement | null;
  const wechatCommandBox = document.getElementById("wechat-command-box") as HTMLDivElement | null;
  const wechatCommandText = document.getElementById("wechat-command") as HTMLPreElement | null;
  const wechatCheckBtn = document.getElementById("wechat-check") as HTMLButtonElement | null;
  let wechatChecking = false;
  let wechatLastCommand = "";

  const WECHAT_ACTION_LABELS: Record<string, string> = {
    install: "下载 CLI",
    detect: "自动探测",
    open: "打开微信",
    sign: "复制签名命令",
    init: "生成密钥",
    terminal: "复制命令",
    chown: "修复权限"
  };

  const paintWechatChecks = (diagnostic: WechatDiagnostic | null, error?: string): void => {
    if (!wechatChecksList) {
      return;
    }
    wechatChecksList.textContent = "";
    if (error) {
      const item = document.createElement("li");
      item.className = "wechat-check";
      item.dataset.status = "fail";
      item.innerHTML = `<span class="wechat-check-dot"></span><div class="wechat-check-body"><strong>检查失败</strong><span></span></div>`;
      const detail = item.querySelector("span:last-child");
      if (detail) {
        detail.textContent = error;
      }
      wechatChecksList.append(item);
      return;
    }
    if (!diagnostic) {
      return;
    }
    for (const check of diagnostic.checks) {
      const item = document.createElement("li");
      item.className = "wechat-check";
      item.dataset.status = check.status;
      const dot = document.createElement("span");
      dot.className = "wechat-check-dot";
      const body = document.createElement("div");
      body.className = "wechat-check-body";
      const name = document.createElement("strong");
      name.textContent = check.label;
      const detail = document.createElement("span");
      detail.textContent = check.detail;
      body.append(name, detail);
      item.append(dot, body);
      if (check.action && WECHAT_ACTION_LABELS[check.action]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "ghost-btn wechat-check-action";
        button.textContent = WECHAT_ACTION_LABELS[check.action];
        button.addEventListener("click", () => void runWechatAction(check.action!, button));
        item.append(button);
      }
      wechatChecksList.append(item);
    }
    const command = diagnostic.terminalCommand ?? "";
    wechatLastCommand = command;
    wechatCommandBox?.classList.toggle("hidden", !command);
    if (wechatCommandText && command) {
      wechatCommandText.textContent = command;
    }
  };

  type ChatOption = { chat: string; username: string; isGroup: boolean; unread: number };
  const WECHAT_CHAT_PAGE = 60;
  let wechatChatOptions: ChatOption[] = [];
  let wechatNotifyChats: string[] = [];
  let wechatChatLimit = WECHAT_CHAT_PAGE;

  const setMoreChatsVisible = (visible: boolean): void => {
    const btn = document.getElementById("wechat-more-chats") as HTMLButtonElement | null;
    if (!btn) {
      return;
    }
    btn.classList.toggle("hidden", !visible);
    btn.disabled = false;
  };

  const renderChatPicker = (): void => {
    const box = document.getElementById("wechat-chat-picker");
    if (!box) {
      return;
    }
    const seen = new Set<string>();
    const rows: ChatOption[] = [];
    for (const item of wechatChatOptions) {
      const key = item.username || item.chat;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      rows.push(item);
    }
    for (const saved of wechatNotifyChats) {
      if (seen.has(saved)) {
        continue;
      }
      seen.add(saved);
      rows.push({ chat: saved, username: saved, isGroup: false, unread: 0 });
    }
    if (!rows.length) {
      box.innerHTML = `<p class="wechat-chat-empty">点「读取会话」列出最近会话</p>`;
      setMoreChatsVisible(false);
      return;
    }
    box.replaceChildren();
    for (const row of rows) {
      const label = document.createElement("label");
      label.className = "wechat-chat-row";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.dataset.chat = row.chat;
      input.dataset.username = row.username;
      input.checked =
        wechatNotifyChats.includes(row.chat) || wechatNotifyChats.includes(row.username);
      const name = document.createElement("span");
      name.className = "wechat-chat-name";
      name.textContent = (row.isGroup ? "群 · " : "") + row.chat;
      const badge = document.createElement("span");
      badge.className = "wechat-chat-badge";
      badge.textContent = row.unread > 0 ? `未读 ${row.unread}` : "";
      label.append(input, name, badge);
      box.append(label);
    }
  };

  const collectNotifyChats = (): string[] => {
    const box = document.getElementById("wechat-chat-picker");
    if (!box) {
      return wechatNotifyChats;
    }
    const out: string[] = [];
    box.querySelectorAll<HTMLInputElement>("input[data-chat]").forEach((input) => {
      if (!input.checked) {
        return;
      }
      const chat = input.dataset.chat ?? "";
      const username = input.dataset.username ?? "";
      const value = username && username !== chat ? username : chat;
      if (value && !out.includes(value)) {
        out.push(value);
      }
    });
    return out;
  };

  const refreshChatList = async (limit = wechatChatLimit): Promise<void> => {
    const btn = document.getElementById("wechat-refresh-chats") as HTMLButtonElement | null;
    const box = document.getElementById("wechat-chat-picker");
    if (btn) {
      btn.disabled = true;
    }
    if (box && !wechatChatOptions.length) {
      box.innerHTML = `<p class="wechat-chat-empty">正在读取会话…</p>`;
    }
    try {
      wechatNotifyChats = collectNotifyChats();
      const list = (await hoshi.wechatChatList?.(limit)) ?? [];
      wechatChatLimit = limit;
      wechatChatOptions = list;
      renderChatPicker();
      setMoreChatsVisible(list.length >= limit && limit < 500);
      if (!list.length) {
        if (box) {
          box.innerHTML = `<p class="wechat-chat-empty">读不到会话，先确认上面的启用和连接状态</p>`;
        }
      }
    } catch {
      if (box && !wechatChatOptions.length) {
        box.innerHTML = `<p class="wechat-chat-empty">读取失败</p>`;
      }
    } finally {
      if (btn) {
        btn.disabled = false;
      }
    }
  };

  document.getElementById("wechat-refresh-chats")?.addEventListener("click", () => {
    wechatChatOptions = [];
    void refreshChatList(WECHAT_CHAT_PAGE);
  });

  document.getElementById("wechat-more-chats")?.addEventListener("click", () => {
    const btn = document.getElementById("wechat-more-chats") as HTMLButtonElement | null;
    if (btn) {
      btn.disabled = true;
    }
    void refreshChatList(Math.min(wechatChatLimit + WECHAT_CHAT_PAGE, 500));
  });

  const paintWechatSyncStatus = async (): Promise<void> => {
    const el = document.getElementById("wechat-sync-status");
    if (!el) {
      return;
    }
    try {
      const meta = await hoshi.wechatSyncStatus?.();
      if (!meta) {
        return;
      }
      if (meta.lastError) {
        el.textContent = `上次同步失败：${meta.lastError}`;
        el.style.color = "#ff3b30";
        return;
      }
      el.style.color = "";
      if (!meta.lastSyncAt) {
        el.textContent = "上次同步：还没同步过";
        return;
      }
      const stamp = new Date(meta.lastSyncAt);
      const pad = (n: number): string => (n < 10 ? `0${n}` : String(n));
      el.textContent = `上次同步：${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(
        stamp.getDate()
      )} ${pad(stamp.getHours())}:${pad(stamp.getMinutes())}（${meta.count} 条待办）`;
    } catch {
      el.textContent = "上次同步：读取失败";
    }
  };

  const runWechatCheck = async (deep = false): Promise<void> => {
    if (wechatChecking) {
      return;
    }
    wechatChecking = true;
    wechatCheckBtn?.setAttribute("disabled", "true");
    if (wechatChecksList && !wechatChecksList.children.length) {
      wechatChecksList.innerHTML = `<li class="field-hint">正在检查…</li>`;
    }
    try {
      const diagnostic = await hoshi.wechatDiagnose?.({
        cliPath: text("wechatCliPath").trim(),
        dbDir: text("wechatDbDir").trim(),
        deep
      });
      paintWechatChecks(diagnostic ?? null);
    } catch (error) {
      paintWechatChecks(null, error instanceof Error ? error.message : "检查失败");
    } finally {
      wechatChecking = false;
      wechatCheckBtn?.removeAttribute("disabled");
    }
  };

  const setWechatDbDir = async (dir: string): Promise<void> => {
    setText("wechatDbDir", dir);
    await hoshi.saveWechatDbDir?.(dir);
  };

  async function runWechatAction(
    action: string,
    button: HTMLButtonElement
  ): Promise<void> {
    if (!hoshi) {
      return;
    }
    button.disabled = true;
    try {
      if (action === "install") {
        logWechat("正在安装 wechat-cli，可能需要几分钟");
        const result = await hoshi.wechatInstall?.();
        logWechat(result?.log ?? "宿主未提供");
      } else if (action === "detect") {
        const list = (await hoshi.detectWechatDbDirs?.()) ?? [];
        if (!list.length) {
          logWechat("没找到候选目录，请用下面的「选择目录」手动指定");
        } else {
          await setWechatDbDir(list[0]);
          logWechat(`已填入：${list[0]}`);
        }
      } else if (action === "open") {
        await hoshi.openWechatApp?.();
      } else if (action === "chown") {
        const result = await hoshi.wechatFixOwner?.();
        logWechat(result?.log ?? "宿主未提供");
      } else if (action === "init") {
        logWechat("正在生成密钥，请保持微信运行");
        const result = await hoshi.wechatInit?.({
          cliPath: text("wechatCliPath").trim(),
          dbDir: text("wechatDbDir").trim()
        });
        logWechat(result?.log ?? "宿主未提供");
      } else if (action === "sign" || action === "terminal") {
        await hoshi.copyText?.(wechatLastCommand);
        logWechat("命令已复制，去「终端」粘贴执行");
      }
    } catch (error) {
      logWechat(error instanceof Error ? error.message : "操作失败");
    } finally {
      button.disabled = false;
      await runWechatCheck(true);
    }
  }

  wechatCheckBtn?.addEventListener("click", () => void runWechatCheck(true));
  document.getElementById("wechat-copy-command")?.addEventListener("click", () => {
    if (wechatLastCommand) {
      void hoshi.copyText?.(wechatLastCommand);
      logWechat("命令已复制，去「终端」粘贴执行");
    }
  });
  const wechatProbeBtn = document.getElementById("wechat-probe") as HTMLButtonElement | null;
  if (wechatProbeBtn) {
    wechatProbeBtn.addEventListener("click", async () => {
      logWechat("检测中");
      try {
        const result = await hoshi.wechatProbe?.(text("wechatCliPath").trim());
        logWechat(result?.log ?? "宿主未提供");
      } catch (error) {
        logWechat(error instanceof Error ? error.message : "检测失败");
      }
    });
  }
  const wechatInstallBtn = document.getElementById("wechat-install") as HTMLButtonElement | null;
  if (wechatInstallBtn) {
    wechatInstallBtn.addEventListener("click", () => void runWechatAction("install", wechatInstallBtn));
  }
  const wechatPickBtn = document.getElementById("wechat-pick-dbdir") as HTMLButtonElement | null;
  if (wechatPickBtn) {
    wechatPickBtn.addEventListener("click", async () => {
      try {
        const picked = await hoshi.pickWechatDbDir?.();
        if (picked) {
          await setWechatDbDir(picked);
          logWechat(`已选中：${picked}`);
          await runWechatCheck(true);
        }
      } catch (error) {
        logWechat(error instanceof Error ? error.message : "选择失败");
      }
    });
  }
  const wechatDetectBtn = document.getElementById("wechat-detect-dbdir") as HTMLButtonElement | null;
  if (wechatDetectBtn) {
    wechatDetectBtn.addEventListener("click", () => void runWechatAction("detect", wechatDetectBtn));
  }
  const wechatInitBtn = document.getElementById("wechat-init") as HTMLButtonElement | null;
  if (wechatInitBtn) {
    wechatInitBtn.addEventListener("click", () => void runWechatAction("init", wechatInitBtn));
  }
  const wechatWorkdirBtn = document.getElementById("wechat-open-workdir") as HTMLButtonElement | null;
  if (wechatWorkdirBtn) {
    wechatWorkdirBtn.addEventListener("click", async () => {
      try {
        await hoshi.openWechatWorkdir?.(text("wechatWorkdir").trim());
      } catch (error) {
        logWechat(error instanceof Error ? error.message : "打开失败");
      }
    });
  }

  const testGsvBtn = document.getElementById("test-gsv") as HTMLButtonElement | null;
  if (testGsvBtn) {
    testGsvBtn.addEventListener("click", async () => {
      status.textContent = "测通中";
      try {
        await hoshi.testGsv(text("gsvBaseUrl").trim());
        status.textContent = "GPT-SoVITS 可用";
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : "测通失败";
      }
    });
  }

  const loadUsage = async (): Promise<void> => {
    if (!hoshi.getUsage) {
      return;
    }
    const data = await hoshi.getUsage();
    renderUsageTotals(document.getElementById("usage-all") as HTMLElement, data.all);
    renderUsageTotals(document.getElementById("usage-today") as HTMLElement, data.today);
    renderUsagePurpose(document.getElementById("usage-purpose") as HTMLElement, data.byPurpose);
    renderUsageSessions(document.getElementById("usage-sessions") as HTMLElement, data.sessions);
  };

  document.querySelectorAll(".nav-btn").forEach((button) => {
    button.addEventListener("click", () => {
      const section = (button as HTMLButtonElement).dataset.section;
      document.querySelectorAll(".nav-btn").forEach((item) => item.classList.remove("active"));
      button.classList.add("active");
      document.querySelectorAll(".section").forEach((item) => {
        item.classList.toggle("hidden", (item as HTMLElement).dataset.section !== section);
      });
      if (section === "usage") {
        void loadUsage().catch((error) => {
          status.textContent = error instanceof Error ? error.message : "用量读取失败";
        });
      }
      if (section === "memory") {
        void loadMemories().catch((error) => {
          status.textContent = error instanceof Error ? error.message : "记忆列表读取失败";
        });
      }
      if (section === "character") {
        void refreshCharacterPanel?.();
      }
      if (section === "wechat") {
        void runWechatCheck(false);
        void paintWechatSyncStatus();
      }
    });
  });

  (document.getElementById("open-plugins-dir") as HTMLButtonElement).addEventListener("click", async () => {
    status.textContent = "";
    try {
      await hoshi.openPluginsDir();
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "打开失败";
    }
  });

  (document.getElementById("refresh-plugins") as HTMLButtonElement).addEventListener("click", async () => {
    status.textContent = "刷新中";
    try {
      await loadPlugins();
      status.textContent = "已刷新";
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "刷新失败";
    }
  });

  (document.getElementById("refresh-usage") as HTMLButtonElement).addEventListener("click", async () => {
    status.textContent = "刷新中";
    try {
      await loadUsage();
      status.textContent = "已刷新";
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "用量读取失败";
    }
  });

  const memoryList = document.getElementById("memory-list") as HTMLDivElement | null;
  if (memoryList) {
    memoryList.addEventListener("click", async (event) => {
      const target = event.target as HTMLElement;
      const deleteId = target.dataset.memoryDelete;
      const saveId = target.dataset.memorySave;
      if (!deleteId && !saveId) {
        return;
      }
      status.textContent = "";
      try {
        if (deleteId) {
          if (!window.confirm("确定删除这条记忆？删除后无法恢复。")) {
            return;
          }
          await hoshi.deleteMemory(deleteId);
        } else if (saveId) {
          const input = document.querySelector(
            `[data-memory-text="${saveId}"]`
          ) as HTMLInputElement | null;
          if (!input) {
            return;
          }
          await hoshi.updateMemory(saveId, input.value);
        }
        await loadMemories();
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : "操作失败";
      }
    });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.textContent = "保存中";
    try {
      // 角色页也在同一个 form 里，点底部「保存」时一并落盘，否则称呼等改动会丢。
      const characterSection = document.querySelector('[data-section="character"]');
      if (characterSection && !characterSection.classList.contains("hidden")) {
        await saveCharacterDraft?.();
      }
      const ttsPair = fixTtsPair(text("ttsModel"), text("ttsVoice"));
      const wakeKeyword = text("wakeKeyword").trim();
      if (!/^[\u4e00-\u9fa5]{2,12}$/.test(wakeKeyword)) {
        status.textContent = "唤醒词需为 2–12 个汉字";
        return;
      }
      const wakeSensitivityRaw = (document.getElementById("wakeSensitivity") as HTMLSelectElement | null)?.value;
      const wakeSensitivity: FormSettings["wake"]["sensitivity"] =
        wakeSensitivityRaw === "sensitive" || wakeSensitivityRaw === "strict" ? wakeSensitivityRaw : "standard";
      const wakeSilenceRaw = Number((document.getElementById("wakeSilence") as HTMLSelectElement | null)?.value);
      const wakeSilenceMs = [1000, 1200, 1500, 2000, 2500, 3000].includes(wakeSilenceRaw) ? wakeSilenceRaw : 1200;
      const modelSlots = readModelSlots();
      const activeProfile =
        modelSlots.profiles.find((profile) => profile.id === modelSlots.active) ?? modelSlots.profiles[0];
      const payload: FormSettings = {
        model: {
          apiKey: activeProfile.apiKey,
          baseUrl: activeProfile.baseUrl,
          model: activeProfile.model,
          temperature: activeProfile.temperature
        },
        modelProfiles: modelSlots.profiles,
        activeModelProfile: modelSlots.active,
        vision: {
          enabled: checkbox("visionEnabled", lastSettings?.vision.enabled ?? true),
          baseUrl: text("visionBaseUrl").trim(),
          apiKey: text("visionApiKey").trim(),
          model: text("visionModel").trim()
        },
        chat: {
          contextBudget: num("contextBudget"),
          compactTriggerToken: num("compactTriggerToken"),
          compactTriggerMsgCount: num("compactTriggerMsgCount"),
          compactKeepRecent: num("compactKeepRecent"),
          referenceSites: text("referenceSites"),
          memoryAutoWrite: checkbox("memoryAutoWrite", lastSettings?.chat.memoryAutoWrite ?? true),
          deepseekApiKey: text("deepseekApiKey").trim(),
          searchBaseUrl: text("searchBaseUrl").trim(),
          searchModel: text("searchModel").trim()
        },
        presentation: {
          typeCharMs: num("typeCharMs"),
          sentenceGapMs: num("sentenceGapMs"),
          maxAssistantBubbles: num("maxAssistantBubbles"),
          fadeDelayMs: num("fadeDelayMs"),
          panelIdleCloseMs: num("panelIdleCloseMs"),
          soundVolume: lastSettings?.presentation.soundVolume ?? 0.8,
          showParenText: checkbox("showParenText", lastSettings?.presentation.showParenText ?? true)
        },
        plugins: readPluginSettings(lastSettings?.plugins ?? { enabled: [], configs: {} }),
        voice: {
          ttsBackend: readTtsBackend(),
          asrBackend: readAsrBackend(),
          dashscopeApiKey: text("dashscopeApiKey").trim(),
          dashscopeBaseUrl: text("dashscopeBaseUrl").trim(),
          hotwords: text("hotwords"),
          hotwordVocabularyId: text("hotwordVocabularyId").trim(),
          ttsModel: ttsPair.model,
          ttsVoice: ttsPair.voice,
          ttsEnabled: checkbox("ttsEnabled", lastSettings?.voice.ttsEnabled ?? true),
          gsvBaseUrl: text("gsvBaseUrl").trim(),
          gsvRefAudioPath: text("gsvRefAudioPath").trim(),
          gsvEmotionRefAudio: text("gsvEmotionRefAudio"),
          gsvEmotionRefEnabled: checkbox("gsvEmotionRefEnabled", lastSettings?.voice.gsvEmotionRefEnabled ?? false),
          gsvPromptText: text("gsvPromptText"),
          gsvPromptLang: text("gsvPromptLang").trim(),
          gsvGptWeights: text("gsvGptWeights").trim(),
          gsvSovitsWeights: text("gsvSovitsWeights").trim(),
          whisperBin: text("whisperBin").trim(),
          whisperModelPath: text("whisperModelPath").trim(),
          parenSpeech: (() => {
            const raw = (document.getElementById("parenSpeech") as HTMLSelectElement | null)?.value;
            return raw === "always" || raw === "never" ? raw : "auto";
          })()
        },
        wake: {
          enabled: checkbox("wakeEnabled", lastSettings?.wake.enabled ?? false),
          defaultKeyword: wakeKeyword,
          sensitivity: wakeSensitivity,
          silenceMs: wakeSilenceMs
        },
        knowledge: {
          enabled: checkbox("kbEnabled", lastSettings?.knowledge.enabled ?? true),
          embedding: {
            provider: lastSettings?.knowledge.embedding.provider ?? "dashscope",
            baseUrl: text("kbEmbeddingBaseUrl").trim(),
            apiKey: text("kbEmbeddingApiKey").trim(),
            model: text("kbEmbeddingModel").trim()
          },
          search: {
            topK: num("kbTopK"),
            minScore: num("kbMinScore"),
            contextBudgetChars: lastSettings?.knowledge.search.contextBudgetChars ?? 2400,
            queryRewrite: kbQueryRewriteValue()
          },
          rerank: {
            enabled: checkbox("kbRerankEnabled", lastSettings?.knowledge.rerank.enabled ?? false),
            baseUrl: lastSettings?.knowledge.rerank.baseUrl ?? "",
            apiKey: lastSettings?.knowledge.rerank.apiKey ?? "",
            model: text("kbRerankModel").trim() || "gte-rerank-v2"
          }
        },
        screen: {
          enabled: checkbox("screenEnabled", lastSettings?.screen.enabled ?? false)
        },
        wechat: {
          enabled: checkbox("wechatEnabled", lastSettings?.wechat.enabled ?? true),
          cliPath: text("wechatCliPath").trim(),
          dbDir: text("wechatDbDir").trim(),
          workdir: text("wechatWorkdir").trim(),
          autoSync: checkbox("wechatAutoSync", lastSettings?.wechat.autoSync ?? false),
          notifyNewMessages: checkbox("wechatNotifyNew", lastSettings?.wechat.notifyNewMessages ?? true),
          notifyChats: collectNotifyChats(),
          syncIntervalMinutes: Number.parseInt(text("wechatSyncInterval").trim() || "", 10) || 60
        },
        telemetry: {
          enabled: checkbox("telemetryEnabled", lastSettings?.telemetry.enabled ?? true),
          shareScenes: checkbox("telemetryShareScenes", lastSettings?.telemetry.shareScenes ?? false)
        },
        appearance: (await hoshi.getSettings()).appearance
      };
      const saved = await hoshi.saveSettings(payload);
      fill({
        ...saved,
        chat: { ...saved.chat, memoryAutoWrite: payload.chat.memoryAutoWrite },
        plugins: payload.plugins,
        voice: { ...saved.voice, ...payload.voice },
        wake: { ...saved.wake, ...payload.wake }
      });
      await loadPlugins();
      status.textContent = "已保存";
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "保存失败";
    }
  });

  const paintTheme = async (): Promise<void> => {
    const root = document.documentElement;
    let wallpaper = "";
    if (lastSettings?.appearance.wallpaper && hoshi.getWallpaper) {
      wallpaper = await hoshi.getWallpaper();
    }
    root.style.setProperty("--hoshi-wallpaper", wallpaper ? `url("${wallpaper}")` : "none");
  };
  hoshi.onSettingsUpdated((settings) => {
    lastSettings = settings;
    paintAvatar(settings.appearance);
    void loadPlugins().catch(() => undefined);
    void paintTheme();
    void refreshWallpaperPreview();
    void refreshWallpaperHistory();
  });
  bindWallpaper(hoshi, status, () => lastSettings);
  bindModelSlots();
  bindAvatar(hoshi, status);
  bindCharacters(hoshi, status);
  document.getElementById("wallpaper-history")?.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const id = target.dataset.wallpaperHistory;
    if (!id || !hoshi.useWallpaperHistory) {
      return;
    }
    void hoshi.useWallpaperHistory(id).then(
      () => {
        status.textContent = "已换成这张背景";
      },
      (error: unknown) => {
        status.textContent = error instanceof Error ? error.message : "换背景失败";
      }
    );
  });
  void paintTheme();

  try {
    fill(await hoshi.getSettings());
    void paintTheme();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "读取设置失败";
  }
  try {
    await applyWhisperControls();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "模型状态读取失败";
  }
  try {
    await loadPlugins();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "插件列表读取失败";
  }
  try {
    await loadMemories();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "记忆列表读取失败";
  }
}

type CropRect = { x: number; y: number; w: number; h: number };
type CropHandle = "new" | "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

function bindWallpaper(
  hoshi: SettingsApi,
  status: HTMLSpanElement,
  current: () => FormSettings | null
): void {
  const pick = document.getElementById("wallpaper-pick") as HTMLButtonElement | null;
  const clear = document.getElementById("wallpaper-clear") as HTMLButtonElement | null;
  const file = document.getElementById("wallpaper-file") as HTMLInputElement | null;
  const mask = document.getElementById("crop-mask");
  const image = document.getElementById("crop-image") as HTMLImageElement | null;
  const box = document.getElementById("crop-box") as HTMLDivElement | null;
  const ok = document.getElementById("crop-ok") as HTMLButtonElement | null;
  const cancel = document.getElementById("crop-cancel") as HTMLButtonElement | null;
  if (!pick || !clear || !file || !mask || !image || !box || !ok || !cancel) {
    return;
  }
  let rect: CropRect | null = null;
  let drag: { mode: CropHandle; x: number; y: number; origin: CropRect } | null = null;
  let objectUrl = "";

  const paint = (): void => {
    if (!rect || rect.w < 2 || rect.h < 2) {
      box.hidden = true;
      ok.disabled = true;
      return;
    }
    box.hidden = false;
    ok.disabled = false;
    box.style.left = `${rect.x}px`;
    box.style.top = `${rect.y}px`;
    box.style.width = `${rect.w}px`;
    box.style.height = `${rect.h}px`;
  };

  const closeCrop = (): void => {
    mask.classList.add("hidden");
    drag = null;
    rect = null;
    paint();
    image.removeAttribute("src");
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = "";
    }
    file.value = "";
  };

  const point = (event: PointerEvent): { x: number; y: number } => {
    const bounds = image.getBoundingClientRect();
    return {
      x: Math.min(bounds.width, Math.max(0, event.clientX - bounds.left)),
      y: Math.min(bounds.height, Math.max(0, event.clientY - bounds.top))
    };
  };

  const clamp = (next: CropRect): CropRect => {
    const width = image.clientWidth;
    const height = image.clientHeight;
    let x = next.x;
    let y = next.y;
    let w = next.w;
    let h = next.h;
    if (w < 0) {
      x += w;
      w = -w;
    }
    if (h < 0) {
      y += h;
      h = -h;
    }
    x = Math.max(0, Math.min(x, width - 1));
    y = Math.max(0, Math.min(y, height - 1));
    w = Math.max(24, Math.min(w, width - x));
    h = Math.max(24, Math.min(h, height - y));
    return { x, y, w, h };
  };

  const handleAt = (x: number, y: number): CropHandle => {
    if (!rect) {
      return "new";
    }
    const margin = 10;
    const right = rect.x + rect.w;
    const bottom = rect.y + rect.h;
    const nearL = Math.abs(x - rect.x) <= margin;
    const nearR = Math.abs(x - right) <= margin;
    const nearT = Math.abs(y - rect.y) <= margin;
    const nearB = Math.abs(y - bottom) <= margin;
    const inside = x >= rect.x && x <= right && y >= rect.y && y <= bottom;
    if (nearT && nearL) return "nw";
    if (nearT && nearR) return "ne";
    if (nearB && nearL) return "sw";
    if (nearB && nearR) return "se";
    if (nearT && x >= rect.x && x <= right) return "n";
    if (nearB && x >= rect.x && x <= right) return "s";
    if (nearL && y >= rect.y && y <= bottom) return "w";
    if (nearR && y >= rect.y && y <= bottom) return "e";
    return inside ? "move" : "new";
  };

  pick.addEventListener("click", () => {
    file.click();
  });
  file.addEventListener("change", () => {
    const chosen = file.files?.[0];
    if (!chosen) {
      return;
    }
    if (chosen.size > 12_000_000) {
      status.textContent = "图片太大";
      file.value = "";
      return;
    }
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
    objectUrl = URL.createObjectURL(chosen);
    rect = null;
    paint();
    image.onload = () => {
      mask.classList.remove("hidden");
    };
    image.src = objectUrl;
  });
  cancel.addEventListener("click", () => {
    closeCrop();
  });
  image.addEventListener("pointerdown", (event) => {
    const at = point(event);
    const mode = handleAt(at.x, at.y);
    const origin = rect ?? { x: at.x, y: at.y, w: 0, h: 0 };
    drag = { mode, x: at.x, y: at.y, origin };
    if (mode === "new") {
      rect = { x: at.x, y: at.y, w: 0, h: 0 };
    }
    image.setPointerCapture(event.pointerId);
  });
  image.addEventListener("pointermove", (event) => {
    if (!drag) {
      return;
    }
    const at = point(event);
    const dx = at.x - drag.x;
    const dy = at.y - drag.y;
    const origin = drag.origin;
    if (drag.mode === "new") {
      rect = clamp({ x: origin.x, y: origin.y, w: at.x - origin.x, h: at.y - origin.y });
    } else if (drag.mode === "move") {
      rect = clamp({ ...origin, x: origin.x + dx, y: origin.y + dy });
    } else {
      let next = { ...origin };
      if (drag.mode.includes("n")) {
        next.y = origin.y + dy;
        next.h = origin.h - dy;
      }
      if (drag.mode.includes("s")) {
        next.h = origin.h + dy;
      }
      if (drag.mode.includes("w")) {
        next.x = origin.x + dx;
        next.w = origin.w - dx;
      }
      if (drag.mode.includes("e")) {
        next.w = origin.w + dx;
      }
      rect = clamp(next);
    }
    paint();
  });
  const endDrag = (): void => {
    drag = null;
    if (rect) {
      rect = clamp(rect);
      paint();
    }
  };
  image.addEventListener("pointerup", endDrag);
  image.addEventListener("pointercancel", endDrag);
  ok.addEventListener("click", () => {
    if (!rect || !hoshi.setWallpaper) {
      status.textContent = "壁纸保存不可用";
      return;
    }
    const scaleX = image.naturalWidth / image.clientWidth;
    const scaleY = image.naturalHeight / image.clientHeight;
    const sx = rect.x * scaleX;
    const sy = rect.y * scaleY;
    const sw = rect.w * scaleX;
    const sh = rect.h * scaleY;
    const maxEdge = 1920;
    const scale = Math.min(1, maxEdge / Math.max(sw, sh));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(sw * scale));
    canvas.height = Math.max(1, Math.round(sh * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      status.textContent = "无法裁剪";
      return;
    }
    ctx.drawImage(image, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    void hoshi.setWallpaper(dataUrl).then(
      () => {
        status.textContent = "背景已更新";
        closeCrop();
      },
      (error: unknown) => {
        status.textContent = error instanceof Error ? error.message : "背景保存失败";
      }
    );
  });
  clear.addEventListener("click", () => {
    if (!current()?.appearance.wallpaper) {
      return;
    }
    if (!hoshi.clearWallpaper) {
      status.textContent = "壁纸保存不可用";
      return;
    }
    void hoshi.clearWallpaper().then(
      () => {
        status.textContent = "已清除背景";
      },
      (error: unknown) => {
        status.textContent = error instanceof Error ? error.message : "清除失败";
      }
    );
  });
}

function sourceName(path: string): string {
  return path.split("/").filter((part) => part.length > 0).pop() ?? path;
}

function paintAvatar(appearance: FormSettings["appearance"] | undefined): void {
  const avatar = appearance?.avatar === "live2d" ? "live2d" : "sprite";
  const sprite = document.getElementById("avatar-sprite");
  const live = document.getElementById("avatar-live2d");
  if (sprite instanceof HTMLInputElement) {
    sprite.checked = avatar === "sprite";
  }
  if (live instanceof HTMLInputElement) {
    live.checked = avatar === "live2d";
  }
  document.getElementById("sprite-row")?.classList.toggle("hidden", avatar !== "sprite");
  document.getElementById("live2d-row")?.classList.toggle("hidden", avatar !== "live2d");
  const mode = document.getElementById("live2d-mode");
  if (mode instanceof HTMLSelectElement) {
    mode.value = appearance?.live2dMode ?? "auto";
  }
  const scale = document.getElementById("avatar-scale");
  const scaleValue = document.getElementById("avatar-scale-value");
  if (scale instanceof HTMLInputElement) {
    const percent = Math.round((appearance?.avatarScale ?? 1) * 100);
    scale.value = String(percent);
    if (scaleValue instanceof HTMLElement) {
      scaleValue.textContent = `${percent}%`;
    }
  }
  const select = document.getElementById("avatar-model");
  const remove = document.getElementById("live2d-remove");
  if (!(select instanceof HTMLSelectElement)) {
    return;
  }
  const current = appearance?.live2dDir ?? "";
  select.replaceChildren();
  if (!current) {
    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = "还没有模型";
    select.appendChild(empty);
    select.disabled = true;
  } else {
    select.disabled = false;
    const option = document.createElement("option");
    option.value = current;
    option.title = current;
    option.textContent = sourceName(current);
    select.appendChild(option);
    select.value = current;
  }
  if (remove instanceof HTMLButtonElement) {
    remove.disabled = select.disabled || select.value.length === 0;
  }
  void refreshLive2dModeHint(select.value, avatar === "live2d");
}

function refreshLive2dModeHint(dir: string, visible: boolean): void {
  const hint = document.getElementById("live2d-mode-hint");
  if (!(hint instanceof HTMLElement)) {
    return;
  }
  hint.textContent = "";
  hint.classList.toggle("hidden", !visible);
  if (!visible || !dir) {
    return;
  }
  const hoshi = (globalThis as unknown as { hoshi?: SettingsApi }).hoshi;
  if (!hoshi?.live2dManifest) {
    return;
  }
  void hoshi
    .live2dManifest(dir)
    .then((result) => {
      if (hint.dataset.dir !== dir) {
        return;
      }
      hint.textContent = result.ok
        ? result.manifest.mode === "vts"
          ? "实际：VTS 参数模式（idle 轮播 + 状态姿态 + 半身构图）"
          : "实际：表情模式（按情感切表情与动作）"
        : (result.error ?? "");
    })
    .catch(() => {
      hint.textContent = "";
    });
  hint.dataset.dir = dir;
}

function bindAvatar(hoshi: SettingsApi, status: HTMLSpanElement): void {
  const fail = (error: unknown, fallback: string): void => {
    status.textContent = error instanceof Error ? error.message : fallback;
  };
  document.getElementById("avatar-sprite")?.addEventListener("change", () => {
    void hoshi.setAvatar?.("sprite").catch((error: unknown) => fail(error, "切换失败"));
  });
  document.getElementById("avatar-live2d")?.addEventListener("change", () => {
    void hoshi.setAvatar?.("live2d").catch((error: unknown) => fail(error, "切换失败"));
  });
  document.getElementById("live2d-pick")?.addEventListener("click", () => {
    void hoshi.pickLive2dDir?.().catch((error: unknown) => fail(error, "选择失败"));
  });
  document.getElementById("avatar-model")?.addEventListener("change", (event) => {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement) || select.value.length === 0) {
      return;
    }
    void hoshi.useLive2dDir?.(select.value).catch((error: unknown) => fail(error, "切换失败"));
  });
  document.getElementById("live2d-remove")?.addEventListener("click", () => {
    const select = document.getElementById("avatar-model");
    if (!(select instanceof HTMLSelectElement) || select.value.length === 0) {
      return;
    }
    void hoshi.removeLive2dDir?.(select.value).catch((error: unknown) => fail(error, "移除失败"));
  });
  const scaleInput = document.getElementById("avatar-scale");
  if (scaleInput instanceof HTMLInputElement) {
    scaleInput.addEventListener("input", () => {
      const output = document.getElementById("avatar-scale-value");
      if (output instanceof HTMLElement) {
        output.textContent = `${scaleInput.value}%`;
      }
    });
    scaleInput.addEventListener("change", () => {
      void hoshi
        .setAvatarScale?.(Number(scaleInput.value) / 100)
        .catch((error: unknown) => fail(error, "调整大小失败"));
    });
  }
  document.getElementById("live2d-mode")?.addEventListener("change", (event) => {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement)) {
      return;
    }
    const mode = select.value === "emotion" || select.value === "vts" ? select.value : "auto";
    void hoshi.setLive2dMode?.(mode).catch((error: unknown) => fail(error, "切换模式失败"));
  });
  const capability = (
    globalThis as unknown as {
      hoshiLive2dCapability?: {
        syncLive2dCapability(active: boolean): Promise<void>;
        reloadLive2dCapability(): Promise<void>;
      };
    }
  ).hoshiLive2dCapability;
  document.getElementById("live2d-cap-open")?.addEventListener("click", () => {
    void capability?.syncLive2dCapability(true);
  });
  document.getElementById("live2d-cap-close")?.addEventListener("click", () => {
    void capability?.syncLive2dCapability(false);
  });
  document.getElementById("live2d-cap-model")?.addEventListener("change", () => {
    void capability?.reloadLive2dCapability();
  });
}

const EMOTION_OPTIONS = [
  "normal",
  "happy",
  "very-happy",
  "like",
  "very-like",
  "sad",
  "angry",
  "shy",
  "shy-and-indignation",
  "shock",
  "doubt",
  "confused",
  "expect",
  "wry",
  "disdain",
  "resist",
  "resentment",
  "yandere"
];

const EMOTION_TEXT: Record<string, string> = {
  normal: "平静",
  happy: "开心",
  "very-happy": "超开心",
  like: "亲近",
  "very-like": "很喜欢",
  sad: "难过",
  angry: "生气",
  shy: "害羞",
  "shy-and-indignation": "傲娇",
  shock: "惊讶",
  doubt: "质疑",
  confused: "困惑",
  expect: "期待",
  wry: "无奈",
  disdain: "嫌弃",
  resist: "抗拒",
  resentment: "委屈",
  yandere: "吃醋"
};

const EMOTION_NEAREST: Record<string, readonly string[]> = {
  "very-happy": ["happy", "like", "normal"],
  like: ["happy", "normal"],
  "very-like": ["like", "happy", "normal"],
  sad: ["normal"],
  angry: ["disdain", "resist", "normal"],
  shy: ["like", "happy", "normal"],
  "shy-and-indignation": ["angry", "shy", "normal"],
  shock: ["doubt", "confused", "normal"],
  doubt: ["confused", "expect", "normal"],
  confused: ["doubt", "expect", "normal"],
  expect: ["happy", "normal"],
  wry: ["disdain", "normal"],
  disdain: ["angry", "wry", "normal"],
  resist: ["angry", "disdain", "normal"],
  resentment: ["sad", "angry", "normal"],
  yandere: ["like", "angry", "normal"]
};

/** 角色形象没有该表情时选最接近的可选项，避免下拉变成空值后被静默改写。 */
function nearestEmotion(emotion: string, available: readonly string[]): string {
  const set = new Set(available);
  if (set.has(emotion)) {
    return emotion;
  }
  for (const next of EMOTION_NEAREST[emotion] ?? []) {
    if (set.has(next)) {
      return next;
    }
  }
  if (set.has("normal")) {
    return "normal";
  }
  return available[0] ?? "normal";
}

/** 只列该角色形象实际有的表情；没有差分时只剩占位项。 */
function fillEmotionSelect(id: string, available: string[]): void {
  const el = document.getElementById(id) as HTMLSelectElement | null;
  if (!el) {
    return;
  }
  const list = available.length > 0 ? available : ["normal"];
  const previous = el.value;
  el.replaceChildren();
  for (const emotion of list) {
    const option = document.createElement("option");
    option.value = emotion;
    option.textContent = EMOTION_TEXT[emotion] ?? emotion;
    el.appendChild(option);
  }
  if (list.includes(previous)) {
    el.value = previous;
  }
}

function bindCharacters(hoshi: SettingsApi, status: HTMLSpanElement): void {
  const select = document.getElementById("character-select") as HTMLSelectElement | null;
  if (!select || !hoshi.listCharacters) {
    return;
  }
  const panelStatus = document.getElementById("character-status") as HTMLElement | null;
  const note = (message: string): void => {
    if (panelStatus) {
      panelStatus.textContent = message;
    }
  };
  let current: CharacterProfileView | null = null;

  const fail = (error: unknown, fallback: string): void => {
    note(error instanceof Error ? error.message : fallback);
  };

  const preview = document.getElementById("character-polish-preview");
  const previewText = document.getElementById("character-polish-text") as HTMLTextAreaElement | null;
  const hidePolishPreview = (): void => {
    preview?.classList.add("hidden");
    if (previewText) {
      previewText.value = "";
    }
  };

  const refreshList = async (preferId?: string): Promise<void> => {
    const list = await hoshi.listCharacters!();
    select.replaceChildren();
    for (const item of list) {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = `${item.builtin ? "★ " : ""}${item.name}${item.active ? "（当前）" : ""}`;
      select.appendChild(option);
    }
    const target = preferId ?? list.find((item) => item.active)?.id ?? list[0]?.id;
    if (target) {
      select.value = target;
      await load(target);
    }
  };

  const load = async (id: string): Promise<void> => {
    if (!hoshi.getCharacter) {
      return;
    }
    const result = await hoshi.getCharacter(id);
    if (!result.ok) {
      note(result.error);
      return;
    }
    const profile = result.character;
    current = profile;
    if (profile.id === (await activeId())) {
      currentUserTitle = profile.userTitle || "老师";
    }
    setText("character-name", profile.name);
    setText("character-user-title", profile.userTitle);
    setText("character-prompt", profile.prompt);
    const available = hoshi.characterEmotions ? await hoshi.characterEmotions(profile.id) : EMOTION_OPTIONS;
    fillEmotionSelect("character-default-emotion", available);
    fillEmotionSelect("character-thinking-emotion", available);
    (document.getElementById("character-default-emotion") as HTMLSelectElement).value = nearestEmotion(
      profile.defaultEmotion,
      available
    );
    (document.getElementById("character-thinking-emotion") as HTMLSelectElement).value = nearestEmotion(
      profile.thinkingEmotion,
      available
    );
    setText("character-tts-backend", profile.voice.ttsBackend === "gpt-sovits" ? "gpt-sovits" : "");
    setText("character-wake-keyword", profile.wakeKeyword);
    setText("character-gsv-ref", profile.voice.gsvRefAudioPath);
    setText("character-gsv-emotion", profile.voice.gsvEmotionRefAudio);
    setText("character-gsv-prompt", profile.voice.gsvPromptText);
    setText("character-gsv-lang", profile.voice.gsvPromptLang);
    setText("character-gsv-gpt", profile.voice.gsvGptWeights);
    setText("character-gsv-sovits", profile.voice.gsvSovitsWeights);
    const nameInput = document.getElementById("character-name") as HTMLInputElement | null;
    const promptInput = document.getElementById("character-prompt") as HTMLTextAreaElement | null;
    if (nameInput) {
      nameInput.disabled = profile.builtin;
    }
    if (promptInput) {
      promptInput.disabled = profile.builtin;
    }
    hidePolishPreview();
    const polishButton = document.getElementById("character-polish") as HTMLButtonElement | null;
    if (polishButton) {
      polishButton.disabled = profile.builtin;
    }
    const spriteStatus = document.getElementById("character-sprite-status");
    if (spriteStatus) {
      spriteStatus.textContent = profile.assets.sprite
        ? profile.assets.sprite.kind === "builtin"
          ? "立绘：内置"
          : `立绘：${profile.assets.sprite.id}`
        : "立绘：无（用内置立绘兜底）";
    }
    const live2dStatus = document.getElementById("character-live2d-status");
    if (live2dStatus) {
      live2dStatus.textContent = profile.assets.live2d
        ? `Live2D：${sourceName(profile.assets.live2d.dir)}`
        : "Live2D：无";
    }
    note("");
  };

  const activeId = async (): Promise<string> => {
    const list = await hoshi.listCharacters!();
    return list.find((item) => item.active)?.id ?? "";
  };

  const saveCurrent = async (): Promise<void> => {
    if (!current || !hoshi.updateCharacter) {
      return;
    }
    const keyword = text("character-wake-keyword").trim();
    if (keyword && !/^[\u4e00-\u9fa5]{2,12}$/.test(keyword)) {
      note("唤醒词需为 2–12 个汉字，留空可继承默认");
      return;
    }
    const patch: Partial<CharacterProfileView> = {
      userTitle: text("character-user-title").trim(),
      defaultEmotion: (document.getElementById("character-default-emotion") as HTMLSelectElement).value,
      thinkingEmotion: (document.getElementById("character-thinking-emotion") as HTMLSelectElement).value,
      wakeKeyword: keyword,
      voice: {
        ttsBackend: (document.getElementById("character-tts-backend") as HTMLSelectElement).value === "gpt-sovits" ? "gpt-sovits" : "",
        ttsModel: "",
        ttsVoice: "",
        gsvRefAudioPath: text("character-gsv-ref").trim(),
        gsvEmotionRefAudio: text("character-gsv-emotion"),
        gsvPromptText: text("character-gsv-prompt"),
        gsvPromptLang: text("character-gsv-lang").trim(),
        gsvGptWeights: text("character-gsv-gpt").trim(),
        gsvSovitsWeights: text("character-gsv-sovits").trim()
      }
    };
    if (!current.builtin) {
      patch.name = text("character-name").trim();
      patch.prompt = text("character-prompt");
    }
    const result = await hoshi.updateCharacter(current.id, patch);
    if (!result.ok) {
      note(result.error);
      return;
    }
    current = result.character;
    const isActive = result.character.id === (await activeId());
    currentUserTitle = isActive ? result.character.userTitle : currentUserTitle;
    note(isActive ? "已保存角色" : "已保存；点「切换」后才会生效");
  };

  select.addEventListener("change", () => {
    void load(select.value).catch((error: unknown) => fail(error, "读取角色失败"));
  });

  document.getElementById("character-save")?.addEventListener("click", () => {
    void saveCurrent().catch((error: unknown) => fail(error, "保存失败"));
  });

  document.getElementById("character-polish")?.addEventListener("click", () => {
    if (!current || current.builtin || !hoshi.polishCharacterPrompt || !previewText) {
      return;
    }
    const source = text("character-prompt").trim();
    if (!source) {
      note("先写几句人设再润色");
      return;
    }
    const button = document.getElementById("character-polish") as HTMLButtonElement | null;
    if (button) {
      button.disabled = true;
      button.textContent = "润色中…";
    }
    note("正在润色");
    void hoshi
      .polishCharacterPrompt(source)
      .then((polished) => {
        previewText.value = polished;
        preview?.classList.remove("hidden");
        note("润色完成，满意就点「覆盖人设」");
      })
      .catch((error: unknown) => fail(error, "润色失败"))
      .finally(() => {
        if (button) {
          button.disabled = false;
          button.textContent = "润色人设";
        }
      });
  });

  document.getElementById("character-polish-apply")?.addEventListener("click", () => {
    if (!previewText || !previewText.value.trim()) {
      note("没有可覆盖的润色结果");
      return;
    }
    (document.getElementById("character-prompt") as HTMLTextAreaElement).value = previewText.value;
    hidePolishPreview();
    void saveCurrent().catch((error: unknown) => fail(error, "保存失败"));
  });

  document.getElementById("character-polish-cancel")?.addEventListener("click", hidePolishPreview);

  document.getElementById("character-test-voice")?.addEventListener("click", () => {
    if (!current || !hoshi.testCharacterVoice) {
      return;
    }
    note("正在测试本地语音");
    // 先把表单落盘，测试的是用户刚填的参考音频与权重。
    void (async () => {
      await saveCurrent();
      const id = current?.id;
      if (!id) {
        return;
      }
      await hoshi.testCharacterVoice!(id);
      note("本地语音可用");
    })().catch((error: unknown) => fail(error, "测试失败"));
  });

  document.getElementById("character-create")?.addEventListener("click", () => {
    if (!hoshi.createCharacter) {
      return;
    }
    const input = document.getElementById("character-new-name") as HTMLInputElement | null;
    const name = (input?.value ?? "").trim();
    if (!name) {
      note("请先填写新角色名字");
      return;
    }
    void hoshi.createCharacter(name).then(
      async (result) => {
        if (!result.ok) {
          note(result.error);
          return;
        }
        if (input) {
          input.value = "";
        }
        note("已新建角色，填好人设后点「保存角色」，需要生效再点「切换」");
        await refreshList(result.character.id);
      },
      (error: unknown) => fail(error, "新建失败")
    );
  });

  document.getElementById("character-activate")?.addEventListener("click", () => {
    if (!current || !hoshi.activateCharacter) {
      return;
    }
    void hoshi.activateCharacter(current.id).then(
      async (result) => {
        if (!result.ok) {
          note(result.error);
          return;
        }
        note("已切换角色");
        await refreshList(result.character.id);
      },
      (error: unknown) => fail(error, "切换失败")
    );
  });

  document.getElementById("character-duplicate")?.addEventListener("click", () => {
    if (!current || !hoshi.duplicateCharacter) {
      return;
    }
    void hoshi.duplicateCharacter(current.id).then(
      async (result) => {
        if (!result.ok) {
          note(result.error);
          return;
        }
        await refreshList(result.character.id);
        note("已复制为副本");
      },
      (error: unknown) => fail(error, "复制失败")
    );
  });

  document.getElementById("character-export")?.addEventListener("click", () => {
    if (!current || !hoshi.exportCharacterFile) {
      return;
    }
    void hoshi.exportCharacterFile(current.id).catch((error: unknown) => fail(error, "导出失败"));
  });

  document.getElementById("character-import")?.addEventListener("click", () => {
    if (!hoshi.importCharacterFile) {
      return;
    }
    void hoshi.importCharacterFile().then(
      async (result) => {
        if (!result.ok) {
          note(result.error ?? "导入失败");
          return;
        }
        await refreshList(result.character.id);
        note("已导入，音频等本机路径需重新选择");
      },
      (error: unknown) => fail(error, "导入失败")
    );
  });

  document.getElementById("character-remove")?.addEventListener("click", () => {
    if (!current || current.builtin || !hoshi.removeCharacter || !hoshi.characterStats) {
      return;
    }
    const target = current;
    void hoshi.characterStats(target.id).then(async (stats) => {
      const ok = window.confirm(
        `删除角色「${target.name}」会同时删除 ${stats.sessions} 个会话与 ${stats.memories} 条角色记忆，确定吗？`
      );
      if (!ok) {
        return;
      }
      const result = await hoshi.removeCharacter!(target.id);
      if (!result.ok) {
        note(result.error);
        return;
      }
      await refreshList();
      note("已删除角色");
    });
  });

  document.getElementById("character-sprite-import")?.addEventListener("click", () => {
    if (!current || !hoshi.importCharacterSprite || !hoshi.updateCharacter) {
      return;
    }
    const target = current;
    void hoshi.importCharacterSprite().then(
      async (result) => {
        if (!result.ok) {
          note(result.error ?? "导入失败");
          return;
        }
        const updated = await hoshi.updateCharacter!(target.id, {
          assets: { ...target.assets, sprite: { kind: "pack", id: result.packId } },
          avatar: "sprite"
        });
        if (!updated.ok) {
          note(updated.error);
          return;
        }
        await load(target.id);
        const missing = result.missing.length > 0 ? `；缺少 ${result.missing.join("、")}（用内置兜底）` : "";
        note(`立绘已导入${missing}`);
      },
      (error: unknown) => fail(error, "导入失败")
    );
  });

  document.getElementById("character-sprite-clear")?.addEventListener("click", () => {
    if (!current || !hoshi.updateCharacter) {
      return;
    }
    const target = current;
    const sprite = target.builtin ? { kind: "builtin" as const, id: target.id } : null;
    void hoshi
      .updateCharacter(target.id, { assets: { ...target.assets, sprite } })
      .then(async (result) => {
        if (!result.ok) {
          note(result.error);
          return;
        }
        await load(target.id);
        note("已移除立绘");
      }, (error: unknown) => fail(error, "移除失败"));
  });

  document.getElementById("character-live2d-import")?.addEventListener("click", () => {
    if (!current || !hoshi.importCharacterLive2d || !hoshi.updateCharacter) {
      return;
    }
    const target = current;
    void hoshi.importCharacterLive2d().then(
      async (result) => {
        if (!result.ok) {
          note(result.error ?? "导入失败");
          return;
        }
        if (result.pending.ownerId && result.pending.ownerId !== target.id) {
          note("该模型已属于其它角色");
          return;
        }
        const updated = await hoshi.updateCharacter!(target.id, {
          assets: {
            ...target.assets,
            live2d: { dir: result.pending.dir, fingerprint: result.pending.fingerprint }
          },
          avatar: "live2d"
        });
        if (!updated.ok) {
          note(updated.error);
          return;
        }
        await load(target.id);
        note("L2D 模型已导入");
      },
      (error: unknown) => fail(error, "导入失败")
    );
  });

  document.getElementById("character-live2d-clear")?.addEventListener("click", () => {
    if (!current || !hoshi.updateCharacter) {
      return;
    }
    const target = current;
    void hoshi
      .updateCharacter(target.id, { assets: { ...target.assets, live2d: null } })
      .then(async (result) => {
        if (!result.ok) {
          note(result.error);
          return;
        }
        await load(target.id);
        note("已移除模型");
      }, (error: unknown) => fail(error, "移除失败"));
  });

  refreshCharacterPanel = async () => {
    await refreshList();
  };
  saveCharacterDraft = saveCurrent;
  void refreshList().catch((error: unknown) => {
    if (status) {
      status.textContent = error instanceof Error ? error.message : "角色读取失败";
    }
  });
}

void bootstrapSettings();
