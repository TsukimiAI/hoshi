interface StageFocusIds {
  angleX: string;
  angleY: string;
  angleZ: string;
  eyeX: string;
  eyeY: string;
  bodyX: string;
}

interface StageManifest {
  id: string;
  modelUrl: string;
  poseUrl?: string;
  mode: "emotion" | "vts";
  expressions: Record<string, string>;
  expressionUrls?: Record<string, string>;
  expressionData?: Record<string, unknown>;
  layers?: { face: string[]; pose: string[]; appearance: string[] };
  bindings: {
    emotions: Record<string, string>;
    motions: Record<string, string>;
    idleGroup: string;
    tapGroup: string;
  };
  toggleIds?: string[];
  defaults?: Record<string, number>;
  focus?: StageFocusIds;
  lipSyncIds: string[];
  capabilities?: {
    expressions: string[];
    motionGroups: Array<{ name: string; count: number; sound: boolean; loop?: boolean; hasLoop?: boolean }>;
    hitAreas: string[];
    lipSyncIds: string[];
    toggleIds: string[];
    hasPhysics: boolean;
    hasPose: boolean;
  };
  presets?: Live2dPresetInfo[];
  varietyGroups?: string[];
}

interface StageModel {
  width: number;
  height: number;
  x: number;
  y: number;
  anchor: { set(x: number, y: number): void };
  scale: { set(n: number): void };
  focus(x: number, y: number, instant?: boolean): void;
  hitTest(x: number, y: number): string[];
  motion(group: string, index?: number, priority?: number): Promise<boolean>;
  expression(id: string): Promise<boolean>;
  internalModel: StageInternal;
  destroy(): void;
}

interface StageParamModel {
  getParameterIndex(id: string): number;
  getParameterDefaultValue(index: number): number;
  getParameterValueById(id: string): number;
  getParameterMinimumValue(index: number): number;
  getParameterMaximumValue(index: number): number;
  setParameterValueById(id: string, value: number, weight?: number): void;
  addParameterValueById(id: string, value: number, weight?: number): void;
  multiplyParameterValueById(id: string, value: number, weight?: number): void;
  getDrawableMaskCounts(): ArrayLike<number>;
  getDrawableMasks(): ArrayLike<number>;
  getPartIndex(id: string): number;
  getPartOpacityByIndex(index: number): number;
  setPartOpacityByIndex(index: number, opacity: number): void;
  _parameterIds?: unknown[];
}

interface StageRenderer {
  gl?: unknown;
  initialize(model: unknown, maskBufferCount?: number): void;
  once(event: string, cb: () => void): void;
  on(event: string, cb: () => void): void;
  _clippingManager?: { release?: () => void };
}

interface StageInternal {
  originalWidth?: number;
  originalHeight?: number;
  eyeBlink?: unknown;
  pose?: unknown;
  renderer: StageRenderer;
  coreModel: StageParamModel;
  on(event: string, cb: () => void): void;
  motionManager: {
    on(event: string, cb: () => void): void;
    definitions?: Record<string, unknown>;
    stopAllMotions?: () => void;
    motionGroups?: Record<string, Array<{ setIsLoop?(loop: boolean): void } | null>>;
    loadMotion?: (group: string, index: number) => Promise<{ setIsLoop?(loop: boolean): void } | null | undefined>;
    expressionManager?: { resetExpression(): void };
    groups?: { idle?: string };
    state?: { currentGroup?: string; currentPriority?: number };
  };
}

interface StageApp {
  view: HTMLCanvasElement;
  stage: { addChild(child: StageModel): void; removeChild(child: StageModel): void };
  renderer: {
    background?: { alpha: number };
    once(event: string, cb: () => void): void;
    on(event: string, cb: () => void): void;
    resize(width: number, height: number): void;
  };
  start?(): void;
  stop?(): void;
  destroy(removeView?: boolean, options?: { children?: boolean }): void;
}

interface StagePixi {
  Application: new (options: Record<string, unknown>) => StageApp;
  Ticker: unknown;
  live2d?: {
    config?: { sound?: boolean };
    Live2DModel?: {
      registerTicker(ticker: unknown): void;
      from(source: string): Promise<StageModel>;
    };
  };
}

const STAGE_W = 168;
const STAGE_H = 280;
const AVATAR_SCALE_MIN = 0.6;
const AVATAR_SCALE_MAX = 1.6;
let stageWidth = STAGE_W;
let stageHeight = STAGE_H;
let stageScale = 1;
const STAGE_SPRITE = "sprite";

