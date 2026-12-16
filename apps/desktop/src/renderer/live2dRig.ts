interface Live2dRigStage {
  width: number;
  height: number;
  baseScale: number;
}

interface Live2dRigMotionGroupInfo {
  name: string;
  count: number;
  sound: boolean;
  loop?: boolean;
  hasLoop?: boolean;
}

interface Live2dRigManifest {
  id: string;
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
  focus?: {
    angleX: string;
    angleY: string;
    angleZ: string;
    eyeX: string;
    eyeY: string;
    bodyX: string;
  };
  lipSyncIds: readonly string[];
  capabilities?: {
    expressions: string[];
    motionGroups: Live2dRigMotionGroupInfo[];
    hitAreas: string[];
    lipSyncIds: string[];
    toggleIds: string[];
    hasPhysics: boolean;
    hasPose: boolean;
  };
  presets?: Live2dPresetInfo[];
  varietyGroups?: string[];
}

interface Live2dRigMotionManager {
  definitions?: Record<string, unknown>;
  motionGroups?: Record<string, Array<{ setIsLoop?(loop: boolean): void } | null>>;
  loadMotion?: (group: string, index: number) => Promise<{ setIsLoop?(loop: boolean): void } | null | undefined>;
  stopAllMotions?: () => void;
  expressionManager?: { resetExpression(): void };
  groups?: { idle?: string };
  state?: { currentGroup?: string; currentPriority?: number };
  on(event: string, cb: () => void): void;
}

interface Live2dRigModel {
  width: number;
  height: number;
  x: number;
  y: number;
  anchor: { set(x: number, y: number): void };
  scale: { set(n: number): void };
  focus?(x: number, y: number, instant?: boolean): void;
  hitTest(x: number, y: number): string[];
  motion(group: string, index?: number, priority?: number): Promise<boolean>;
  expression(id: string): Promise<boolean>;
  internalModel: {
    originalWidth?: number;
    originalHeight?: number;
    pose?: unknown;
    coreModel: Live2dDriverParamCore & Live2dPoseCore;
    renderer: {
      gl?: unknown;
      initialize(model: unknown, maskBufferCount?: number): void;
      _clippingManager?: { release?: () => void };
    };
    on(event: string, cb: () => void): void;
    motionManager: Live2dRigMotionManager;
  };
  destroy(): void;
}

interface Live2dRigOptions {
  model: Live2dRigModel;
  manifest: Live2dRigManifest;
  stage: Live2dRigStage;
  state?: Live2dDriverState;
  emotion?: string;
  auto: Live2dAutoToggles;
  framing?: Live2dFramingSetting;
  mouth?: (core: Live2dDriverParamCore, ids: readonly string[]) => void;
}

type Live2dRigMotionSource = "idle" | "variety" | "emotion" | "gesture" | "preset" | "tap";

interface Live2dRig {
  setState(state: Live2dDriverState): void;
  setEmotion(emotion: string): void;
  setGesture(gesture: string): void;
  look(x: number, y: number): void;
  attention(): void;
  tap(): void;
  hit(x: number, y: number): boolean;
  setAuto(toggles: Partial<Live2dAutoToggles>): void;
  applyPreset(kind: "face" | "pose" | "motion", name: string): void;
  setAppearances(names: readonly string[]): void;
  setFraming(setting: Live2dFramingSetting): void;
  resize(stage: Live2dRigStage): void;
  enterIsolation(): void;
  previewFace(name: string): void;
  previewPose(name: string): void;
  previewMotion(group: string): void;
  previewHit(group: string): void;
  setPreviewFraming(mode: "full" | "half"): void;
  exitIsolation(): void;
  isIsolation(): boolean;
  isSettled(): boolean;
  beforeUpdate(now: number, delta?: number): void;
  dispose(): void;
}

interface Live2dRigFrameTarget {
  frame(): void;
  afterMotion(): void;
  motionFinish(): void;
}

interface Live2dRigBinding {
  target: Live2dRigFrameTarget | null;
  installed: boolean;
}

const live2dRigBindings = new WeakMap<object, Live2dRigBinding>();

