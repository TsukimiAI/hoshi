interface CapabilityModel extends Live2dDriverModel {
  width: number;
  height: number;
  destroy(): void;
  focus(x: number, y: number, instant?: boolean): void;
}

interface CapabilityManifest {
  id: string;
  modelUrl: string;
  poseUrl?: string;
  mode: "emotion" | "vts";
  expressions: Record<string, string>;
  expressionUrls?: Record<string, string>;
  layers?: { face: string[]; pose: string[]; appearance: string[] };
  bindings: {
    emotions: Record<string, string>;
    motions: Record<string, string>;
    idleGroup: string;
    tapGroup: string;
  };
  toggleIds?: string[];
  defaults?: Record<string, number>;
  capabilities?: {
    expressions: string[];
    motionGroups: Array<{ name: string; count: number; sound: boolean }>;
    hitAreas: string[];
    lipSyncIds: string[];
    toggleIds: string[];
    hasPhysics: boolean;
    hasPose: boolean;
  };
}

interface CapabilityResult {
  ok: boolean;
  manifest?: CapabilityManifest;
  error?: string;
}

const CAP_W = 240;
const CAP_H = 360;

let capApp: {
  view: HTMLCanvasElement;
  stage: { addChild(child: CapabilityModel): void; removeChild(child: CapabilityModel): void };
  start?(): void;
  stop?(): void;
  destroy?(removeView?: boolean, stageOptions?: unknown): void;
} | null = null;
let capModel: CapabilityModel | null = null;
let capManifest: CapabilityManifest | null = null;
let capPoseRig: Live2dPoseController | null = null;
let capAppearance: string[] = [];
let capFraming: "auto" | "full" | "half" = "auto";
let capAuto: Live2dAutoToggles = {
  head: true,
  body: true,
  blink: true,
  pose: true,
  variety: true,
  sound: true
};
let capToken = 0;
let capKey = "";
let capTickerReady = false;

const capDriverLib = (
  globalThis as unknown as {
    hoshiLive2dDriver: {
      restoreToggles: typeof restoreToggles;
      applyDefaults: typeof applyDefaults;
      ensureMaskCapacity: typeof ensureMaskCapacity;
    };
  }
).hoshiLive2dDriver;

function capHost(): {
  panel: HTMLElement;
  note: HTMLElement;
  stage: HTMLElement;
  summary: HTMLElement;
  framing: HTMLElement;
  auto: HTMLElement;
  expressions: HTMLElement;
  poses: HTMLElement;
  appearances: HTMLElement;
  motions: HTMLElement;
  hits: HTMLElement;
  picker: HTMLSelectElement;
} | null {
  const panel = document.getElementById("live2d-panel");
  const note = document.getElementById("live2d-panel-note");
  const stage = document.getElementById("live2d-cap-stage");
  const summary = document.getElementById("live2d-cap-summary");
  const framing = document.getElementById("live2d-cap-framing");
  const auto = document.getElementById("live2d-cap-auto");
  const expressions = document.getElementById("live2d-cap-expressions");
  const poses = document.getElementById("live2d-cap-poses");
  const appearances = document.getElementById("live2d-cap-appearances");
  const motions = document.getElementById("live2d-cap-motions");
  const hits = document.getElementById("live2d-cap-hits");
  const picker = document.getElementById("live2d-cap-model");
  if (
    !(panel instanceof HTMLElement) ||
    !(note instanceof HTMLElement) ||
    !(stage instanceof HTMLElement) ||
    !(summary instanceof HTMLElement) ||
    !(framing instanceof HTMLElement) ||
    !(auto instanceof HTMLElement) ||
    !(expressions instanceof HTMLElement) ||
    !(poses instanceof HTMLElement) ||
    !(appearances instanceof HTMLElement) ||
    !(motions instanceof HTMLElement) ||
    !(hits instanceof HTMLElement) ||
    !(picker instanceof HTMLSelectElement)
  ) {
    return null;
  }
  return { panel, note, stage, summary, framing, auto, expressions, poses, appearances, motions, hits, picker };
}

function capPixi(): {
  Application: new (options: Record<string, unknown>) => NonNullable<typeof capApp>;
  Ticker: unknown;
  live2d?: {
    config?: { sound?: boolean };
    Live2DModel?: {
      registerTicker(ticker: unknown): void;
      from(source: string): Promise<CapabilityModel>;
    };
  };
} | null {
  return (
    window as unknown as {
      PIXI?: {
        Application: new (options: Record<string, unknown>) => NonNullable<typeof capApp>;
        Ticker: unknown;
        live2d?: {
          config?: { sound?: boolean };
          Live2DModel?: {
            registerTicker(ticker: unknown): void;
            from(source: string): Promise<CapabilityModel>;
          };
        };
      };
    }
  ).PIXI ?? null;
}