const live2dMotionLib = (
  globalThis as unknown as {
    hoshiLive2dMotion: { resolveFocusIds: typeof resolveFocusIds };
  }
).hoshiLive2dMotion;

const live2dDriverLib = (
  globalThis as unknown as {
    hoshiLive2dDriver: {
      createLive2dDriver: typeof createLive2dDriver;
      framingTransform: typeof framingTransform;
      addClamped: typeof addClamped;
      restoreToggles: typeof restoreToggles;
      applyDefaults: typeof applyDefaults;
      ensureMaskCapacity: typeof ensureMaskCapacity;
    };
  }
).hoshiLive2dDriver;

const MOUTH_RMS_FLOOR = 0.012;
const MOUTH_RMS_SPAN = 0.08;
const MOUTH_WINDOW_MS = 50;
const MOUTH_ATTACK = 0.55;
const MOUTH_RELEASE = 0.25;

interface MouthWindow {
  startMs: number;
  endMs: number;
  open: number;
}

let stageAnchor: HTMLElement | null = null;
let stageImg: HTMLImageElement | null = null;
let stageStatusEl: HTMLElement | null = null;
let stageApp: StageApp | null = null;
let stageModel: StageModel | null = null;
let stageManifest: StageManifest | null = null;
let stageAppliedKey = "";
let stageAppliedSeq = 0;
let stageDesired: { seq: number; key: string; manifest: StageManifest | null } = {
  seq: 0,
  key: STAGE_SPRITE,
  manifest: null
};
let stagePumping = false;
let stageTickerReady = false;
let stageEmotion = "normal";
let stageState: Live2dDriverState = "idle";
let stageRig: Live2dRig | null = null;
let stageMouthQueue: MouthWindow[] = [];
let stageMouthValue = 0;
let stageAuto: Live2dAutoToggles = {
  head: true,
  body: true,
  blink: true,
  pose: true,
  variety: true,
  sound: true
};
let stageFraming: Live2dFramingSetting = "auto";
let stageFeather = false;

const STAGE_MASK_WIDTH = 84;
const STAGE_MASK_ALPHA = 20;
const STAGE_MASK_REFRESH_MS = 160;
let stageMask: { w: number; h: number; data: Uint8ClampedArray; at: number } | null = null;
let stageMaskCanvas: HTMLCanvasElement | null = null;
let stageMaskDirty = true;
let stageCropTop = 0;
let stageCropPending = true;
let stageMaskFails = 0;
let stageMaskRetryAt = 0;

/** 鼠标命中要贴合模型轮廓，靠每帧后抓一张低分辨率 alpha 蒙版判定。 */
function stageInvalidateMask(): void {
  stageMaskDirty = true;
  stageCropPending = true;
  stageMaskRetryAt = 0;
}

/**
 * 画布顶部常留透明边（半身构图会把模型缩小居中）。这里只上报裁剪量，
 * 由窗口高度从顶部收掉，画布本身不位移，命中坐标保持不变。
 */
function stageApplyCrop(topPx: number): void {
  const limit = Math.max(0, stageHeight - 60);
  const next = Math.max(0, Math.min(limit, Math.round(topPx)));
  if (next === stageCropTop) {
    return;
  }
  stageCropTop = next;
  window.dispatchEvent(new CustomEvent("hoshi:pet-crop-top", { detail: next }));
}

/** 蒙版还没抓到时，先用构图参数估出顶部空白，启动瞬间也能贴合头顶。 */
function stageEstimateCrop(): void {
  const model = stageModel;
  if (!model || !stageLive()) {
    return;
  }
  const height = model.internalModel.originalHeight || model.height || 1;
  const transform = live2dDriverLib.framingTransform(stageFramingMode(), {
    scale: stageBaseScale(model),
    width: stageWidth,
    height: stageHeight
  });
  stageApplyCrop(transform.y - height * transform.scale);
}

function stageMaskSample(x: number, y: number): boolean | null {
  const mask = stageMask;
  if (!mask) {
    return null;
  }
  if (!(stageWidth > 0) || !(stageHeight > 0)) {
    return null;
  }
  const mx = Math.floor((x / stageWidth) * mask.w);
  const my = Math.floor((y / stageHeight) * mask.h);
  if (mx < 0 || my < 0 || mx >= mask.w || my >= mask.h) {
    return false;
  }
  return (mask.data[(my * mask.w + mx) * 4 + 3] ?? 0) >= STAGE_MASK_ALPHA;
}

