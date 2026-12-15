type Emotion =
  | "normal"
  | "happy"
  | "very-happy"
  | "like"
  | "very-like"
  | "sad"
  | "angry"
  | "shy"
  | "shy-and-indignation"
  | "shock"
  | "doubt"
  | "confused"
  | "expect"
  | "wry"
  | "disdain"
  | "resist"
  | "resentment"
  | "yandere";

interface CitationItem {
  chunkId: string;
  docId: string;
  documentTitle: string;
  collectionId: string;
  collectionName: string;
  snippet: string;
  score: number;
}

type EmotionLabel = "neutral" | "happy" | "sad" | "angry" | "fear" | "disgust" | "surprise" | "unknown";

interface EmotionAssessment {
  user: { label: EmotionLabel } | null;
  companion: { label: EmotionLabel } | null;
}

/** 与 packages/shared/src/emotion.ts 的 emotionFromEmotionLabel 保持一致。 */
function emotionFromEmotionLabel(label: EmotionLabel | null | undefined): Emotion | null {
  switch (label) {
    case "neutral":
      return "normal";
    case "happy":
      return "happy";
    case "sad":
      return "sad";
    case "angry":
      return "angry";
    case "fear":
      return "confused";
    case "disgust":
      return "disdain";
    case "surprise":
      return "shock";
    default:
      return null;
  }
}

type AgentEvent =
  | { event: "emotion"; data: { emotion: Emotion } }
  | { event: "sentence"; data: { text: string; emotion: Emotion; index: number } }
  | { event: "done"; data: { ok: true; emotionAssessment?: EmotionAssessment } }
  | { event: "error"; data: { message: string } }
  | { event: "citation"; data: { callId: string; citations: CitationItem[] } }
  | { event: "canvas"; data: { items: unknown[] } }
  | { event: "turn"; data: { turnId: string; sessionId: string; userMessageId: string } }
  | { event: "progress"; data: { phase: string; name?: string; detail?: string; ok?: boolean; elapsedMs?: number } };

interface SessionItem {
  id: string;
  title: string;
  kind?: "chat" | "desk";
  characterId?: string;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string | null;
  summaryVersion: number;
}

interface SessionMessage {
  id: string;
  sessionId: string;
  role: "system" | "user" | "assistant";
  content: string;
  emotion: Emotion | null;
  createdAt: string;
  tokenEstimate: number;
}

interface SessionMessagesResponse {
  session: SessionItem;
  messages: SessionMessage[];
  readonly: boolean;
}

function applyHoshiTheme(tokens?: { bg?: string; font?: string; dialog?: string; menu?: string } | null): void {
  const root = document.documentElement;
  root.style.setProperty("--hoshi-bg", tokens?.bg || "#f4f6fb");
  root.style.setProperty("--hoshi-font", tokens?.font || '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif');
  root.style.setProperty("--hoshi-dialog", tokens?.dialog || "#ffffff");
  root.style.setProperty("--hoshi-menu", tokens?.menu || "#ffffff");
}

interface RendererConfig {
  agentBaseUrl: string;
  agentToken: string;
  defaultEmotion: Emotion;
  thinkingEmotion: Emotion;
  characterId: string;
  charName: string;
  userTitle: string;
  avatar: "sprite" | "live2d";
  wakeKeyword: string;
  presentation: PresentationConfig;
}

interface PresentationConfig {
  typeCharMs: number;
  sentenceGapMs: number;
  maxAssistantBubbles: number;
  fadeDelayMs: number;
  panelIdleCloseMs: number;
  soundVolume: number;
}

interface HoshiSettings {
  appearance?: {
    wallpaper: boolean;
    avatar?: "sprite" | "live2d";
    live2dDir?: string;
    avatarScale?: number;
    live2dAppearance?: Record<string, string[]>;
  };
  model: { apiKey: string; baseUrl: string; model: string };
  vision?: { baseUrl: string; apiKey: string; model: string };
  chat: {
    contextBudget: number;
    compactTriggerToken: number;
    compactTriggerMsgCount: number;
    compactKeepRecent: number;
  };
  presentation: PresentationConfig;
  screen: { enabled: boolean };
  voice?: { ttsEnabled?: boolean };
  wake?: {
    enabled: boolean;
    defaultKeyword: string;
    sensitivity: "sensitive" | "standard" | "strict";
    silenceMs: number;
  };
}