function capLoadScript(src: string): Promise<void> {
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

function capPatchCore(): void {
  const core = (
    window as unknown as {
      Live2DCubismCore?: {
        Model?: {
          fromMoc?: ((this: unknown, moc: unknown) => {
            drawables?: { renderOrders?: unknown };
            getRenderOrders?: () => unknown;
          }) & { hoshi?: boolean };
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

function capEnsureApp(host: HTMLElement): NonNullable<typeof capApp> {
  const pixi = capPixi();
  if (!pixi) {
    throw new Error("缺少 Live2D 运行时");
  }
  if (capApp) {
    return capApp;
  }
  const app = new pixi.Application({
    width: CAP_W,
    height: CAP_H,
    backgroundAlpha: 0,
    antialias: true,
    autoDensity: true,
    resolution: window.devicePixelRatio || 1
  });
  app.view.style.width = `${CAP_W}px`;
  app.view.style.height = `${CAP_H}px`;
  app.view.style.background = "transparent";
  host.replaceChildren(app.view);
  capApp = app;
  return app;
}

function capFit(model: CapabilityModel): void {
  const width = model.internalModel.originalWidth || model.width || 1;
  const height = model.internalModel.originalHeight || model.height || 1;
  model.anchor.set(0.5, 1);
  model.scale.set(Math.min(CAP_W / width, CAP_H / height));
  model.x = CAP_W / 2;
  model.y = CAP_H;
}

function capDestroy(model: CapabilityModel | null): void {
  if (!model) {
    return;
  }
  try {
    model.destroy();
  } catch {
    /* 无裁剪的模型 destroy 时会在 clipping manager 上抛错 */
  }
}

function capDrop(): void {
  const app = capApp;
  const model = capModel;
  capModel = null;
  capManifest = null;
  capPoseRig?.reset();
  capPoseRig = null;
  capKey = "";
  capApp = null;
  if (app && model) {
    try {
      app.stage.removeChild(model);
    } catch {
      /* 已不在 stage 上 */
    }
  }
  capDestroy(model);
  app?.stop?.();
  try {
    app?.destroy?.(true, { children: true });
  } catch {
    /* 已销毁 */
  }
}

function capPetPreset(kind: "face" | "pose" | "motion", name: string): void {
  const hoshi = (window as unknown as {
    hoshi?: { playLive2dPreset?: (kind: "face" | "pose" | "motion", name: string) => Promise<{ ok: boolean }> };
  }).hoshi;
  void hoshi?.playLive2dPreset?.(kind, name).catch(() => {});
}

function capSaveAppearance(dir: string, names: string[]): void {
  const hoshi = (window as unknown as {
    hoshi?: { setLive2dAppearance?: (dir: string, names: string[]) => Promise<{ ok: boolean }> };
  }).hoshi;
  void hoshi?.setLive2dAppearance?.(dir, names).catch(() => {});
}

function capChip(text: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "live2d-chip";
  button.textContent = text;
  button.addEventListener("click", onClick);
  return button;
}

function capSaveFraming(mode: "auto" | "full" | "half"): void {  const hoshi = (window as unknown as {
    hoshi?: {
      setLive2dFraming?: (
        mode: "auto" | "full" | "half"
      ) => Promise<{ ok: boolean }>;
    };
  }).hoshi;
  void hoshi?.setLive2dFraming?.(mode).catch(() => {});
}

function capSaveAuto(dir: string): void {
  const hoshi = (window as unknown as {
    hoshi?: {
      setLive2dAuto?: (
        dir: string,
        toggles: Live2dAutoToggles
      ) => Promise<{ ok: boolean }>;
    };
  }).hoshi;
  void hoshi?.setLive2dAuto?.(dir, capAuto).catch(() => {});
}

/** 停止预览里的动作与表情，回到 moc 默认状态。 */
/** 预览也吃 pose3：pixi 不加载，挂在同一帧回调上自己切换。 */
function capSyncPose(model: CapabilityModel, manifest: CapabilityManifest): void {
  capPoseRig?.reset();
  capPoseRig = null;
  const url = manifest.poseUrl;
  const lib = (
    globalThis as unknown as {
      hoshiLive2dPose?: {
        parsePoseJson(value: unknown): { groups: Live2dPosePart[][]; fade: number } | null;
        createPoseController(
          groups: readonly Live2dPosePart[][],
          fadeSeconds: number
        ): Live2dPoseController;
      };
    }
  ).hoshiLive2dPose;
  if (!url || !lib) {
    return;
  }
  model.internalModel.on("beforeModelUpdate", () => {
    if (capModel !== model || !capPoseRig) {
      return;
    }
    capPoseRig.update(model.internalModel.coreModel as unknown as Live2dPoseCore, 0.016);
  });
  void fetch(url)
    .then((response) => (response.ok ? (response.json() as Promise<unknown>) : null))
    .then((json) => {
      if (capModel !== model || !json) {
        return;
      }
      const parsed = lib.parsePoseJson(json);
      if (parsed) {
        capPoseRig = lib.createPoseController(parsed.groups, parsed.fade);
      }
    })
    .catch(() => {});
}

function capRestore(model: CapabilityModel, manifest: CapabilityManifest): void {
  const manager = model.internalModel.motionManager;
  manager.stopAllMotions?.();
  manager.expressionManager?.resetExpression();
  capDriverLib.restoreToggles(model.internalModel.coreModel, manifest.toggleIds ?? []);
  capDriverLib.applyDefaults(model.internalModel.coreModel, manifest.defaults);
  capFit(model);
  if (manifest.bindings.idleGroup) {
    void model.motion(manifest.bindings.idleGroup, undefined, 1).catch(() => {});
  }
}

function capRenderSummary(manifest: CapabilityManifest, model: CapabilityModel, dir: string): void {
  const host = capHost();
  if (!host) {
    return;
  }
  const caps = manifest.capabilities;
  const params = model.internalModel.coreModel._parameterIds?.length ?? 0;
  const lines = [
    manifest.mode === "emotion" ? "模式：表情（情感差分）" : "模式：VTS（状态参数）",
    `参数 ${params} 个`,
    `表情 ${caps?.expressions.length ?? 0} 个`,
    `动作组 ${caps?.motionGroups.length ?? 0} 个`,
    `命中区 ${caps?.hitAreas.length ?? 0} 个`,
    `物理 ${caps?.hasPhysics ? "有" : "无"} · Pose ${caps?.hasPose ? "有" : "无"}`,
    `口型参数：${(caps?.lipSyncIds ?? []).join(", ") || "无"}`
  ];
  host.summary.textContent = lines.join("\n");

  host.framing.replaceChildren();
  const framingOptions: Array<{ id: "auto" | "full" | "half"; label: string }> = [
    { id: "auto", label: "跟随状态" },
    { id: "full", label: "全身" },
    { id: "half", label: "半身" }
  ];
  for (const option of framingOptions) {
    const chip = capChip(option.label, () => {
      capFraming = option.id;
      for (const item of Array.from(host.framing.querySelectorAll<HTMLButtonElement>("button"))) {
        item.classList.toggle("is-on", item === chip);
      }
      capSaveFraming(option.id);
    });
    chip.classList.toggle("is-on", capFraming === option.id);
    host.framing.appendChild(chip);
  }
  host.framing.appendChild(capChip("恢复原样", () => capRestore(model, manifest)));

  host.auto.replaceChildren();
  const autoOptions: Array<[keyof Live2dAutoToggles, string]> = [
    ["head", "头 / 视线"],
    ["body", "身体摆动"],
    ["blink", "眨眼"],
    ["pose", "姿势特效"],
    ["variety", "随机动作"],
    ["sound", "动作音效"]
  ];
  for (const [field, label] of autoOptions) {
    const chip = capChip(label, () => {
      capAuto = { ...capAuto, [field]: !capAuto[field] };
      chip.classList.toggle("is-on", capAuto[field]);
      capSaveAuto(dir);
    });
    chip.classList.toggle("is-on", capAuto[field]);
    host.auto.appendChild(chip);
  }

  const layerList = manifest.layers ?? {
    face: caps?.expressions ?? Object.keys(manifest.expressions),
    pose: [],
    appearance: []
  };

  host.expressions.replaceChildren();
  if (layerList.face.length === 0) {
    host.expressions.textContent = "这个模型没有表情文件";
  }
  for (const name of layerList.face) {
    host.expressions.appendChild(
      capChip(name, () => {
        if (capModel === model) {
          void model.expression(name).catch(() => {});
        }
        capPetPreset("face", name);
      })
    );
  }

  host.poses.replaceChildren();
  if (layerList.pose.length === 0) {
    host.poses.textContent = "没有可叠的姿势特效";
  }
  for (const name of layerList.pose) {
    host.poses.appendChild(
      capChip(name, () => {
        if (capModel === model) {
          void model.expression(name).catch(() => {});
        }
        capPetPreset("pose", name);
      })
    );
  }

  host.appearances.replaceChildren();
  if (layerList.appearance.length === 0) {
    host.appearances.textContent = "没有常驻外观";
  }
  for (const name of layerList.appearance) {
    const chip = capChip(name, () => {
      const on = capAppearance.includes(name);
      const next = on
        ? capAppearance.filter((item) => item !== name)
        : [...capAppearance, name];
      capAppearance = next;
      chip.classList.toggle("is-on", !on);
      if (capModel === model) {
        void model.expression(name).catch(() => {});
      }
      capSaveAppearance(dir, next);
    });
    chip.classList.toggle("is-on", capAppearance.includes(name));
    host.appearances.appendChild(chip);
  }

  host.motions.replaceChildren();
  const groups = caps?.motionGroups ?? [];
  if (groups.length === 0) {
    host.motions.textContent = "这个模型没有动作组";
  }
  for (const group of groups) {
    host.motions.appendChild(
      capChip(`${group.name} ×${group.count}${group.sound ? " ♪" : ""}`, () => {
        if (capModel === model) {
          void model.motion(group.name, undefined, 3).catch(() => {});
        }
        capPetPreset("motion", group.name);
      })
    );
  }

  host.hits.replaceChildren();
  const areas = caps?.hitAreas ?? [];
  if (areas.length === 0) {
    host.hits.textContent = "这个模型没有声明命中区";
  }
  for (const name of areas) {
    host.hits.appendChild(
      capChip(name, () => {
        if (capModel === model && name in (model.internalModel.motionManager.definitions ?? {})) {
          void model.motion(name, undefined, 3).catch(() => {});
        }
      })
    );
  }
}

function capPaintLibrary(library: string[], current: string): void {
  const host = capHost();
  if (!host) {
    return;
  }
  host.picker.replaceChildren();
  for (const path of library) {
    const option = document.createElement("option");
    option.value = path;
    option.title = path;
    option.textContent = path.split("/").filter((part) => part.length > 0).pop() ?? path;
    host.picker.appendChild(option);
  }
  host.picker.value = library.includes(current) ? current : (library[0] ?? "");
  host.picker.disabled = library.length === 0;
}

async function capLoad(dir: string, token: number): Promise<void> {
  const host = capHost();
  if (!host) {
    return;
  }
  const hoshi = (
    window as unknown as {
      hoshi?: {
        live2dManifest?: (dir?: string) => Promise<CapabilityResult>;
        getSettings?: () => Promise<{
          appearance?: {
            live2dAppearance?: Record<string, string[]>;
            live2dFraming?: "auto" | "full" | "half";
            live2dAuto?: Record<string, Live2dAutoToggles>;
          };
        }>;
      };
    }
  ).hoshi;
  if (!hoshi?.live2dManifest) {
    host.note.textContent = "缺少 Live2D 接口";
    return;
  }
  if (capKey === `live2d:${dir}` && capModel) {
    host.note.textContent = "";
    return;
  }
  host.note.textContent = "正在加载模型…";
  let result: CapabilityResult;
  try {
    result = await hoshi.live2dManifest(dir);
  } catch (error) {
    if (token === capToken) {
      host.note.textContent = error instanceof Error ? error.message : "模型读取失败";
    }
    return;
  }
  if (token !== capToken) {
    return;
  }
  if (!result.ok || !result.manifest) {
    host.note.textContent = result.error ?? "模型读取失败";
    return;
  }
  if (!(window as unknown as { Live2DCubismCore?: unknown }).Live2DCubismCore) {
    host.note.textContent = "缺少 Cubism Core";
    return;
  }
  try {
    await capLoadScript("./live2d-display.min.js");
  } catch (error) {
    if (token === capToken) {
      host.note.textContent = error instanceof Error ? error.message : "缺少 Live2D 运行时";
    }
    return;
  }
  if (token !== capToken) {
    return;
  }
  const pixi = capPixi();
  const Model = pixi?.live2d?.Live2DModel;
  if (!pixi || !Model) {
    host.note.textContent = "缺少 Live2D 运行时";
    return;
  }
  if (pixi.live2d?.config) {
    pixi.live2d.config.sound = true;
  }
  if (!capTickerReady) {
    Model.registerTicker(pixi.Ticker);
    capTickerReady = true;
  }
  capPatchCore();
  const manifest = result.manifest;
  let app: NonNullable<typeof capApp>;
  try {
    app = capEnsureApp(host.stage);
  } catch (error) {
    host.note.textContent = error instanceof Error ? error.message : "预览画布不可用";
    return;
  }
  let model: CapabilityModel;
  try {
    model = await Model.from(manifest.modelUrl);
  } catch (error) {
    if (token === capToken) {
      host.note.textContent = error instanceof Error ? error.message : "Live2D 加载失败";
    }
    return;
  }
  if (token !== capToken) {
    capDestroy(model);
    return;
  }
  capFit(model);
  capDriverLib.restoreToggles(model.internalModel.coreModel, manifest.toggleIds ?? []);
  capDriverLib.applyDefaults(model.internalModel.coreModel, manifest.defaults);
  capDriverLib.ensureMaskCapacity(model);
  const previous = capModel;
  capModel = model;
  capManifest = manifest;
  capKey = `live2d:${dir}`;
  capSyncPose(model, manifest);
  app.stage.addChild(model);
  if (previous) {
    try {
      app.stage.removeChild(previous);
    } catch {
      /* 已不在 stage 上 */
    }
    capDestroy(previous);
  }
  app.start?.();
  if (manifest.bindings.idleGroup) {
    void model.motion(manifest.bindings.idleGroup, undefined, 1).catch(() => {});
  }
  model.internalModel.motionManager.on("motionFinish", () => {
    if (capModel === model && capManifest?.bindings.idleGroup) {
      void model.motion(capManifest.bindings.idleGroup, undefined, 1).catch(() => {});
    }
  });
  host.stage.onpointermove = (event) => {
    if (capModel !== model) {
      return;
    }
    const rect = app.view.getBoundingClientRect();
    model.focus?.(event.clientX - rect.left, event.clientY - rect.top, true);
  };
  host.stage.onpointerdown = (event) => {
    if (capModel !== model || event.button !== 0) {
      return;
    }
    const rect = app.view.getBoundingClientRect();
    const name = model.hitTest(event.clientX - rect.left, event.clientY - rect.top)[0];
    if (name && name in (model.internalModel.motionManager.definitions ?? {})) {
      void model.motion(name, undefined, 3).catch(() => {});
    }
  };
  const settings = await hoshi.getSettings?.().catch(() => null);
  if (token !== capToken) {
    return;
  }
  capAppearance = settings?.appearance?.live2dAppearance?.[dir] ?? [];
  capFraming = settings?.appearance?.live2dFraming ?? "auto";
  const auto = settings?.appearance?.live2dAuto?.[dir];
  capAuto = {
    head: auto?.head ?? true,
    body: auto?.body ?? true,
    blink: auto?.blink ?? true,
    pose: auto?.pose ?? true,
    variety: auto?.variety ?? true,
    sound: auto?.sound ?? true
  };
  capRenderSummary(manifest, model, dir);
  host.note.textContent = "";
}

async function syncLive2dCapability(active: boolean): Promise<void> {
  const host = capHost();
  if (!host) {
    return;
  }
  if (!active) {
    capToken += 1;
    host.panel.hidden = true;
    host.panel.classList.add("hidden");
    host.stage.onpointermove = null;
    host.stage.onpointerdown = null;
    capDrop();
    host.stage.replaceChildren();
    return;
  }
  host.panel.hidden = false;
  host.panel.classList.remove("hidden");
  const hoshi = (
    window as unknown as {
      hoshi?: {
        getSettings?: () => Promise<{
          appearance?: { live2dDir?: string; live2dLibrary?: string[] };
        }>;
      };
    }
  ).hoshi;
  if (!hoshi?.getSettings) {
    host.note.textContent = "缺少设置接口";
    return;
  }
  const appearance = (await hoshi.getSettings().catch(() => null))?.appearance;
  const library = appearance?.live2dLibrary ?? [];
  const dir = (appearance?.live2dDir ?? "").trim();
  capPaintLibrary(library, dir);
  if (!dir) {
    host.note.textContent = "还没有模型目录";
    return;
  }
  const token = ++capToken;
  await capLoad(dir, token);
}

(globalThis as unknown as {
  hoshiLive2dCapability: {
    syncLive2dCapability: typeof syncLive2dCapability;
    reloadLive2dCapability: () => Promise<void>;
  };
}).hoshiLive2dCapability = {
  syncLive2dCapability,
  async reloadLive2dCapability(): Promise<void> {
    const host = capHost();
    if (!host || host.panel.hidden) {
      return;
    }
    const token = ++capToken;
    await capLoad(host.picker.value, token);
  }
};