function rigLayerLib(): {
  parseExpressionJson(value: unknown): Live2dParsedExpression | null;
  createExpressionLayer(): Live2dExpressionLayer;
  applyLoopMotions(
    motionManager:
      | {
          motionGroups?: Record<string, Array<{ setIsLoop?(loop: boolean): void } | null>>;
          loadMotion?: (group: string, index: number) => Promise<{ setIsLoop?(loop: boolean): void } | null | undefined>;
        }
      | null
      | undefined,
    loopGroups: readonly string[]
  ): void;
} | null {
  return (
    globalThis as unknown as {
      hoshiLive2dLayer?: {
        parseExpressionJson(value: unknown): Live2dParsedExpression | null;
        createExpressionLayer(): Live2dExpressionLayer;
        applyLoopMotions(
          motionManager:
            | {
                motionGroups?: Record<string, Array<{ setIsLoop?(loop: boolean): void } | null>>;
                loadMotion?: (group: string, index: number) => Promise<{ setIsLoop?(loop: boolean): void } | null | undefined>;
              }
            | null
            | undefined,
          loopGroups: readonly string[]
        ): void;
      };
    }
  ).hoshiLive2dLayer ?? null;
}

function rigPoseLib(): {
  parsePoseJson(value: unknown): { groups: Live2dPosePart[][]; fade: number } | null;
  createPoseController(groups: readonly Live2dPosePart[][], fadeSeconds: number): Live2dPoseController;
} | null {
  return (
    globalThis as unknown as {
      hoshiLive2dPose?: {
        parsePoseJson(value: unknown): { groups: Live2dPosePart[][]; fade: number } | null;
        createPoseController(groups: readonly Live2dPosePart[][], fadeSeconds: number): Live2dPoseController;
      };
    }
  ).hoshiLive2dPose ?? null;
}

function rigDriverLib(): {
  createLive2dDriver(mode: "emotion" | "vts"): Live2dDriver | null;
  addClamped(core: Live2dDriverParamCore, id: string, delta: number): void;
  restoreToggles(core: Live2dDriverParamCore, ids: readonly string[]): void;
  applyDefaults(core: Live2dDriverParamCore, values: Record<string, number> | undefined): void;
} {
  return (
    globalThis as unknown as {
      hoshiLive2dDriver: {
        createLive2dDriver(mode: "emotion" | "vts"): Live2dDriver | null;
        addClamped(core: Live2dDriverParamCore, id: string, delta: number): void;
        restoreToggles(core: Live2dDriverParamCore, ids: readonly string[]): void;
        applyDefaults(core: Live2dDriverParamCore, values: Record<string, number> | undefined): void;
      };
    }
  ).hoshiLive2dDriver;
}

function rigReadJson(url: string, done: (json: unknown) => void): void {
  void fetch(url)
    .then((response) => (response.ok ? (response.json() as Promise<unknown>) : null))
    .then((json) => done(json))
    .catch(() => done(null));
}