function stageSnapshotMask(): void {
  const app = stageApp;
  const view = app?.view;
  if (!app || !view || !stageLive()) {
    return;
  }
  const now = Date.now();
  if (now < stageMaskRetryAt) {
    return;
  }
  if (!stageMaskDirty && stageMask && now - stageMask.at < STAGE_MASK_REFRESH_MS) {
    return;
  }
  const w = STAGE_MASK_WIDTH;
  const h = Math.max(1, Math.round((w * stageHeight) / Math.max(1, stageWidth)));
  const canvas = stageMaskCanvas ?? (stageMaskCanvas = document.createElement("canvas"));
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    return;
  }
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(view, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  let opaque = 0;
  for (let i = 3; i < data.length; i += 4) {
    if ((data[i] ?? 0) >= STAGE_MASK_ALPHA) {
      opaque += 1;
      if (opaque > 4) {
        break;
      }
    }
  }
  stageMaskDirty = false;
  if (opaque <= 4) {
    // 抓不到画面（WebGL 缓冲已清空）时不要用空蒙版，否则整只猫都点不到。
    stageMask = null;
    stageMaskFails += 1;
    if (stageMaskFails >= 5) {
      stageMaskRetryAt = now + 5000;
    }
    return;
  }
  stageMaskFails = 0;
  stageMaskRetryAt = 0;
  stageMask = { w, h, data, at: now };
  // 构图动画未稳定时，画面里的模型还在移动，不能用当前帧行高裁切顶部。
  if (stageCropPending && (!stageRig || stageRig.isSettled())) {
    stageCropPending = false;
    for (let row = 0; row < h; row += 1) {
      let opaqueRow = false;
      for (let col = 0; col < w; col += 1) {
        if ((data[(row * w + col) * 4 + 3] ?? 0) >= STAGE_MASK_ALPHA) {
          opaqueRow = true;
          break;
        }
      }
      if (opaqueRow) {
        stageApplyCrop((row / h) * stageHeight - 2);
        break;
      }
    }
  }
}

function stageSpriteMaskSample(x: number, y: number): boolean | null {
  const img = stageImg;
  if (!img || !img.naturalWidth || !img.naturalHeight) {
    return null;
  }
  const boxW = Math.max(1, stageWidth);
  const boxH = Math.max(1, stageHeight);
  const scale = Math.min(boxW / img.naturalWidth, boxH / img.naturalHeight);
  const w = img.naturalWidth * scale;
  const h = img.naturalHeight * scale;
  const left = (boxW - w) / 2;
  const top = boxH - h;
  if (x < left || x > left + w || y < top || y > top + h) {
    return false;
  }
  const mask = stageSpriteAlphaMask();
  if (!mask) {
    return true;
  }
  const mx = Math.floor((x / boxW) * mask.w);
  const my = Math.floor((y / boxH) * mask.h);
  return (mask.data[(my * mask.w + mx) * 4 + 3] ?? 0) >= STAGE_MASK_ALPHA;
}

let stageSpriteMask: { key: string; w: number; h: number; data: Uint8ClampedArray } | null = null;

/** 立绘 PNG 自带透明留白，按展示位置抓一张 alpha 蒙版，只在换图/换尺寸时重建。 */
function stageSpriteAlphaMask(): { w: number; h: number; data: Uint8ClampedArray } | null {
  const img = stageImg;
  if (!img || !img.naturalWidth || !img.naturalHeight) {
    return null;
  }
  const key = `${img.src}|${img.naturalWidth}x${img.naturalHeight}|${stageWidth}x${stageHeight}`;
  if (stageSpriteMask?.key === key) {
    return stageSpriteMask;
  }
  const w = STAGE_MASK_WIDTH;
  const h = Math.max(1, Math.round((w * stageHeight) / Math.max(1, stageWidth)));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    return null;
  }
  const scale = Math.min(stageWidth / img.naturalWidth, stageHeight / img.naturalHeight);
  const dw = ((img.naturalWidth * scale) / Math.max(1, stageWidth)) * w;
  const dh = ((img.naturalHeight * scale) / Math.max(1, stageHeight)) * h;
  ctx.drawImage(img, (w - dw) / 2, h - dh, dw, dh);
  const data = ctx.getImageData(0, 0, w, h).data;
  stageSpriteMask = { key, w, h, data };
  if (stageCropPending) {
    stageCropPending = false;
    for (let row = 0; row < h; row += 1) {
      let opaqueRow = false;
      for (let col = 0; col < w; col += 1) {
        if ((data[(row * w + col) * 4 + 3] ?? 0) >= STAGE_MASK_ALPHA) {
          opaqueRow = true;
          break;
        }
      }
      if (opaqueRow) {
        stageApplyCrop((row / h) * stageHeight - 2);
        break;
      }
    }
  }
  return stageSpriteMask;
}

