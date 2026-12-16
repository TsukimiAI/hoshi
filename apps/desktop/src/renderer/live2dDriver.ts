type Live2dDriverState = "idle" | "listening" | "thinking" | "working" | "speaking" | "error";
type Live2dFramingMode = "full" | "half" | "close";
type Live2dFramingSetting = "auto" | "full" | "half";

type Live2dPresetKind = "face" | "pose" | "motion";
type Live2dPresetSource = "emotion" | "gesture" | "idlePose";

interface Live2dPresetInfo {
  id: string;
  label: string;
  kind: Live2dPresetKind;
  target: string;
  source: Live2dPresetSource;
  trigger: string;
  usable: boolean;
  reason?: string;
  defaultEnabled: boolean;
}

interface Live2dAutoToggles {
  head: boolean;
  body: boolean;
  blink: boolean;
  pose: boolean;
  variety: boolean;
  sound: boolean;
  presets?: Record<string, boolean>;
}

interface Live2dDriverParamCore {
  getParameterIndex(id: string): number;
  getParameterMinimumValue(index: number): number;
  getParameterMaximumValue(index: number): number;
  getParameterDefaultValue(index: number): number;
  getParameterValueById(id: string): number;
  setParameterValueById(id: string, value: number, weight?: number): void;
  addParameterValueById(id: string, value: number, weight?: number): void;
  multiplyParameterValueById(id: string, value: number, weight?: number): void;
  getDrawableMaskCounts(): ArrayLike<number>;
  getDrawableMasks(): ArrayLike<number>;
  _parameterIds?: unknown[];
}

interface Live2dDriverModel {
  x: number;
  y: number;
  anchor: { set(x: number, y: number): void };
  scale: { set(n: number): void };
  hitTest(x: number, y: number): string[];
  motion(group: string, index?: number, priority?: number): Promise<boolean>;
  expression(id: string): Promise<boolean>;
  internalModel: {
    originalWidth?: number;
    originalHeight?: number;
    eyeBlink?: unknown;
    coreModel: Live2dDriverParamCore;
    renderer: {
      gl?: unknown;
      initialize(model: unknown, maskBufferCount?: number): void;
      _clippingManager?: { release?: () => void };
    };
    on(event: string, cb: () => void): void;
    motionManager: {
      definitions?: Record<string, unknown>;
      stopAllMotions?: () => void;
      expressionManager?: { resetExpression(): void };
      on(event: string, cb: () => void): void;
    };
  };
}

interface Live2dDriverManifest {
  expressions: Record<string, string>;
  bindings: {
    emotions: Record<string, string>;
    motions: Record<string, string>;
    idleGroup: string;
    tapGroup: string;
  };
  toggleIds?: string[];
  defaults?: Record<string, number>;
  focus?: {
    angleX: string;
    angleY: string;
    angleZ: string;
    eyeX: string;
    eyeY: string;
    bodyX: string;
  };
  lipSyncIds: string[];
  presets?: Live2dPresetInfo[];
}

interface Live2dDriverContext {
  model: Live2dDriverModel;
  manifest: Live2dDriverManifest;
  core: Live2dDriverParamCore;
  /** 舞台尺寸与 fit 后的基础缩放，半身构图以此为基准 */
  stage: { width: number; height: number; baseScale: number };
  hasParam(id: string): boolean;
  addParam(id: string, delta: number): void;
  motion(group: string, priority?: number, source?: "emotion" | "gesture" | "preset" | "tap" | "variety" | "idle"): void;
  expression(name: string): void;
  stopMotions(source?: "emotion" | "gesture" | "preset" | "tap" | "variety" | "idle"): void;
  resetExpression(): void;
  restoreToggles(): void;
  applyDefaults(): void;
  framing(mode: Live2dFramingMode): void;
  auto: Live2dAutoToggles;
}

interface Live2dDriver {
  configure(ctx: Live2dDriverContext): void;
  setState(state: Live2dDriverState): void;
  emotion(emotion: string): void;
  /** 仅触发注意力曲线，不额外播放动作 */
  attention(): void;
  /** 光标跟随，x/y 为舞台归一化坐标（-1..1，向上为正） */
  look(x: number, y: number): void;
  tap(): void;
  hit(name: string): boolean;
  /** 每帧在口型写入之后、moc 计算之前调用 */
  beforeUpdate(now: number, delta: number): void;
  setAuto(toggles: Live2dAutoToggles): void;
  refreshExpression(): void;
  setFraming(mode: Live2dFramingSetting): void;
  setStage(stage: { width: number; height: number; baseScale: number }): void;
  setPaused(paused: boolean): void;
  isFramingSettled(): boolean;
  dispose(): void;
}

interface Live2dFramingBase {
  scale: number;
  width: number;
  height: number;
}

interface Live2dFramingTransform {
  scale: number;
  x: number;
  y: number;
}

const HALF_SCALE = 1.45;
const HALF_OFFSET = 0.62;
const CLOSE_SCALE = 1.78;
const CLOSE_OFFSET = 0.8;