function createLive2dRig(options: Live2dRigOptions): Live2dRig {
  const model = options.model;
  const manifest = options.manifest;
  const internal = model.internalModel;
  const core = internal.coreModel;
  const manager = internal.motionManager;
  const layerLib = rigLayerLib();
  const driverLib = rigDriverLib();
  let disposed = false;
  let isolation = false;
  let isolationFraming: "full" | "half" | "" = "";
  let stage: Live2dRigStage = { ...options.stage };
  let currentState: Live2dDriverState = options.state ?? "idle";
  let currentEmotion = options.emotion ?? "normal";
  let baseFraming: Live2dFramingSetting = options.framing ?? "auto";
  let auto: Live2dAutoToggles = {
    head: options.auto.head,
    body: options.auto.body,
    blink: options.auto.blink,
    pose: options.auto.pose,
    variety: options.auto.variety,
    sound: options.auto.sound,
    presets: options.auto.presets ? { ...options.auto.presets } : undefined
  };
  let driver: Live2dDriver | null = null;
  let driverCtx: Live2dDriverContext | null = null;
  let poseRig: Live2dPoseController | null = null;

  const appearanceLayer = layerLib ? layerLib.createExpressionLayer() : null;
  const faceLayer = layerLib ? layerLib.createExpressionLayer() : null;
  const poseLayer = layerLib ? layerLib.createExpressionLayer() : null;
  const gestureLayer = layerLib ? layerLib.createExpressionLayer() : null;

  let appearanceNames: string[] = [];
  let faceName = "";
  let faceSource: "" | "emotion" | "manual" = "";
  let poseName = "";
  let poseSource: "" | "idlePose" | "manual" = "";
  let gestureName = "";
  let gestureSource: "" | "gesture" | "manual" = "";

  const expressionCache = new Map<string, Live2dParsedExpression | null>();
  const expressionWaiters = new Map<string, Array<() => void>>();

  let varietyTimer: number | null = null;
  let poseTimer: number | null = null;
  let gestureTimer: number | null = null;
  let poseReadyAt = performance.now() + 8000 + Math.random() * 7000;
  let lastFrameAt = 0;

  let motionSource: Live2dRigMotionSource | "" = "";
  let motionGroup = "";
  let motionPresetId = "";

  const idleGroup = (): string => manifest.bindings.idleGroup || "Idle";

  const hasGroup = (group: string): boolean => {
    if (!group) {
      return false;
    }
    const definitions = manager.definitions ?? {};
    return group in definitions;
  };

  const syncIdleGroup = (): void => {
    if (!manager.groups) {
      manager.groups = {};
    }
    manager.groups.idle = isolation ? "" : idleGroup();
  };

  const syncSound = (): void => {
    const pixi = (
      window as unknown as { PIXI?: { live2d?: { config?: { sound?: boolean } } } }
    ).PIXI;
    if (pixi?.live2d?.config) {
      pixi.live2d.config.sound = auto.sound;
    }
  };

  const presetEnabled = (toggles: Live2dAutoToggles, preset: Live2dPresetInfo): boolean =>
    preset.usable && (toggles.presets?.[preset.id] ?? preset.defaultEnabled);

  const clearMotionTracking = (): void => {
    motionSource = "";
    motionGroup = "";
    motionPresetId = "";
  };

  const rawPlayMotion = (
    group: string,
    priority: number,
    source: Live2dRigMotionSource,
    presetId = ""
  ): boolean => {
    if (disposed || !hasGroup(group)) {
      return false;
    }
    const state = manager.state;
    const currentPriority = state?.currentPriority ?? 0;
    if (priority === 1 && currentPriority !== 0) {
      return false;
    }
    if (priority > 1 && priority < 3 && priority <= currentPriority) {
      return false;
    }
    const effectiveSource =
      source === "idle" || (priority === 1 && group === idleGroup()) ? "idle" : source;
    motionSource = effectiveSource;
    motionGroup = group;
    motionPresetId = presetId;
    try {
      void model.motion(group, undefined, priority).catch(() => {});
    } catch {
      return false;
    }
    return true;
  };

  const playIdle = (): void => {
    if (disposed || isolation) {
      return;
    }
    const idle = idleGroup();
    if (!hasGroup(idle)) {
      clearMotionTracking();
      return;
    }
    rawPlayMotion(idle, 1, "idle");
  };

  const stopMotionAndIdle = (group: string): void => {
    const current = manager.state?.currentGroup;
    if (current && group && current !== group) {
      return;
    }
    manager.stopAllMotions?.();
    clearMotionTracking();
    if (!isolation) {
      playIdle();
    }
  };

  const applyLoopGroups = (): void => {
    const loopGroups = (manifest.capabilities?.motionGroups ?? [])
      .filter((group) => group.loop)
      .map((group) => group.name);
    if (loopGroups.length > 0) {
      layerLib?.applyLoopMotions(manager, loopGroups);
    }
  };

  const expressionUrl = (name: string): string => manifest.expressionUrls?.[name] ?? "";

  const fetchExpression = (name: string, onDone: () => void): void => {
    if (expressionCache.has(name)) {
      onDone();
      return;
    }
    const waiters = expressionWaiters.get(name);
    if (waiters) {
      waiters.push(onDone);
      return;
    }
    const inline = manifest.expressionData?.[name];
    const parse = (value: unknown): void => {
      expressionCache.set(name, layerLib ? layerLib.parseExpressionJson(value) : null);
      const pending = expressionWaiters.get(name) ?? [];
      expressionWaiters.delete(name);
      for (const callback of pending) {
        callback();
      }
    };
    if (inline !== undefined) {
      parse(inline);
      onDone();
      return;
    }
    const url = expressionUrl(name);
    if (!url) {
      parse(null);
      onDone();
      return;
    }
    expressionWaiters.set(name, [onDone]);
    rigReadJson(url, (json) => {
      parse(json);
    });
  };

  const applyFace = (name: string, source: "emotion" | "manual"): void => {
    if (!name || disposed || !faceLayer) {
      releaseFace(source);
      return;
    }
    const parsed = expressionCache.get(name);
    if (parsed === undefined) {
      faceName = name;
      faceSource = source;
      fetchExpression(name, () => {
        if (!disposed && faceName === name && faceSource === source) {
          applyFace(name, source);
        }
      });
      return;
    }
    if (!parsed) {
      return;
    }
    faceName = name;
    faceSource = source;
    faceLayer.play(name, parsed);
  };

  const releaseFace = (source?: "emotion" | "manual"): void => {
    if (source) {
      if (!faceSource || faceSource !== source) {
        return;
      }
    }
    faceName = "";
    faceSource = "";
    faceLayer?.release();
  };

  const resetFaceForDriver = (): void => {
    if (faceSource === "manual") {
      return;
    }
    faceName = "";
    faceSource = "";
    faceLayer?.release();
  };

  const clearPoseTimer = (): void => {
    if (poseTimer !== null) {
      window.clearTimeout(poseTimer);
      poseTimer = null;
    }
  };

  const releasePose = (source?: "idlePose" | "manual"): void => {
    if (source) {
      if (!poseSource || poseSource !== source) {
        return;
      }
    }
    poseName = "";
    poseSource = "";
    clearPoseTimer();
    poseLayer?.release();
  };

  const applyPose = (name: string, source: "idlePose" | "manual", holdMs: number): void => {
    if (!name || disposed || !poseLayer) {
      releasePose(source);
      return;
    }
    clearPoseTimer();
    const parsed = expressionCache.get(name);
    if (parsed === undefined) {
      poseName = name;
      poseSource = source;
      fetchExpression(name, () => {
        if (!disposed && poseName === name && poseSource === source) {
          applyPose(name, source, holdMs);
        }
      });
      return;
    }
    if (!parsed) {
      return;
    }
    poseName = name;
    poseSource = source;
    poseLayer.play(name, parsed);
    if (holdMs > 0) {
      poseTimer = window.setTimeout(() => {
        poseTimer = null;
        if (!disposed && poseName === name && poseSource === source) {
          releasePose();
        }
      }, holdMs);
    }
  };

  const clearGestureTimer = (): void => {
    if (gestureTimer !== null) {
      window.clearTimeout(gestureTimer);
      gestureTimer = null;
    }
  };

  const releaseGesture = (source?: "gesture" | "manual"): void => {
    if (source) {
      if (!gestureSource || gestureSource !== source) {
        return;
      }
    }
    gestureName = "";
    gestureSource = "";
    clearGestureTimer();
    gestureLayer?.release();
  };

  const applyGesture = (name: string, source: "gesture" | "manual", holdMs = 8000): void => {
    if (!name || disposed || !gestureLayer) {
      releaseGesture(source);
      return;
    }
    clearGestureTimer();
    const parsed = expressionCache.get(name);
    if (parsed === undefined) {
      gestureName = name;
      gestureSource = source;
      fetchExpression(name, () => {
        if (!disposed && gestureName === name && gestureSource === source) {
          applyGesture(name, source, holdMs);
        }
      });
      return;
    }
    if (!parsed) {
      return;
    }
    gestureName = name;
    gestureSource = source;
    gestureLayer.play(name, parsed);
    if (holdMs > 0) {
      gestureTimer = window.setTimeout(() => {
        gestureTimer = null;
        if (!disposed && gestureName === name && gestureSource === source) {
          releaseGesture();
        }
      }, holdMs);
    }
  };

  const applyAppearances = (): void => {
    if (disposed || !appearanceLayer) {
      return;
    }
    const items: Array<{ name: string; parsed: Live2dParsedExpression }> = [];
    const pending: string[] = [];
    for (const name of appearanceNames) {
      const parsed = expressionCache.get(name);
      if (parsed === undefined) {
        pending.push(name);
      } else if (parsed) {
        items.push({ name, parsed });
      }
    }
    appearanceLayer.setConstant(items);
    for (const name of pending) {
      fetchExpression(name, () => {
        if (!disposed && appearanceNames.includes(name)) {
          applyAppearances();
        }
      });
    }
  };

  const poseCandidates = (): string[] =>
    (manifest.layers?.pose ?? []).filter((name) => {
      const preset = manifest.presets?.find(
        (item) => item.kind === "pose" && item.source === "idlePose" && item.target === name
      );
      return !preset || presetEnabled(auto, preset);
    });

  const maybePose = (): void => {
    if (disposed || isolation || !auto.pose || currentState !== "idle") {
      return;
    }
    const now = performance.now();
    if (now < poseReadyAt) {
      return;
    }
    const candidates = poseCandidates();
    if (candidates.length === 0) {
      return;
    }
    poseReadyAt = now + 8000 + Math.random() * 7000;
    const name = candidates[Math.floor(Math.random() * candidates.length)]!;
    applyPose(name, "idlePose", 6000 + Math.random() * 6000);
  };

  const varietyCandidates = (): string[] => {
    const groups = manifest.capabilities?.motionGroups ?? [];
    const byName = new Map(groups.map((group) => [group.name, group]));
    if (manifest.varietyGroups !== undefined) {
      return manifest.varietyGroups.filter((name) => byName.has(name));
    }
    const skip = new Set<string>();
    if (manifest.bindings.idleGroup) {
      skip.add(manifest.bindings.idleGroup);
    }
    if (manifest.bindings.tapGroup) {
      skip.add(manifest.bindings.tapGroup);
    }
    for (const area of manifest.capabilities?.hitAreas ?? []) {
      skip.add(area);
    }
    for (const target of Object.values(manifest.bindings.emotions ?? {})) {
      skip.add(target);
    }
    for (const target of Object.values(manifest.bindings.motions ?? {})) {
      skip.add(target);
    }
    for (const preset of manifest.presets ?? []) {
      if (
        preset.usable &&
        preset.kind === "motion" &&
        (preset.source === "gesture" || preset.source === "emotion") &&
        preset.target
      ) {
        skip.add(preset.target);
      }
    }
    return groups
      .map((group) => group.name)
      .filter(
        (name) =>
          name.length > 0 &&
          !skip.has(name) &&
          byName.get(name)?.loop !== true &&
          byName.get(name)?.hasLoop !== true
      );
  };

  const clearVarietyTimer = (): void => {
    if (varietyTimer !== null) {
      window.clearTimeout(varietyTimer);
      varietyTimer = null;
    }
  };

  const scheduleVariety = (): void => {
    clearVarietyTimer();
    if (disposed || isolation || !auto.variety || currentState !== "idle") {
      return;
    }
    if (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true) {
      return;
    }
    if (varietyCandidates().length === 0) {
      return;
    }
    const tick = (): void => {
      if (disposed || isolation || !auto.variety || currentState !== "idle") {
        varietyTimer = null;
        return;
      }
      const candidates = varietyCandidates();
      if (candidates.length > 0) {
        const group = candidates[Math.floor(Math.random() * candidates.length)]!;
        rawPlayMotion(group, 2, "variety");
      }
      varietyTimer = window.setTimeout(tick, 25000 + Math.random() * 35000);
    };
    varietyTimer = window.setTimeout(tick, 15000 + Math.random() * 20000);
  };

  const stopVarietyMotion = (): void => {
    if (motionSource === "variety") {
      stopMotionAndIdle(motionGroup);
    }
  };

  const revokePreset = (preset: Live2dPresetInfo): void => {
    if (preset.kind === "face") {
      if (preset.source === "emotion" && faceSource === "emotion" && faceName === preset.target) {
        releaseFace("emotion");
      }
      if (preset.source === "gesture" && gestureSource === "gesture" && gestureName === preset.target) {
        releaseGesture("gesture");
      }
      return;
    }
    if (preset.kind === "pose") {
      if (preset.source === "idlePose" && poseSource === "idlePose" && poseName === preset.target) {
        releasePose("idlePose");
      }
      if (preset.source === "gesture" && gestureSource === "gesture" && gestureName === preset.target) {
        releaseGesture("gesture");
      }
      return;
    }
    if (preset.source === "gesture") {
      if (motionSource === "gesture" && motionPresetId === preset.id) {
        stopMotionAndIdle(motionGroup);
      }
    } else if (preset.source === "emotion") {
      if (motionSource === "emotion" && motionGroup === preset.target) {
        stopMotionAndIdle(motionGroup);
      }
    }
  };

  const applyAuto = (next: Partial<Live2dAutoToggles>): void => {
    const prev = auto;
    auto = {
      head: next.head ?? prev.head,
      body: next.body ?? prev.body,
      blink: next.blink ?? prev.blink,
      pose: next.pose ?? prev.pose,
      variety: next.variety ?? prev.variety,
      sound: next.sound ?? prev.sound,
      presets: next.presets ? { ...next.presets } : undefined
    };
    syncSound();
    if (disposed || isolation) {
      return;
    }
    for (const preset of manifest.presets ?? []) {
      if (presetEnabled(prev, preset) && !presetEnabled(auto, preset)) {
        revokePreset(preset);
      }
    }
    if (prev.pose && !auto.pose) {
      if (poseSource === "idlePose") {
        releasePose("idlePose");
      }
      poseReadyAt = 0;
    } else if (!prev.pose && auto.pose) {
      poseReadyAt = performance.now() + 8000 + Math.random() * 7000;
      maybePose();
    }
    if (prev.variety && !auto.variety) {
      clearVarietyTimer();
      stopVarietyMotion();
    } else if (!prev.variety && auto.variety) {
      scheduleVariety();
    }
    driver?.setAuto(auto);
  };

  const onMotionFinish = (): void => {
    if (disposed) {
      return;
    }
    if (isolation) {
      clearMotionTracking();
      return;
    }
    if (motionSource && motionSource !== "idle") {
      motionSource = "idle";
      motionGroup = idleGroup();
      motionPresetId = "";
    }
    if (!manager.groups) {
      playIdle();
    }
    maybePose();
  };

  const enterIsolation = (): void => {
    if (disposed || isolation) {
      return;
    }
    isolation = true;
    clearVarietyTimer();
    clearPoseTimer();
    clearGestureTimer();
    faceName = "";
    faceSource = "";
    faceLayer?.clear();
    poseName = "";
    poseSource = "";
    poseLayer?.clear();
    gestureName = "";
    gestureSource = "";
    gestureLayer?.clear();
    manager.stopAllMotions?.();
    clearMotionTracking();
    syncIdleGroup();
    driver?.setPaused(true);
    isolationFraming = "";
  };

  const exitIsolation = (): void => {
    if (!isolation) {
      return;
    }
    isolation = false;
    clearVarietyTimer();
    clearPoseTimer();
    clearGestureTimer();
    faceName = "";
    faceSource = "";
    faceLayer?.clear();
    poseName = "";
    poseSource = "";
    poseLayer?.clear();
    gestureName = "";
    gestureSource = "";
    gestureLayer?.clear();
    isolationFraming = "";
    manager.stopAllMotions?.();
    clearMotionTracking();
    syncIdleGroup();
    driver?.setPaused(false);
    driver?.setAuto(auto);
    driver?.refreshExpression();
    applyFraming();
    playIdle();
    if (currentState === "idle") {
      poseReadyAt = performance.now() + 8000 + Math.random() * 7000;
      scheduleVariety();
      maybePose();
    }
  };

  const applyFraming = (): void => {
    const effective: Live2dFramingSetting =
      isolation && isolationFraming ? isolationFraming : baseFraming;
    driver?.setFraming(effective);
  };

  // pose3 默认由自研控制器接管；解析失败再恢复 pixi 内置的 Pose。
  const builtinPose = internal.pose;
  let builtinDisabled = false;
  const restoreBuiltinPose = (): void => {
    if (builtinDisabled && internal.pose === undefined) {
      internal.pose = builtinPose;
      builtinDisabled = false;
    }
  };
  if (manifest.poseUrl) {
    internal.pose = undefined;
    builtinDisabled = true;
    const poseLib = rigPoseLib();
    if (poseLib) {
      rigReadJson(manifest.poseUrl, (json) => {
        if (disposed) {
          return;
        }
        const parsed = poseLib.parsePoseJson(json);
        if (parsed) {
          poseRig = poseLib.createPoseController(parsed.groups, parsed.fade);
        } else {
          restoreBuiltinPose();
        }
      });
    } else {
      restoreBuiltinPose();
    }
  }

  // 每个模型只安装一次帧监听，转发给当前 rig。
  const target: Live2dRigFrameTarget = {
    frame: () => beforeUpdate(performance.now()),
    afterMotion: () => {},
    motionFinish: () => onMotionFinish()
  };
  let binding = live2dRigBindings.get(model as unknown as object);
  if (!binding) {
    binding = { target: null, installed: false };
    live2dRigBindings.set(model as unknown as object, binding);
  }
  if (!binding.installed) {
    binding.installed = true;
    const bound = binding;
    internal.on("beforeModelUpdate", () => {
      bound.target?.frame();
    });
    internal.on("afterMotionUpdate", () => {
      bound.target?.afterMotion();
    });
    manager.on("motionFinish", () => {
      bound.target?.motionFinish();
    });
  }
  binding.target = target;

  driverCtx = {
    model: model as unknown as Live2dDriverModel,
    manifest: manifest as unknown as Live2dDriverManifest,
    core,
    stage: { ...stage },
    hasParam: (id) => core.getParameterIndex(id) >= 0,
    addParam: (id, delta) => driverLib.addClamped(core, id, delta),
    motion: (group, priority = 1, source) => {
      rawPlayMotion(group, priority, source ?? "emotion");
    },
    expression: (name) => {
      applyFace(name, "emotion");
    },
    stopMotions: (source) => {
      if (motionSource !== (source ?? "emotion")) {
        return;
      }
      const current = manager.state?.currentGroup;
      if (current && motionGroup && current !== motionGroup) {
        clearMotionTracking();
        return;
      }
      manager.stopAllMotions?.();
      clearMotionTracking();
    },
    resetExpression: () => {
      resetFaceForDriver();
    },
    restoreToggles: () => {
      driverLib.restoreToggles(core, manifest.toggleIds ?? []);
    },
    applyDefaults: () => {
      driverLib.applyDefaults(core, manifest.defaults);
    },
    framing: () => {},
    auto
  };

  const nextDriver = driverLib.createLive2dDriver(manifest.mode === "vts" ? "vts" : "emotion");
  if (nextDriver) {
    driver = nextDriver;
    driver.configure(driverCtx);
    driver.emotion(currentEmotion);
    driver.setState(currentState);
    driver.setFraming(baseFraming);
  }
  applyLoopGroups();
  syncIdleGroup();
  syncSound();
  if (!motionSource) {
    playIdle();
  }
  scheduleVariety();

  function beforeUpdate(now: number, delta?: number): void {
    if (disposed) {
      return;
    }
    const dt =
      delta !== undefined
        ? delta
        : lastFrameAt === 0
          ? 0.016
          : Math.min((now - lastFrameAt) / 1000, 0.1);
    lastFrameAt = now;
    if (!isolation && !motionSource && !manager.state?.currentGroup) {
      playIdle();
    }
    if (!isolation && auto.pose && currentState === "idle" && now >= poseReadyAt) {
      maybePose();
    }
    poseRig?.update(core, dt);
    appearanceLayer?.beforeUpdate(core, dt);
    faceLayer?.beforeUpdate(core, dt);
    poseLayer?.beforeUpdate(core, dt);
    gestureLayer?.beforeUpdate(core, dt);
    driver?.beforeUpdate(now, dt);
    options.mouth?.(core, manifest.lipSyncIds);
  }

  function setState(next: Live2dDriverState): void {
    if (disposed) {
      return;
    }
    const prev = currentState;
    currentState = next;
    driver?.setState(next);
    if (next !== "idle") {
      clearVarietyTimer();
      if (poseSource === "idlePose") {
        releasePose("idlePose");
      }
      poseReadyAt = 0;
    } else if (prev !== "idle") {
      poseReadyAt = performance.now() + 8000 + Math.random() * 7000;
      scheduleVariety();
      maybePose();
    }
  }

  function setEmotion(emotion: string): void {
    if (disposed) {
      return;
    }
    currentEmotion = emotion;
    driver?.emotion(emotion);
    maybePose();
  }

  function setGestureLayerGesture(gesture: string): void {
    if (disposed || isolation) {
      return;
    }
    const preset = manifest.presets?.find(
      (item) => item.source === "gesture" && item.trigger === gesture
    );
    if (!preset || !presetEnabled(auto, preset)) {
      return;
    }
    if (preset.kind === "motion") {
      releaseGesture();
      rawPlayMotion(preset.target, 3, "gesture", preset.id);
      return;
    }
    if (motionSource === "gesture") {
      stopMotionAndIdle(motionGroup);
    }
    applyGesture(preset.target, "gesture", 8000);
  }

  function look(x: number, y: number): void {
    if (disposed) {
      return;
    }
    if (driver) {
      driver.look(x, y);
    } else {
      model.focus?.(x, y, true);
    }
  }

  function attention(): void {
    if (!disposed) {
      driver?.attention();
    }
  }

  function tap(): void {
    if (disposed) {
      return;
    }
    if (driver) {
      driver.tap();
      return;
    }
    const group = manifest.bindings.tapGroup;
    if (group) {
      rawPlayMotion(group, 3, "tap");
    }
  }

  function hit(x: number, y: number): boolean {
    if (disposed) {
      return false;
    }
    const name = model.hitTest(x, y)[0] ?? "";
    if (!name) {
      return false;
    }
    if (driver?.hit(name)) {
      return true;
    }
    const tapGroup = manifest.bindings.tapGroup;
    if (tapGroup) {
      manager.stopAllMotions?.();
      clearMotionTracking();
      rawPlayMotion(tapGroup, 3, "tap");
      return true;
    }
    return false;
  }

  function applyPreset(kind: "face" | "pose" | "motion", name: string): void {
    if (disposed || !name) {
      return;
    }
    if (kind === "pose") {
      if ((manifest.layers?.pose ?? []).includes(name)) {
        applyPose(name, "manual", 8000);
      }
      return;
    }
    if (kind === "motion") {
      if (!hasGroup(name)) {
        return;
      }
      manager.stopAllMotions?.();
      clearMotionTracking();
      rawPlayMotion(name, 3, "preset");
      return;
    }
    if (name in (manifest.expressions ?? {})) {
      applyFace(name, "manual");
    }
  }

  function setAppearances(names: readonly string[]): void {
    if (disposed) {
      return;
    }
    appearanceNames = names.filter((name) => name.trim().length > 0);
    applyAppearances();
  }

  function setFraming(setting: Live2dFramingSetting): void {
    baseFraming = setting === "full" || setting === "half" ? setting : "auto";
    applyFraming();
  }

  function resize(next: Live2dRigStage): void {
    if (disposed) {
      return;
    }
    stage = { ...next };
    driverCtx && (driverCtx.stage = { ...stage });
    driver?.setStage(stage);
  }

  function previewFace(name: string): void {
    if (disposed || !name) {
      return;
    }
    if (!isolation) {
      enterIsolation();
    }
    isolationFraming = "half";
    applyFraming();
    applyFace(name, "manual");
  }

  function previewPose(name: string): void {
    if (disposed || !name) {
      return;
    }
    if (!isolation) {
      enterIsolation();
    }
    isolationFraming = "half";
    applyFraming();
    applyPose(name, "manual", 0);
  }

  function setPreviewFraming(mode: "full" | "half"): void {
    if (disposed || !isolation) {
      return;
    }
    isolationFraming = mode;
    applyFraming();
  }

  function previewMotion(group: string): void {
    if (disposed || !group) {
      return;
    }
    if (!isolation) {
      enterIsolation();
    }
    isolationFraming = "full";
    applyFraming();
    if (!hasGroup(group)) {
      return;
    }
    manager.stopAllMotions?.();
    clearMotionTracking();
    rawPlayMotion(group, 3, "preset");
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    clearVarietyTimer();
    clearPoseTimer();
    clearGestureTimer();
    const currentBinding = live2dRigBindings.get(model as unknown as object);
    if (currentBinding?.target === target) {
      currentBinding.target = null;
    }
    restoreBuiltinPose();
    poseRig?.reset();
    poseRig = null;
    faceLayer?.clear();
    poseLayer?.clear();
    gestureLayer?.clear();
    appearanceLayer?.clear();
    appearanceNames = [];
    expressionCache.clear();
    expressionWaiters.clear();
    try {
      manager.stopAllMotions?.();
    } catch {
      // 模型可能已经销毁
    }
    clearMotionTracking();
    driver?.dispose();
    driver = null;
    driverCtx = null;
  }

  return {
    setState,
    setEmotion,
    setGesture: setGestureLayerGesture,
    look,
    attention,
    tap,
    hit,
    setAuto: applyAuto,
    applyPreset,
    setAppearances,
    setFraming,
    resize,
    enterIsolation,
    previewFace,
    previewPose,
    previewMotion,
    previewHit: previewMotion,
    setPreviewFraming,
    exitIsolation,
    isIsolation: () => isolation,
    isSettled: () => (driver ? driver.isFramingSettled() : true),
    beforeUpdate,
    dispose
  };
}

(globalThis as unknown as {
  hoshiLive2dRig: {
    createLive2dRig: typeof createLive2dRig;
  };
}).hoshiLive2dRig = { createLive2dRig };