function stagePixi(): StagePixi | null {
  return (window as unknown as { PIXI?: StagePixi }).PIXI ?? null;
}

function stagePatchCore(): void {
  const core = (
    window as unknown as {
      Live2DCubismCore?: {
        Model?: {
          fromMoc?: ((this: unknown, moc: unknown) => { drawables?: { renderOrders?: unknown }; getRenderOrders?: () => unknown }) & {
            hoshi?: boolean;
          };
        };
      };
    }
  ).Live2DCubismCore;
  const fromMoc = core?.Model?.fromMoc;
  if (!fromMoc || fromMoc.hoshi || !core?.Model) {
    return;
  }
  const wrapped = function (
    this: unknown,
    moc: unknown
  ): { drawables?: { renderOrders?: unknown }; getRenderOrders?: () => unknown } {
    const model = fromMoc.call(this, moc);
    if (model?.drawables && model.drawables.renderOrders == null && model.getRenderOrders) {
      const read = model.getRenderOrders.bind(model);
      Object.defineProperty(model.drawables, "renderOrders", { get: read });
    }
    return model;
  };
  wrapped.hoshi = true;
  core.Model.fromMoc = wrapped;
}

function stageLoadScript(src: string): Promise<void> {
  const found = document.querySelector(`script[data-live2d="${src}"]`);
  if (found instanceof HTMLScriptElement && found.dataset.ready === "1") {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const scope = window as unknown as { process?: unknown };
    if (!scope.process) {
      scope.process = { env: {} };
    }
    const el = document.createElement("script");
    el.dataset.live2d = src;
    el.src = src;
    el.onload = () => {
      el.dataset.ready = "1";
      resolve();
    };
    el.onerror = () => {
      el.remove();
      reject(new Error("缺少 Live2D 运行时"));
    };
    document.head.appendChild(el);
  });
}

function stageSetNote(message: string | null): void {
  if (stageStatusEl) {
    if (message) {
      stageStatusEl.dataset.live2d = "1";
      stageStatusEl.textContent = message;
    } else if (stageStatusEl.dataset.live2d === "1") {
      delete stageStatusEl.dataset.live2d;
      stageStatusEl.textContent = "就绪";
    }
  }
  let note = stageAnchor?.querySelector("#live2d-note") ?? null;
  if (message) {
    if (stageAnchor && !(note instanceof HTMLElement)) {
      note = document.createElement("p");
      note.id = "live2d-note";
      stageAnchor.appendChild(note);
    }
    if (note instanceof HTMLElement) {
      note.textContent = message;
    }
    return;
  }
  if (note instanceof HTMLElement) {
    note.remove();
  }
}

function stageEnsureApp(pixi: StagePixi): StageApp {
  if (stageApp) {
    return stageApp;
  }
  const app = new pixi.Application({
    width: stageWidth,
    height: stageHeight,
    backgroundAlpha: 0,
    antialias: true,
    autoDensity: true,
    preserveDrawingBuffer: true,
    resolution: Math.min(3, Math.max(2, window.devicePixelRatio || 1))
  });
  app.view.style.background = "transparent";
  app.view.style.pointerEvents = "none";
  app.view.style.visibility = "hidden";
  if (app.renderer.background) {
    app.renderer.background.alpha = 0;
  }
  stageAnchor?.appendChild(app.view);
  app.renderer.on("postrender", () => {
    stageSnapshotMask();
  });
  stageApp = app;
  return app;
}

function stageBaseScale(model: StageModel): number {
  const width = model.internalModel.originalWidth || model.width || 1;
  const height = model.internalModel.originalHeight || model.height || 1;
  return Math.min(stageWidth / width, stageHeight / height);
}

function stageFit(model: StageModel): void {
  model.anchor.set(0.5, 1);
  model.scale.set(stageBaseScale(model));
  model.x = stageWidth / 2;
  model.y = stageHeight;
}