interface HoshiApi {
  getConfig: () => Promise<RendererConfig>;
  getTheme?: () => Promise<{
    id: string;
    tokens: { bg: string; font: string; dialog: string; menu: string; sound: string };
  } | null>;
  onThemePreview?: (
    handler: (tokens: { bg: string; font: string; dialog: string; menu: string } | null) => void
  ) => void;
  getSpriteData: (emotion: Emotion) => Promise<string>;
  getThemeSound?: () => Promise<string>;
  listPluginActions: () => Promise<
    { pluginId: string; id: string; label: string; window: string; kind?: "panel" }[]
  >;
  openPluginWindow: (pluginId: string, windowId: string) => Promise<void>;
  openPluginPanel: (pluginId: string) => Promise<void>;
  openAppBox: () => Promise<void>;
  onPluginPanel: (handler: (open: boolean, width: number) => void) => void;
  setIgnoreMouseEvents: (ignore: boolean) => Promise<void>;
  onPetMouseReset: (handler: () => void) => void;
  moveWindowBy: (dx: number, dy: number) => Promise<{ dx: number; dy: number }>;
  fitPetWindow: (
    width: number,
    height: number,
    visibleHeight: number
  ) => Promise<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>;
  cursorPoint: () => Promise<{ x: number; y: number }>;
  openSettings: () => Promise<void>;
  openWorkbench: () => Promise<void>;
  getSettings: () => Promise<HoshiSettings>;
  live2dManifest?: () => Promise<
    | {
        ok: true;
        manifest: {
          id: string;
          modelUrl: string;
          mode: "emotion" | "vts";
          expressions: Record<string, string>;
          bindings: {
            emotions: Record<string, string>;
            motions: Record<string, string>;
            idleGroup: string;
            tapGroup: string;
          };
          suggested?: unknown;
          toggleIds?: string[];
          lipSyncIds: string[];
          capabilities?: {
            expressions: string[];
            motionGroups: Array<{ name: string; count: number; sound: boolean }>;
            hitAreas: string[];
            lipSyncIds: string[];
            toggleIds: string[];
            hasPhysics: boolean;
            hasPose: boolean;
          };
        };
      }
    | { ok: false; error: string }
  >;
  saveSettings: (settings: HoshiSettings) => Promise<HoshiSettings>;
  onSettingsUpdated: (handler: (settings: HoshiSettings) => void) => void;
  onAgentReady?: (handler: () => void) => void;
  onLive2dPreset?: (handler: (kind: "face" | "pose" | "motion", name: string) => void) => void;
  playLive2dPreset?: (kind: "face" | "pose" | "motion", name: string) => Promise<{ ok: boolean }>;
  chat: (
    payload: {
      message: string;
      sessionId: string;
      workspace?: "desk";
      images?: Array<{ mime: string; data: string }>;
    },
    onEvent: (event: AgentEvent) => void
  ) => Promise<void>;
  abortChat?: () => void;
  captureScreen: () => Promise<
    | { ok: true; mime: "image/jpeg"; data: string; hash: string }
    | { ok: false; reason: "denied" | "restricted" | "no-source" | "failed" | "skipped" }
  >;
  setScreenExcluded: (on: boolean) => Promise<{ ok: boolean }>;
  putPetScreen: (payload: {
    sessionId: string;
    mime: string;
    data: string;
    hash: string;
  }) => Promise<{ ok: true; stored: boolean }>;
  glanceWillJoin: (sessionId: string, message: string) => Promise<boolean>;
  glance: (sessionId: string, onEvent: (event: AgentEvent) => void) => Promise<void>;
  abortGlance: () => void;
  petScreenLimits: () => Promise<{ intervalMs: number; cooldownMs: number }>;
  listSessions: (
    kind?: "chat" | "desk",
    scope?: "character" | "all",
    offset?: number,
    limit?: number
  ) => Promise<SessionItem[]>;
  createSession: (title?: string, kind?: "chat" | "desk") => Promise<SessionItem>;
  deleteSession: (sessionId: string) => Promise<void>;
  listSessionMessages: (sessionId: string) => Promise<SessionMessagesResponse>;
  transcribe: (audioWavBase64: string, sessionId?: string) => Promise<string>;
  rememberKbChunk?: (chunkId: string) => Promise<{ id: string }>;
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
  onWakeDownloadProgress: (handler: (progress: { loaded: number; total: number }) => void) => () => void;
  wakeStart: (payload: {
    keyword: string;
    sensitivity: "sensitive" | "standard" | "strict";
  }) => Promise<{ ready: boolean; error?: string }>;
  wakeStop: () => Promise<{ ok: true }>;
  wakeFeed: (samples: Float32Array) => Promise<{ ok: true }>;
  onWakeEvent: (
    handler: (event: { type: "keyword"; keyword: string } | { type: "error"; message: string }) => void
  ) => () => void;
  vadFeed: (samples: Float32Array) => Promise<{ speech: boolean }>;
  vadReset: () => Promise<{ ok: true }>;
}