function clampParam(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

/** 半身构图围绕底部中点放大并下移，露出头肩；全身还原到 fit 结果。 */
function framingTransform(mode: Live2dFramingMode, base: Live2dFramingBase): Live2dFramingTransform {
  if (mode === "close") {
    return {
      scale: base.scale * CLOSE_SCALE,
      x: base.width / 2,
      y: base.height * (1 + CLOSE_OFFSET)
    };
  }
  if (mode === "half") {
    return {
      scale: base.scale * HALF_SCALE,
      x: base.width / 2,
      y: base.height * (1 + HALF_OFFSET)
    };
  }
  return { scale: base.scale, x: base.width / 2, y: base.height };
}

function addClamped(core: Live2dDriverParamCore, id: string, delta: number): void {
  const index = core.getParameterIndex(id);
  if (!(index >= 0)) {
    return;
  }
  const current = core.getParameterValueById(id);
  const next = clampParam(
    current + delta,
    core.getParameterMinimumValue(index),
    core.getParameterMaximumValue(index)
  );
  core.setParameterValueById(id, next);
}

/** 把表情/动作改写过的开关参数复位到 moc 默认值，避免关掉默认部件。 */
function restoreToggles(core: Live2dDriverParamCore, ids: readonly string[]): void {
  for (const id of ids) {
    const index = core.getParameterIndex(id);
    if (!(index >= 0)) {
      continue;
    }
    const fallback = core.getParameterDefaultValue(index);
    if (!Number.isFinite(fallback)) {
      continue;
    }
    if (Math.abs(core.getParameterValueById(id) - fallback) > 1e-4) {
      core.setParameterValueById(id, fallback);
    }
  }
}

function applyDefaults(core: Live2dDriverParamCore, values: Record<string, number> | undefined): void {
  if (!values) {
    return;
  }
  for (const [id, value] of Object.entries(values)) {
    if (!Number.isFinite(value) || core.getParameterIndex(id) < 0) {
      continue;
    }
    core.setParameterValueById(id, value);
  }
}

interface Live2dMaskCore extends Live2dDriverParamCore {
  getDrawableMaskCounts(): ArrayLike<number>;
  getDrawableMasks(): ArrayLike<number>;
}

interface Live2dMaskModel {
  internalModel: {
    coreModel: Live2dMaskCore;
    renderer: {
      gl?: unknown;
      initialize(model: unknown, maskBufferCount?: number): void;
      _clippingManager?: { release?: () => void };
    };
  };
}

/**
 * 裁剪上下文是「去重后的遮罩集合」，不是单个 drawable 的层数：
 * 1 张 mask 纹理最多放 36 个上下文，多张时每张 32 个。
 */
function maskContexts(core: Live2dMaskCore): number {
  const counts = core.getDrawableMaskCounts();
  const masks = core.getDrawableMasks() as unknown as Array<ArrayLike<number>>;
  const seen = new Set<string>();
  for (let i = 0; i < counts.length; i += 1) {
    const count = counts[i] ?? 0;
    if (count <= 0) {
      continue;
    }
    const ids: number[] = [];
    const list = masks[i];
    for (let j = 0; j < count; j += 1) {
      ids.push(list?.[j] ?? 0);
    }
    ids.sort((a, b) => a - b);
    seen.add(ids.join(","));
  }
  return seen.size;
}

function ensureMaskCapacity(model: Live2dMaskModel): { contexts: number; textures: number } {
  const core = model.internalModel.coreModel;
  const renderer = model.internalModel.renderer;
  const contexts = maskContexts(core);
  if (contexts <= 36) {
    return { contexts, textures: 1 };
  }
  const textures = Math.min(4, Math.ceil(contexts / 32));
  const previous = renderer._clippingManager;
  if (previous && renderer.gl && previous.release) {
    previous.release();
  }
  renderer.initialize(core, textures);
  return { contexts, textures };
}

const live2dDriverFactories = new Map<"emotion" | "vts", () => Live2dDriver>();

/** 与 shared 的 EMOTION_NEIGHBORS 对齐：模型没有该表情时用最接近的已有表情。 */
const EMOTION_NEIGHBORS: Record<string, readonly string[]> = {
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

function pickDriverEmotion(emotion: string, available: readonly string[]): string {
  const set = new Set(available);
  if (set.has(emotion)) {
    return emotion;
  }
  for (const next of EMOTION_NEIGHBORS[emotion] ?? []) {
    if (set.has(next)) {
      return next;
    }
  }
  if (set.has("normal")) {
    return "normal";
  }
  return available[0] ?? emotion;
}

function registerLive2dDriver(mode: "emotion" | "vts", create: () => Live2dDriver): void {
  live2dDriverFactories.set(mode, create);
}

function createLive2dDriver(mode: "emotion" | "vts"): Live2dDriver | null {
  const factory = live2dDriverFactories.get(mode) ?? live2dDriverFactories.get("emotion");
  return factory ? factory() : null;
}

(globalThis as unknown as {
  hoshiLive2dDriver: {
    registerLive2dDriver: typeof registerLive2dDriver;
    createLive2dDriver: typeof createLive2dDriver;
    clampParam: typeof clampParam;
    framingTransform: typeof framingTransform;
    pickDriverEmotion: typeof pickDriverEmotion;
    addClamped: typeof addClamped;
    restoreToggles: typeof restoreToggles;
    applyDefaults: typeof applyDefaults;
    ensureMaskCapacity: typeof ensureMaskCapacity;
  };
}).hoshiLive2dDriver = {
  registerLive2dDriver,
  createLive2dDriver,
  clampParam,
  framingTransform,
  pickDriverEmotion,
  addClamped,
  restoreToggles,
  applyDefaults,
  ensureMaskCapacity
};