function stageBindFocus(model: StageModel, focus: StageFocusIds | undefined): void {
  const internal = model.internalModel as StageInternal & Record<string, string>;
  const raw = model.internalModel.coreModel._parameterIds ?? [];
  const ids = raw.filter((id): id is string => typeof id === "string" && id.length > 0);
  if (ids.length === 0) {
    return;
  }
  const resolved = live2dMotionLib.resolveFocusIds(ids, focus);
  const pairs: Array<[string, string]> = [
    ["idParamAngleX", resolved.angleX],
    ["idParamAngleY", resolved.angleY],
    ["idParamAngleZ", resolved.angleZ],
    ["idParamEyeBallX", resolved.eyeX],
    ["idParamEyeBallY", resolved.eyeY],
    ["idParamBodyAngleX", resolved.bodyX]
  ];
  for (const [field, id] of pairs) {
    if (id) {
      internal[field] = id;
    }
  }
}

/** 按 moc 里的真实默认值复位开关参数，避免把默认款式关掉。 */
function stageRestoreToggles(model: StageModel, ids: readonly string[]): void {
  live2dDriverLib.restoreToggles(model.internalModel.coreModel, ids);
}

/** hoshi.live2d.json 里写死的开关值，覆盖 moc 默认值。 */
function stageApplyDefaults(model: StageModel, values: Record<string, number> | undefined): void {
  live2dDriverLib.applyDefaults(model.internalModel.coreModel, values);
}

function stageEnsureMaskCapacity(model: StageModel): { contexts: number; textures: number } {
  return live2dDriverLib.ensureMaskCapacity(model);
}

function stageMouthOpen(rms: number): number {
  if (!Number.isFinite(rms) || rms <= MOUTH_RMS_FLOOR) {
    return 0;
  }
  const open = (rms - MOUTH_RMS_FLOOR) / MOUTH_RMS_SPAN;
  return open >= 1 ? 1 : open;
}

function stageMouthWindows(samples: Float32Array, sampleRate: number, startEpochMs: number): MouthWindow[] {
  if (!(sampleRate > 0) || samples.length === 0 || !Number.isFinite(startEpochMs)) {
    return [];
  }
  const windowSamples = Math.max(1, Math.round((sampleRate * MOUTH_WINDOW_MS) / 1000));
  const out: MouthWindow[] = [];
  for (let offset = 0; offset < samples.length; offset += windowSamples) {
    const end = Math.min(samples.length, offset + windowSamples);
    let sum = 0;
    for (let i = offset; i < end; i += 1) {
      const value = samples[i] ?? 0;
      sum += value * value;
    }
    const rms = Math.sqrt(sum / (end - offset));
    out.push({
      startMs: startEpochMs + (offset / sampleRate) * 1000,
      endMs: startEpochMs + (end / sampleRate) * 1000,
      open: stageMouthOpen(rms)
    });
  }
  return out;
}

function stageMouthAt(windows: readonly MouthWindow[], nowMs: number): number {
  for (const window of windows) {
    if (nowMs < window.startMs) {
      return 0;
    }
    if (nowMs < window.endMs) {
      return window.open;
    }
  }
  return 0;
}

function stageWriteMouth(core: StageParamModel, ids: readonly string[]): void {
  const now = Date.now();
  if (stageMouthQueue.length > 0 && stageMouthQueue[0] && stageMouthQueue[0].endMs <= now) {
    stageMouthQueue = stageMouthQueue.filter((item) => item.endMs > now);
  }
  const target = stageMouthAt(stageMouthQueue, now);
  const rate = target > stageMouthValue ? MOUTH_ATTACK : MOUTH_RELEASE;
  stageMouthValue += (target - stageMouthValue) * rate;
  if (stageMouthValue < 0.001) {
    stageMouthValue = 0;
  }
  if (stageMouthValue === 0) {
    return;
  }
  for (const id of ids) {
    core.addParameterValueById(id, stageMouthValue, 1);
  }
}

function stageRigLib(): {
  createLive2dRig(options: Live2dRigOptions): Live2dRig;
} | null {
  return (
    globalThis as unknown as {
      hoshiLive2dRig?: {
        createLive2dRig(options: Live2dRigOptions): Live2dRig;
      };
    }
  ).hoshiLive2dRig ?? null;
}