interface RendererState {
  fadeTimerId: number | null;
  panelIdleCloseTimerId: number | null;
  panelOpen: boolean;
}

interface WakeSettingsLite {
  enabled: boolean;
  defaultKeyword: string;
  sensitivity: "sensitive" | "standard" | "strict";
  silenceMs: number;
}

interface WakeRunnerApi {
  configure(settings: WakeSettingsLite): void;
  start(): Promise<void>;
  stop(): Promise<void>;
  isRunning(): boolean;
}

interface BargeGateApi {
  speechMs: number;
}

interface PttSilenceApi {
  heard: boolean;
  silenceMs: number;
}

declare const hoshiVadGate: {
  createBargeGate(): BargeGateApi;
  tickBargeGate(gate: BargeGateApi, speech: boolean, frameMs: number, holdMs: number): { barge: boolean };
  createPttSilence(): PttSilenceApi;
  tickPttSilence(
    state: PttSilenceApi,
    speech: boolean,
    frameMs: number,
    silenceMs: number
  ): { autoStop: boolean };
};

declare const hoshiWake: {
  WakeRunner: new (hooks: { onWake: (keyword: string, preRoll: Float32Array[]) => void; onStatus: (text: string) => void }) => WakeRunnerApi;
};

const presentation = {
  maxAssistantBubbles: 3,
  fadeDelayMs: 4000,
  panelIdleCloseMs: 12000,
  typeCharMs: 38,
  sentenceGapMs: 220
};

/** 历史回放气泡的保留上限，避免整段会话把 DOM 撑爆。 */
const MAX_HISTORY_BUBBLES = 60;

function applyPresentation(next: PresentationConfig): void {
  presentation.maxAssistantBubbles = next.maxAssistantBubbles;
  presentation.fadeDelayMs = next.fadeDelayMs;
  presentation.panelIdleCloseMs = next.panelIdleCloseMs;
  presentation.typeCharMs = next.typeCharMs;
  presentation.sentenceGapMs = next.sentenceGapMs;
}

const VISIBLE_EMOTION_ID =
  "shy-and-indignation|very-happy|very-like|normal|happy|like|sad|angry|shy|shock|doubt|confused|expect|wry|disdain|resist|resentment|yandere";

