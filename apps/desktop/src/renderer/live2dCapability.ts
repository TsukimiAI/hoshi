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
let capRig: Live2dRig | null = null;
let capAppearance: string[] = [];
let capActiveDir = "";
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
    resolution: Math.min(3, Math.max(2, window.devicePixelRatio || 1))
  });
  app.view.style.width = `${CAP_W}px`;
  app.view.style.height = `${CAP_H}px`;
  app.view.style.background = "transparent";
  host.replaceChildren(app.view);
  capApp = app;
  return app;
}

function capBaseScale(model: CapabilityModel): number {
  const width = model.internalModel.originalWidth || model.width || 1;
  const height = model.internalModel.originalHeight || model.height || 1;
  return Math.min(CAP_W / width, CAP_H / height);
}

function capFit(model: CapabilityModel): void {
  model.anchor.set(0.5, 1);
  model.scale.set(capBaseScale(model));
  model.x = CAP_W / 2;
  model.y = CAP_H;
}

function capChip(text: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "live2d-chip";
  button.textContent = text;
  button.addEventListener("click", onClick);
  return button;
}

function capSaveFraming(mode: "auto" | "full" | "half"): void {
  const hoshi = (window as unknown as {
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
  capRig?.dispose();
  capRig = null;
  capModel = null;
  capManifest = null;
  capAppearance = [];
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

function capClearSelection(section: string): void {
  document.querySelectorAll<HTMLButtonElement>(`${section} button.is-on`).forEach((item) => {
    item.classList.remove("is-on");
  });
}

function capRestore(): void {
  capRig?.exitIsolation();
  capClearSelection("#live2d-cap-expressions");
  capClearSelection("#live2d-cap-poses");
  capClearSelection("#live2d-cap-motions");
  capClearSelection("#live2d-cap-hits");
}

interface CapChipCheck {
  usable: boolean;
  note: string;
}

function capExpressionCheck(name: string, model: CapabilityModel, manifest: CapabilityManifest): CapChipCheck {
  const data = manifest.expressionData;
  if (data === undefined) {
    return { usable: true, note: "" };
  }
  const lib = (
    globalThis as unknown as {
      hoshiLive2dLayer?: { parseExpressionJson(value: unknown): Live2dParsedExpression | null };
    }
  ).hoshiLive2dLayer;
  if (!data || typeof data !== "object" || !Object.prototype.hasOwnProperty.call(data, name)) {
    if (manifest.expressionUrls?.[name]) {
      return { usable: true, note: "" };
    }
    return { usable: false, note: "缺少表情文件" };
  }
  const parsed = lib ? lib.parseExpressionJson(data[name]) : null;
  if (!parsed || parsed.parameters.length === 0) {
    return { usable: false, note: "表情数据无法解析" };
  }
  const core = model.internalModel.coreModel;
  const missing = parsed.parameters
    .filter((parameter) => core.getParameterIndex(parameter.id) < 0)
    .map((parameter) => parameter.id);
  if (missing.length === parsed.parameters.length) {
    return { usable: false, note: `模型缺少参数 ${missing.join(", ")}` };
  }
  if (missing.length > 0) {
    return { usable: true, note: `模型缺少参数 ${missing.join(", ")}` };
  }
  return { usable: true, note: "" };
}

function capMotionCheck(name: string, model: CapabilityModel): CapChipCheck {
  const definitions = model.internalModel.motionManager.definitions ?? {};
  return name in definitions
    ? { usable: true, note: "" }
    : { usable: false, note: "动作文件不可用" };
}

function capHitCheck(name: string, model: CapabilityModel, manifest: CapabilityManifest): CapChipCheck {
  const definitions = model.internalModel.motionManager.definitions ?? {};
  const group = name in definitions ? name : manifest.bindings.tapGroup;
  return group ? { usable: true, note: "" } : { usable: false, note: "没有对应命中区动作" };
}

function capApplyChipCheck(chip: HTMLButtonElement, check: CapChipCheck): void {
  if (check.note) {
    chip.title = check.note;
  }
  if (!check.usable) {
    chip.disabled = true;
    chip.classList.add("is-unavailable");
    chip.title = check.note || "不可用";
  }
}

function capStat(label: string, value: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "live2d-stat";
  const key = document.createElement("span");
  key.textContent = label;
  const val = document.createElement("strong");
  val.textContent = value;
  row.append(key, val);
  return row;
}

function capRenderSummary(manifest: CapabilityManifest, model: CapabilityModel, dir: string): void {
  const host = capHost();
  if (!host) {
    return;
  }
  const caps = manifest.capabilities;
  const layerList = manifest.layers ?? {
    face: caps?.expressions ?? Object.keys(manifest.expressions),
    pose: [],
    appearance: []
  };
  const checkOf = (name: string): CapChipCheck => capExpressionCheck(name, model, manifest);
  const faceChecks = new Map(layerList.face.map((name) => [name, checkOf(name)]));
  const poseChecks = new Map(layerList.pose.map((name) => [name, checkOf(name)]));
  const appearanceChecks = new Map(layerList.appearance.map((name) => [name, checkOf(name)]));
  const groups = caps?.motionGroups ?? [];
  const motionChecks = new Map(groups.map((group) => [group.name, capMotionCheck(group.name, model)]));
  const areas = caps?.hitAreas ?? [];
  const hitChecks = new Map(areas.map((name) => [name, capHitCheck(name, model, manifest)]));
  const presetChecks = new Map<string, CapChipCheck>();
  for (const preset of manifest.presets ?? []) {
    const check: CapChipCheck = !preset.usable
      ? { usable: false, note: preset.reason || "不可用" }
      : preset.kind === "face" || preset.kind === "pose"
        ? capExpressionCheck(preset.target, model, manifest)
        : { usable: true, note: "" };
    presetChecks.set(preset.id, check);
  }
  let unavailable = 0;
  for (const checks of [faceChecks, poseChecks, appearanceChecks, motionChecks, hitChecks]) {
    for (const check of checks.values()) {
      if (!check.usable) {
        unavailable += 1;
      }
    }
  }
  for (const check of presetChecks.values()) {
    if (!check.usable) {
      unavailable += 1;
    }
  }
  const params = model.internalModel.coreModel._parameterIds?.length ?? 0;
  host.summary.replaceChildren(
    capStat("模式", manifest.mode === "emotion" ? "表情（情感差分）" : "VTS（状态参数）"),
    capStat("参数", `${params} 个`),
    capStat("表情", `${caps?.expressions.length ?? 0} 个`),
    capStat("动作组", `${caps?.motionGroups.length ?? 0} 个`),
    capStat("命中区", `${caps?.hitAreas.length ?? 0} 个`),
    capStat("物理 / Pose", `${caps?.hasPhysics ? "有" : "无"} / ${caps?.hasPose ? "有" : "无"}`),
    capStat("口型参数", (caps?.lipSyncIds ?? []).join(", ") || "无"),
    capStat("不可用", unavailable > 0 ? `${unavailable} 项` : "无")
  );

  host.framing.replaceChildren();
  const framingOptions: Array<{ id: "auto" | "full" | "half"; label: string }> = [
    { id: "auto", label: "跟随状态" },
    { id: "full", label: "全身" },
    { id: "half", label: "半身" }
  ];
  const active = dir === capActiveDir;
  for (const option of framingOptions) {
    const chip = capChip(option.label, () => {
      capFraming = option.id;
      for (const item of Array.from(host.framing.querySelectorAll<HTMLButtonElement>("button"))) {
        item.classList.toggle("is-on", item === chip);
      }
      if (capModel === model) {
        capRig?.setFraming(capFraming);
      }
      if (active) {
        capSaveFraming(option.id);
      }
    });
    chip.classList.toggle("is-on", capFraming === option.id);
    host.framing.appendChild(chip);
  }
  host.framing.appendChild(
    capChip("恢复原样", () => {
      if (capModel === model) {
        capRestore();
      }
    })
  );

  host.auto.replaceChildren();
  const autoOptions: Array<[keyof Omit<Live2dAutoToggles, "presets">, string]> = [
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
      if (capModel === model) {
        capRig?.setAuto(capAuto);
      }
      if (active) {
        capSaveAuto(dir);
      }
    });
    chip.classList.toggle("is-on", capAuto[field]);
    host.auto.appendChild(chip);
  }

  const presets = manifest.presets ?? [];
  if (presets.length > 0) {
    const title = document.createElement("p");
    title.className = "field-hint";
    title.textContent = "自动表现预设";
    host.auto.appendChild(title);
    for (const preset of presets) {
      const check = presetChecks.get(preset.id) ?? { usable: preset.usable, note: preset.reason ?? "" };
      const enabled = capAuto.presets?.[preset.id] ?? preset.defaultEnabled;
      const prefix =
        preset.source === "gesture" ? "姿势" : preset.source === "emotion" ? "表情" : "待机姿势";
      const chip = capChip(`${prefix} · ${preset.label}`, () => {
        if (!check.usable) {
          return;
        }
        const current = capAuto.presets?.[preset.id] ?? preset.defaultEnabled;
        capAuto = {
          ...capAuto,
          presets: { ...(capAuto.presets ?? {}), [preset.id]: !current }
        };
        chip.classList.toggle("is-on", !current);
        if (capModel === model) {
          capRig?.setAuto(capAuto);
        }
        if (active) {
          capSaveAuto(dir);
        }
      });
      chip.classList.toggle("is-on", check.usable && enabled);
      if (!check.usable) {
        chip.disabled = true;
        chip.classList.add("is-unavailable");
        chip.title = check.note || "不可用";
      } else if (check.note) {
        chip.title = check.note;
      } else if (preset.source === "emotion" && preset.trigger) {
        chip.title = `情绪触发：${preset.trigger}`;
      } else if (preset.source === "gesture") {
        chip.title = `LLM 姿势意图：${preset.trigger}`;
      }
      host.auto.appendChild(chip);
    }
  }

  host.expressions.replaceChildren();
  if (layerList.face.length === 0) {
    host.expressions.textContent = "这个模型没有表情文件";
  }
  for (const name of layerList.face) {
    const chip = capChip(name, () => {
      for (const item of Array.from(host.expressions.querySelectorAll<HTMLButtonElement>("button"))) {
        item.classList.toggle("is-on", item === chip);
      }
      if (capModel === model) {
        capRig?.previewFace(name);
      }
      if (active) {
        capPetPreset("face", name);
      }
    });
    capApplyChipCheck(chip, faceChecks.get(name) ?? { usable: true, note: "" });
    host.expressions.appendChild(chip);
  }

  host.poses.replaceChildren();
  if (layerList.pose.length === 0) {
    host.poses.textContent = "没有可叠的姿势特效";
  }
  for (const name of layerList.pose) {
    const chip = capChip(name, () => {
      for (const item of Array.from(host.poses.querySelectorAll<HTMLButtonElement>("button"))) {
        item.classList.toggle("is-on", item === chip);
      }
      if (capModel === model) {
        capRig?.previewPose(name);
      }
      if (active) {
        capPetPreset("pose", name);
      }
    });
    capApplyChipCheck(chip, poseChecks.get(name) ?? { usable: true, note: "" });
    host.poses.appendChild(chip);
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
        capRig?.setAppearances(capAppearance);
        if (capRig?.isIsolation()) {
          capRig.setPreviewFraming("full");
        }
      }
      if (active) {
        capSaveAppearance(dir, next);
      }
    });
    capApplyChipCheck(chip, appearanceChecks.get(name) ?? { usable: true, note: "" });
    chip.classList.toggle("is-on", capAppearance.includes(name));
    host.appearances.appendChild(chip);
  }

  host.motions.replaceChildren();
  if (groups.length === 0) {
    host.motions.textContent = "这个模型没有动作组";
  }
  for (const group of groups) {
    const chip = capChip(`${group.name} ×${group.count}${group.sound ? " ♪" : ""}`, () => {
      capClearSelection("#live2d-cap-motions");
      capClearSelection("#live2d-cap-hits");
      chip.classList.add("is-on");
      if (capModel === model) {
        capRig?.previewMotion(group.name);
      }
      if (active) {
        capPetPreset("motion", group.name);
      }
    });
    capApplyChipCheck(chip, motionChecks.get(group.name) ?? { usable: true, note: "" });
    host.motions.appendChild(chip);
  }

  host.hits.replaceChildren();
  if (areas.length === 0) {
    host.hits.textContent = "这个模型没有声明命中区";
  }
  for (const name of areas) {
    const chip = capChip(name, () => {
      const definitions = model.internalModel.motionManager.definitions ?? {};
      const group = name in definitions ? name : manifest.bindings.tapGroup;
      capClearSelection("#live2d-cap-motions");
      capClearSelection("#live2d-cap-hits");
      if (group) {
        chip.classList.add("is-on");
      }
      if (capModel === model && group) {
        capRig?.previewHit(group);
      }
      if (active && group) {
        capPetPreset("motion", group);
      }
    });
    capApplyChipCheck(chip, hitChecks.get(name) ?? { usable: true, note: "" });
    host.hits.appendChild(chip);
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
            live2dDir?: string;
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
  const settings = await hoshi.getSettings?.().catch(() => null);
  if (token !== capToken) {
    capDestroy(model);
    return;
  }
  const rigLib = (
    globalThis as unknown as {
      hoshiLive2dRig?: {
        createLive2dRig(options: Live2dRigOptions): Live2dRig;
      };
    }
  ).hoshiLive2dRig;
  if (!rigLib) {
    capDestroy(model);
    host.note.textContent = "缺少 Live2D 运行时";
    return;
  }
  capFit(model);
  capDriverLib.restoreToggles(model.internalModel.coreModel, manifest.toggleIds ?? []);
  capDriverLib.applyDefaults(model.internalModel.coreModel, manifest.defaults);
  capDriverLib.ensureMaskCapacity(model);

  capActiveDir = settings?.appearance?.live2dDir ?? "";
  capAppearance = settings?.appearance?.live2dAppearance?.[dir] ?? [];
  capFraming = settings?.appearance?.live2dFraming ?? "auto";
  const auto = settings?.appearance?.live2dAuto?.[dir];
  capAuto = {
    head: auto?.head ?? true,
    body: auto?.body ?? true,
    blink: auto?.blink ?? true,
    pose: auto?.pose ?? true,
    variety: auto?.variety ?? true,
    sound: auto?.sound ?? true,
    presets: auto?.presets ? { ...auto.presets } : undefined
  };

  capRig?.dispose();
  capRig = null;
  const previous = capModel;
  capModel = model;
  capManifest = manifest;
  capKey = `live2d:${dir}`;
  capRig = rigLib.createLive2dRig({
    model: model as unknown as Live2dRigModel,
    manifest: manifest as unknown as Live2dRigManifest,
    stage: { width: CAP_W, height: CAP_H, baseScale: capBaseScale(model) },
    state: "idle",
    emotion: "normal",
    auto: capAuto,
    framing: capFraming,
    mouth: () => {}
  });
  capRig.setAppearances(capAppearance);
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
  host.stage.onpointermove = (event) => {
    if (capModel !== model || !capRig) {
      return;
    }
    const rect = app.view.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    capRig.look((x - CAP_W / 2) / CAP_W, (CAP_H / 2 - y) / CAP_H);
  };
  host.stage.onpointerdown = (event) => {
    if (capModel !== model || !capRig || event.button !== 0) {
      return;
    }
    const rect = app.view.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    capRig.hit(x, y);
  };
  capRenderSummary(manifest, model, dir);
  host.note.textContent =
    capActiveDir && dir !== capActiveDir ? "预览非当前形象模型：仅表情/姿势预览，外观与构图不会保存" : "";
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