function stageAttachRig(model: StageModel, manifest: StageManifest): void {
  stageRig?.dispose();
  stageRig = null;
  stageFit(model);
  const lib = stageRigLib();
  if (!lib) {
    return;
  }
  stageRig = lib.createLive2dRig({
    model: model as unknown as Live2dRigModel,
    manifest: manifest as unknown as Live2dRigManifest,
    stage: { width: stageWidth, height: stageHeight, baseScale: stageBaseScale(model) },
    state: stageState,
    emotion: stageEmotion,
    auto: stageAuto,
    framing: stageFraming,
    mouth: (core, ids) => {
      stageWriteMouth(core as unknown as StageParamModel, ids);
    }
  });
}

function stageConfigure(model: StageModel, manifest: StageManifest): void {
  stageBindFocus(model, manifest.focus);
  stageFit(model);
  stageRestoreToggles(model, manifest.toggleIds ?? []);
  stageApplyDefaults(model, manifest.defaults);
  const capacity = stageEnsureMaskCapacity(model);
  stageAttachRig(model, manifest);
  void stageSyncAppearance(manifest);
  stageDescribe(manifest, capacity.contexts, capacity.textures);
}

function stageRevealCanvas(): void {
  const view = stageApp?.view;
  if (!view) {
    return;
  }
  if (stageImg) {
    stageImg.hidden = true;
  }
  view.style.visibility = "visible";
  stageUpdateFeather();
  stageInvalidateMask();
  stageEstimateCrop();
  stageApp?.start?.();
}

function stageShowSprite(): void {
  stageMask = null;
  stageMaskFails = 0;
  stageMaskRetryAt = 0;
  stageApp?.stop?.();
  stageRig?.dispose();
  stageRig = null;
  if (stageApp) {
    stageApp.view.style.visibility = "hidden";
  }
  if (stageImg) {
    stageImg.hidden = false;
  }
  stageSpriteMask = null;
  stageApplyCrop(0);
  stageCropPending = true;
  if (stageImg?.complete && stageImg.naturalWidth > 0) {
    stageSpriteAlphaMask();
  }
  stageMouthQueue = [];
  stageMouthValue = 0;
}

function stageDescribe(manifest: StageManifest, masks: number, textures: number): void {
  const groups = Object.keys(manifest.bindings.motions).length;
  console.log(
    `[live2d] id=${manifest.id} mode=${manifest.mode} clipContexts=${masks} textures=${textures} toggles=${manifest.toggleIds?.length ?? 0} groups=${groups}`
  );
}

function stageDestroy(model: StageModel | null): void {
  if (!model) {
    return;
  }
  try {
    model.destroy();
  } catch {
    /* 无裁剪的模型 destroy 时会在 clipping manager 上抛错 */
  }
}

function stageRewind(seq: number): void {
  if (seq !== stageDesired.seq) {
    return;
  }
  const live = stageAppliedKey.startsWith("live2d:");
  stageDesired = { seq, key: stageAppliedKey, manifest: live ? stageManifest : null };
}

async function stageLoad(manifest: StageManifest, seq: number): Promise<void> {
  const pixi = stagePixi();
  if (!pixi || !stageAnchor) {
    stageFail("缺少 Live2D 运行时");
    stageRewind(seq);
    return;
  }
  try {
    await stageLoadScript("./live2d-display.min.js");
  } catch (error) {
    stageFail(error instanceof Error ? error.message : "缺少 Live2D 运行时");
    stageRewind(seq);
    return;
  }
  const Model = pixi.live2d?.Live2DModel;
  if (!Model) {
    stageFail("缺少 Live2D 运行时");
    stageRewind(seq);
    return;
  }
  if (seq !== stageDesired.seq) {
    return;
  }
  if (pixi.live2d?.config) {
    pixi.live2d.config.sound = stageAuto.sound;
  }
  if (!stageTickerReady) {
    Model.registerTicker(pixi.Ticker);
    stageTickerReady = true;
  }
  stagePatchCore();
  const app = stageEnsureApp(pixi);
  if (stageModel && stageManifest?.id === manifest.id) {
    stageManifest = manifest;
    stageAppliedKey = stageKey(manifest);
    stageConfigure(stageModel, manifest);
    app.start?.();
    app.renderer.once("postrender", () => {
      if (stageManifest?.id === manifest.id && stageLive()) {
        stageRevealCanvas();
      }
    });
    stageSetNote(null);
    return;
  }
  let model: StageModel;
  try {
    model = await Model.from(manifest.modelUrl);
    if (seq !== stageDesired.seq) {
      stageDestroy(model);
      return;
    }
    const previous = stageModel;
    stageModel = model;
    stageManifest = manifest;
    stageAppliedKey = stageKey(manifest);
    stageConfigure(model, manifest);
    app.stage.addChild(model);
    if (previous) {
      try {
        app.stage.removeChild(previous);
      } catch {
        /* 已不在 stage 上 */
      }
      stageDestroy(previous);
    }
    stageMouthQueue = [];
    stageMouthValue = 0;
    app.renderer.once("postrender", () => {
      if (stageModel === model && stageLive()) {
        stageRevealCanvas();
      }
    });
    app.start?.();
    stageSetNote(null);
  } catch (error) {
    stageFail(error instanceof Error ? error.message : "Live2D 加载失败");
    stageRewind(seq);
  }
}