function stripVisibleEmotionMarks(text: string): string {
  const spans: string[] = [];
  const held = text.replace(/`[^`\n]+`/g, (span) => {
    spans.push(span);
    return `\uE000${spans.length - 1}\uE001`;
  });
  const wrapped = new RegExp(
    `[（(【\\[「『［〖〈]\\s*(?:${VISIBLE_EMOTION_ID})\\s*[）)】\\]」』］〗〉]`,
    "gi"
  );
  const tilde = new RegExp(`[～~]\\s*(?:${VISIBLE_EMOTION_ID})(?![A-Za-z-])`, "gi");
  const cleaned = held
    .replace(/⟦[^⟧]{0,48}⟧/g, "")
    .replace(tilde, "")
    .replace(wrapped, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([。！？，、])/g, "$1")
    .trim();
  return cleaned.replace(/\uE000(\d+)\uE001/g, (all, index: string) => spans[Number(index)] ?? all);
}

(globalThis as unknown as { stripVisibleEmotionMarks: typeof stripVisibleEmotionMarks }).stripVisibleEmotionMarks =
  stripVisibleEmotionMarks;

function consumeEvent(
  event: AgentEvent,
  handlers: {
    onSentence: (data: { text: string; emotion: Emotion }) => void;
    onEmotion: (emotion: Emotion) => void;
    onDone: (data: { emotionAssessment?: EmotionAssessment }) => void;
    onError: (message: string) => void;
    onCitation?: (citations: CitationItem[]) => void;
    onProgress?: (phase: string, ok?: boolean) => void;
  }
): void {
  if (event.event === "sentence") {
    const text = stripVisibleEmotionMarks(event.data.text);
    if (!text) {
      handlers.onEmotion(event.data.emotion);
      return;
    }
    handlers.onSentence({ text, emotion: event.data.emotion });
    return;
  }
  if (event.event === "emotion") {
    handlers.onEmotion(event.data.emotion);
    return;
  }
  if (event.event === "done") {
    handlers.onDone(event.data);
    return;
  }
  if (event.event === "citation") {
    handlers.onCitation?.(event.data.citations);
    return;
  }
  if (event.event === "canvas") {
    return;
  }
  if (event.event === "turn") {
    return;
  }
  if (event.event === "progress") {
    handlers.onProgress?.(event.data.phase, event.data.ok);
    return;
  }
  handlers.onError(event.data.message);
}

function hideDock(dock: HTMLDivElement): void {
  dock.classList.remove("dock-enter", "dock-leave");
  dock.classList.add("dock-hidden");
  dock.setAttribute("aria-hidden", "true");
}

function openDock(dock: HTMLDivElement): void {
  dock.classList.remove("dock-hidden", "dock-leave");
  dock.classList.add("dock-enter");
  dock.setAttribute("aria-hidden", "false");
}

function closeDock(dock: HTMLDivElement, state: RendererState, onHidden?: () => void): void {
  state.panelOpen = false;
  dock.classList.remove("dock-enter");
  dock.classList.add("dock-leave");
  dock.setAttribute("aria-hidden", "true");
  window.setTimeout(() => {
    if (!state.panelOpen) {
      hideDock(dock);
      onHidden?.();
    }
  }, 200);
}

function fadeAllBubbles(replies: HTMLDivElement): void {
  const nodes = Array.from(replies.querySelectorAll(".reply-bubble"));
  if (nodes.length === 0) {
    return;
  }
  for (const node of nodes) {
    node.classList.add("reply-fade-all");
  }
}
function cancelFadeAllBubbles(replies: HTMLDivElement): void {
  const nodes = Array.from(replies.querySelectorAll(".reply-bubble"));
  for (const node of nodes) {
    node.classList.remove("reply-fade-all");
  }
}

/** 用户是否还停在底部附近；上翻回看时不要把他拽回去。 */
function nearRepliesBottom(replies: HTMLDivElement): boolean {
  return replies.scrollHeight - replies.scrollTop - replies.clientHeight <= 24;
}

function removeBubble(bubble: HTMLDivElement): void {
  bubble.classList.add("reply-leave");
  window.setTimeout(() => bubble.remove(), 220);
}

/** 跨轮收敛：只裁带 data-turn 的旧气泡，历史回放气泡另有上限。 */
function trimAssistantBubbles(replies: HTMLDivElement, keep: number): void {
  const nodes = Array.from(
    replies.querySelectorAll(".reply-bubble[data-turn]:not(.reply-user)")
  ) as HTMLDivElement[];
  const overflow = nodes.length - Math.max(0, keep);
  if (overflow <= 0) {
    return;
  }
  for (const node of nodes.slice(0, overflow)) {
    removeBubble(node);
  }
}

/** 新一轮开始：上一轮的句子收敛到设置条数。 */
function pruneOldTurns(replies: HTMLDivElement, keep: number): void {
  trimAssistantBubbles(replies, keep);
}

function enqueueTypingBubble(
  replies: HTMLDivElement,
  options: { trim?: boolean; follow?: boolean } = {}
): HTMLDivElement {
  const follow = options.follow ?? nearRepliesBottom(replies);
  const bubble = document.createElement("div");
  bubble.className = "reply-bubble reply-enter";
  replies.appendChild(bubble);

  if (options.trim !== false) {
    trimAssistantBubbles(replies, presentation.maxAssistantBubbles);
  }
  if (follow) {
    replies.scrollTop = replies.scrollHeight;
  }
  return bubble;
}

/** 按（）把气泡文本切段：括号段画淡一点，读起来是动作而不是旁白。 */
function splitParenSegments(text: string): Array<{ text: string; paren: boolean }> {
  const segments: Array<{ text: string; paren: boolean }> = [];
  const re = /[（(][^（）()]*[）)]/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) {
      segments.push({ text: text.slice(last, match.index), paren: false });
    }
    segments.push({ text: match[0], paren: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) {
    segments.push({ text: text.slice(last), paren: false });
  }
  return segments;
}

(globalThis as unknown as { splitParenSegments: typeof splitParenSegments }).splitParenSegments =
  splitParenSegments;

/** 分段写入气泡；只动子节点，不改 bubble 自己的 className。 */
function setBubbleText(bubble: HTMLDivElement, text: string): void {
  bubble.textContent = "";
  for (const segment of splitParenSegments(text)) {
    const span = document.createElement("span");
    if (segment.paren) {
      span.className = "reply-paren";
    }
    span.textContent = segment.text;
    bubble.appendChild(span);
  }
}

function appendStaticBubble(replies: HTMLDivElement, text: string): HTMLDivElement {
  const bubble = enqueueTypingBubble(replies, { trim: false });
  setBubbleText(bubble, text);
  return bubble;
}

function appendUserBubble(replies: HTMLDivElement, text: string): void {
  const bubble = document.createElement("div");
  bubble.className = "reply-bubble reply-user";
  setBubbleText(bubble, text);
  replies.appendChild(bubble);
  replies.scrollTop = replies.scrollHeight;
}

/** 历史回放：只追加气泡，不参与实时气泡的条数裁剪与淡出。 */
function appendHistoryBubble(replies: HTMLDivElement, text: string, role: "user" | "assistant"): void {
  const bubble = document.createElement("div");
  bubble.className = `reply-bubble reply-history${role === "user" ? " reply-user" : ""}`;
  setBubbleText(bubble, role === "assistant" ? stripVisibleEmotionMarks(text) : text);
  replies.appendChild(bubble);
  const history = Array.from(replies.querySelectorAll(".reply-history"));
  const overflow = history.length - MAX_HISTORY_BUBBLES;
  if (overflow > 0) {
    for (const node of history.slice(0, overflow)) {
      node.remove();
    }
  }
}

function formatCitationSources(citations: CitationItem[]): string {
  const titles: string[] = [];
  for (const item of citations) {
    const title = item.documentTitle.trim();
    if (title && !titles.includes(title)) {
      titles.push(title);
    }
  }
  if (titles.length === 0) {
    return "";
  }
  return `来源：${titles.map((title) => `《${title}》`).join("")}`;
}

function confirmDeleteSession(): boolean {
  return window.confirm("确定删除该会话？");
}

const SESSION_SWIPE_PX = 64;
let openSessionRow: HTMLElement | null = null;

function setSessionSwipe(row: HTMLElement, x: number, animate: boolean): void {
  const swipe = row.querySelector(".session-swipe");
  if (!(swipe instanceof HTMLElement)) return;
  swipe.style.transition = animate ? "" : "none";
  swipe.style.transform = `translateX(${x}px)`;
  row.classList.toggle("is-open", x < 0);
}

function closeOpenSessionRow(except?: HTMLElement): void {
  if (!openSessionRow || openSessionRow === except) return;
  setSessionSwipe(openSessionRow, 0, true);
  openSessionRow = null;
}

function createSessionRow(input: {
  title: string;
  active: boolean;
  onOpen: () => void;
  onDelete: () => void;
}): HTMLDivElement {
  const row = document.createElement("div");
  row.className = `session-row${input.active ? " active" : ""}`;

  const swipe = document.createElement("div");
  swipe.className = "session-swipe";

  const button = document.createElement("button");
  button.type = "button";
  button.className = "session-item";
  button.textContent = input.title;

  const del = document.createElement("button");
  del.type = "button";
  del.className = "session-delete";
  del.textContent = "删除";
  del.addEventListener("click", (event) => {
    event.stopPropagation();
    input.onDelete();
  });

  let pointerId = -1;
  let startX = 0;
  let startY = 0;
  let origin = 0;
  let dragged = false;

  swipe.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    closeOpenSessionRow(row);
    pointerId = event.pointerId;
    startX = event.clientX;
    startY = event.clientY;
    origin = row.classList.contains("is-open") ? -SESSION_SWIPE_PX : 0;
    dragged = false;
  });
  swipe.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pointerId) return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (!dragged) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dy) > Math.abs(dx)) {
        pointerId = -1;
        return;
      }
      dragged = true;
      swipe.setPointerCapture(event.pointerId);
    }
    const next = Math.max(-SESSION_SWIPE_PX, Math.min(0, origin + dx));
    setSessionSwipe(row, next, false);
  });
  const endSwipe = (event: PointerEvent): void => {
    if (event.pointerId !== pointerId) return;
    pointerId = -1;
    if (!dragged) return;
    const dx = event.clientX - startX;
    const next = Math.max(-SESSION_SWIPE_PX, Math.min(0, origin + dx));
    const open = next < -SESSION_SWIPE_PX / 2;
    setSessionSwipe(row, open ? -SESSION_SWIPE_PX : 0, true);
    openSessionRow = open ? row : null;
  };
  swipe.addEventListener("pointerup", endSwipe);
  swipe.addEventListener("pointercancel", endSwipe);
  button.addEventListener("click", () => {
    if (dragged) {
      dragged = false;
      return;
    }
    if (row.classList.contains("is-open")) {
      setSessionSwipe(row, 0, true);
      if (openSessionRow === row) openSessionRow = null;
      return;
    }
    input.onOpen();
  });

  swipe.append(button, del);
  row.appendChild(swipe);
  return row;
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}