async function stagePump(): Promise<void> {
  if (stagePumping) {
    return;
  }
  stagePumping = true;
  try {
    while (stageAppliedSeq !== stageDesired.seq) {
      const want = stageDesired;
      if (want.key === stageAppliedKey) {
        stageAppliedSeq = want.seq;
        continue;
      }
      if (!want.manifest) {
        stageShowSprite();
        stageAppliedKey = STAGE_SPRITE;
        stageAppliedSeq = want.seq;
        continue;
      }
      await stageLoad(want.manifest, want.seq);
      stageAppliedSeq = want.seq;
    }
  } finally {
    stagePumping = false;
  }
}

function stageRequest(key: string, manifest: StageManifest | null): void {
  if (stageDesired.key === key) {
    return;
  }
  stageDesired = { seq: stageDesired.seq + 1, key, manifest };
  void stagePump();
}

function stageMount(anchor: HTMLElement, img: HTMLImageElement, status: HTMLElement): void {
  stageAnchor = anchor;
  stageImg = img;
  stageStatusEl = status;
}

function stageSetScale(value: number): void {
  const next = Number.isFinite(value)
    ? Math.min(AVATAR_SCALE_MAX, Math.max(AVATAR_SCALE_MIN, Math.round(value * 100) / 100))
    : 1;
  document.documentElement.style.setProperty("--avatar-scale", String(next));
  if (next === stageScale) {
    return;
  }
  stageScale = next;
  stageWidth = Math.round(STAGE_W * next);
  stageHeight = Math.round(STAGE_H * next);
  stageEstimateCrop();
  stageInvalidateMask();
  if (stageApp) {
    stageApp.renderer.resize(stageWidth, stageHeight);
  }
  if (stageModel && stageManifest && stageLive() && stageRig) {
    stageRig.resize({
      width: stageWidth,
      height: stageHeight,
      baseScale: stageBaseScale(stageModel)
    });
  }
}

function stageFramingMode(): Live2dFramingMode {
  if (stageFraming !== "auto") {
    return stageFraming;
  }
  return "half";
}

/** 半身/特写时模型底部被画布切断，用渐变遮罩柔化边缘。 */
function stageUpdateFeather(): void {
  const view = stageApp?.view;
  if (!view) {
    return;
  }
  const feather = stageFramingMode() !== "full";
  if (feather === stageFeather) {
    return;
  }
  stageFeather = feather;
  const value = feather ? "linear-gradient(to bottom, #000 82%, rgba(0, 0, 0, 0) 99%)" : "";
  view.style.setProperty("mask-image", value);
  view.style.setProperty("-webkit-mask-image", value);
}

function stageSetFraming(mode: Live2dFramingSetting): void {
  stageFraming = mode === "full" || mode === "half" ? mode : "auto";
  stageRig?.setFraming(stageFraming);
  stageInvalidateMask();
  stageEstimateCrop();
  stageUpdateFeather();
}

function stageSetAppearances(names: readonly string[]): void {
  stageRig?.setAppearances(names);
}

interface StageSettingsApi {
  getSettings?: () => Promise<{
    appearance?: { live2dAppearance?: Record<string, string[]> };
  }>;
}

/** 常驻外观存在设置里，按当前模型目录取；切模型或设置变化时重读。 */
async function stageSyncAppearance(manifest: StageManifest): Promise<void> {
  const api = (window as unknown as { hoshi?: StageSettingsApi }).hoshi;
  const settings = await api?.getSettings?.().catch(() => null);
  if (stageManifest !== manifest || !stageRig) {
    return;
  }
  const names = settings?.appearance?.live2dAppearance?.[manifest.id] ?? [];
  stageRig.setAppearances(names);
}

function stageReloadAppearance(): void {
  if (stageManifest && stageLive()) {
    void stageSyncAppearance(stageManifest);
  }
}

function stageSetAuto(next: Partial<Live2dAutoToggles>): void {
  stageAuto = {
    head: next.head ?? stageAuto.head,
    body: next.body ?? stageAuto.body,
    blink: next.blink ?? stageAuto.blink,
    pose: next.pose ?? stageAuto.pose,
    variety: next.variety ?? stageAuto.variety,
    sound: next.sound ?? stageAuto.sound,
    presets: next.presets
  };
  stageRig?.setAuto(stageAuto);
  const pixi = stagePixi();
  if (pixi?.live2d?.config) {
    pixi.live2d.config.sound = stageAuto.sound;
  }
}

function stageSetSprite(): void {
  stageRequest(STAGE_SPRITE, null);
}

function stageKey(manifest: StageManifest): string {
  return `live2d:${manifest.id}#${manifest.mode}`;
}

function stageSetModel(manifest: StageManifest): void {
  stageRequest(stageKey(manifest), manifest);
}

function stageFail(message: string): void {
  stageSetNote(message);
}

function stageLive(): boolean {
  return stageDesired.manifest !== null && stageDesired.key !== STAGE_SPRITE;
}

function stageSetEmotion(emotion: string): void {
  stageEmotion = emotion;
  if (!stageModel || stageDesired.key !== stageAppliedKey) {
    return;
  }
  stageRig?.setEmotion(emotion);
}

function stageSetState(state: Live2dDriverState): void {
  stageState = state;
  if (!stageModel || stageDesired.key !== stageAppliedKey) {
    return;
  }
  stageInvalidateMask();
  stageRig?.setState(state);
  stageUpdateFeather();
}

function stageAttention(): void {
  if (!stageModel || !stageLive()) {
    return;
  }
  stageRig?.attention();
}

function stageCapabilities(): StageManifest["capabilities"] | null {
  const manifest = stageManifest;
  const model = stageModel;
  if (!manifest || !model) {
    return manifest?.capabilities ?? null;
  }
  const base = manifest.capabilities;
  return {
    expressions: base?.expressions ?? Object.keys(manifest.expressions),
    motionGroups: base?.motionGroups ?? [],
    hitAreas: base?.hitAreas ?? [],
    lipSyncIds: base?.lipSyncIds ?? manifest.lipSyncIds,
    toggleIds: base?.toggleIds ?? manifest.toggleIds ?? [],
    hasPhysics: base?.hasPhysics ?? false,
    hasPose: base?.hasPose ?? false
  };
}

function stageFeedPcm(samples: Float32Array, sampleRate: number, startEpochMs: number): void {
  if (!stageLive()) {
    return;
  }
  const now = Date.now();
  stageMouthQueue = stageMouthQueue.filter((item) => item.endMs > now);
  const next = stageMouthWindows(samples, sampleRate, startEpochMs);
  if (next.length > 0) {
    stageMouthQueue.push(...next);
  }
}

function stageMouthStop(): void {
  stageMouthQueue = [];
  stageMouthValue = 0;
}

function stageLook(x: number, y: number): void {
  const model = stageModel;
  if (!model || !stageLive()) {
    return;
  }
  if (stageRig) {
    const w = Math.max(1, stageWidth);
    const h = Math.max(1, stageHeight);
    stageRig.look((x - w / 2) / w, (h / 2 - y) / h);
    return;
  }
  model.focus(x, y, true);
}

function stageApplyPreset(channel: "face" | "pose" | "motion", name: string): void {
  if (!stageModel || !stageLive() || !name) {
    return;
  }
  stageRig?.applyPreset(channel, name);
}

function stageSetGesture(gesture: Live2dGesture): void {
  if (!stageModel || !stageLive()) {
    return;
  }
  stageRig?.setGesture(gesture);
}

function stageTap(): void {
  if (!stageModel || !stageLive()) {
    return;
  }
  stageRig?.tap();
}

function stageHit(x: number, y: number): boolean {
  if (!stageModel || !stageLive()) {
    return false;
  }
  return stageRig?.hit(x, y) ?? false;
}

/** 是否点在模型本体上（透明区域和画布空白都不算）。 */
function stageRegionHit(x: number, y: number): boolean {
  if (!stageLive()) {
    return stageSpriteMaskSample(x, y) ?? true;
  }
  return stageMaskSample(x, y) ?? true;
}
