const STAGE_W = 280;
const STAGE_H = 420;

interface PreviewModel {
  width: number;
  height: number;
  x: number;
  y: number;
  anchor: { set(x: number, y: number): void };
  scale: { set(n: number): void };
  focus(x: number, y: number, instant?: boolean): void;
  hitTest(x: number, y: number): string[];
  motion(group: string, index?: number, priority?: number): Promise<boolean>;
  internalModel: {
    originalWidth?: number;
    originalHeight?: number;
    motionManager: {
      on(event: string, cb: () => void): void;
      definitions?: Record<string, unknown>;
      stopAllMotions?: () => void;
    };
    renderer: {
      gl?: unknown;
      initialize(model: unknown, maskBufferCount?: number): void;
      _clippingManager?: { release?: () => void };
    };
    coreModel: {
      getParameterIndex(id: string): number;
      getParameterDefaultValue(index: number): number;
      getParameterValueById(id: string): number;
      setParameterValueById(id: string, value: number, weight?: number): void;
      getDrawableMaskCounts(): ArrayLike<number>;
      _parameterIds?: unknown[];
    };
  };
  destroy(): void;
}

interface PreviewApp {
  view: HTMLCanvasElement;
  stage: { addChild(child: PreviewModel): void; removeChild(child: PreviewModel): void };
  start?(): void;
  stop?(): void;
  destroy(removeView?: boolean, options?: { children?: boolean }): void;
}

interface PreviewPixi {
  Application: new (options: Record<string, unknown>) => PreviewApp;
  Ticker: unknown;
  live2d?: {
    config?: { sound?: boolean };
    Live2DModel?: {
      registerTicker(ticker: unknown): void;
      from(source: string): Promise<PreviewModel>;
    };
  };
}

interface PreviewManifest {
  id: string;
  modelUrl: string;
  bindings: { idleGroup: string; tapGroup: string };
  toggleIds?: string[];
}

let previewKey = "";
let previewToken = 0;
let previewApp: PreviewApp | null = null;
let previewModel: PreviewModel | null = null;
let tickerReady = false;

function pixiNamespace(): PreviewPixi | null {
  return (window as unknown as { PIXI?: PreviewPixi }).PIXI ?? null;
}

function patchCubismCore(): void {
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

function loadScript(src: string): Promise<void> {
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

function previewHost(): { box: HTMLElement; stage: HTMLElement; note: HTMLElement } | null {
  const box = document.getElementById("pet-model");
  const stage = document.getElementById("pet-model-stage");
  const note = document.getElementById("pet-model-note");
  if (!(box instanceof HTMLElement) || !(stage instanceof HTMLElement) || !(note instanceof HTMLElement)) {
    return null;
  }
  return { box, stage, note };
}

function ensurePreviewApp(pixi: PreviewPixi, host: HTMLElement): PreviewApp {
  if (previewApp) {
    return previewApp;
  }
  const app = new pixi.Application({
    width: STAGE_W,
    height: STAGE_H,
    backgroundAlpha: 0,
    antialias: true,
    autoDensity: true,
    resolution: window.devicePixelRatio || 1
  });
  app.view.style.pointerEvents = "none";
  host.replaceChildren(app.view);
  previewApp = app;
  return app;
}

function destroyPreviewModel(model: PreviewModel | null): void {
  try {
    model?.destroy();
  } catch {
    /* 无裁剪的模型 destroy 时会在 clipping manager 上抛错 */
  }
}

function dropPreviewModel(): void {
  const app = previewApp;
  const model = previewModel;
  previewModel = null;
  previewKey = "";
  if (app && model) {
    try {
      app.stage.removeChild(model);
    } catch {
      /* 已不在 stage 上 */
    }
  }
  destroyPreviewModel(model);
  app?.stop?.();
}

function bindFocusParameters(model: PreviewModel): void {
  const internal = model.internalModel as PreviewModel["internalModel"] & Record<string, string>;
  const raw = model.internalModel.coreModel._parameterIds ?? [];
  const ids = new Set(raw.filter((id): id is string => typeof id === "string" && id.length > 0));
  if (ids.size === 0) {
    return;
  }
  const pairs: Array<[string, string]> = [
    ["idParamAngleX", "PARAM_ANGLE_X"],
    ["idParamAngleY", "PARAM_ANGLE_Y"],
    ["idParamAngleZ", "PARAM_ANGLE_Z"],
    ["idParamEyeBallX", "PARAM_EYE_BALL_X"],
    ["idParamEyeBallY", "PARAM_EYE_BALL_Y"],
    ["idParamBodyAngleX", "PARAM_BODY_ANGLE_X"]
  ];
  for (const [field, upper] of pairs) {
    const current = internal[field];
    if (current && ids.has(current)) {
      continue;
    }
    if (ids.has(upper)) {
      internal[field] = upper;
    }
  }
}

function fitPreview(model: PreviewModel): void {
  const width = model.internalModel.originalWidth || model.width || 1;
  const height = model.internalModel.originalHeight || model.height || 1;
  model.anchor.set(0.5, 1);
  model.scale.set(Math.min(STAGE_W / width, STAGE_H / height));
  model.x = STAGE_W / 2;
  model.y = STAGE_H;
}

function restoreToggles(model: PreviewModel, ids: readonly string[]): void {
  const core = model.internalModel.coreModel;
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

function ensureMaskCapacity(model: PreviewModel): void {
  const core = model.internalModel.coreModel;
  const renderer = model.internalModel.renderer;
  let max = 0;
  const counts = core.getDrawableMaskCounts();
  for (let i = 0; i < counts.length; i += 1) {
    const count = counts[i] ?? 0;
    if (count > max) {
      max = count;
    }
  }
  if (max <= 36) {
    return;
  }
  const textures = Math.min(4, Math.ceil(max / 32));
  const previous = renderer._clippingManager;
  if (previous && renderer.gl && previous.release) {
    previous.release();
  }
  renderer.initialize(core, textures);
}

function playHit(model: PreviewModel, x: number, y: number, tapGroup: string): void {
  const groups = model.internalModel.motionManager.definitions ?? {};
  const name = model.hitTest(x, y).find((hit) => hit in groups);
  const group = name || tapGroup;
  if (!group) {
    return;
  }
  void model.motion(group, undefined, 3);
}

export function syncPetModelPreview(active: boolean): void {
  const host = previewHost();
  if (!host) {
    return;
  }
  if (!active) {
    previewToken += 1;
    host.box.hidden = true;
    dropPreviewModel();
    return;
  }
  host.box.hidden = false;
  const hoshi = (window as unknown as {
    hoshi?: {
      getSettings: () => Promise<{ appearance?: { avatar?: string; live2dDir?: string } }>;
      live2dManifest?: () => Promise<{ ok: true; manifest: PreviewManifest } | { ok: false; error: string }>;
    };
  }).hoshi;
  const token = ++previewToken;
  void (async () => {
    const appearance = (await hoshi?.getSettings())?.appearance;
    if (token !== previewToken) {
      return;
    }
    if (appearance?.avatar !== "live2d") {
      dropPreviewModel();
      host.note.textContent = "当前是立绘";
      return;
    }
    const dir = appearance.live2dDir?.trim() ?? "";
    if (!dir) {
      dropPreviewModel();
      host.note.textContent = "未选择模型目录";
      return;
    }
    if (previewKey === `live2d:${dir}` && previewModel) {
      host.note.textContent = "";
      previewApp?.start?.();
      return;
    }
    if (!(window as unknown as { Live2DCubismCore?: unknown }).Live2DCubismCore) {
      host.note.textContent = "缺少 Cubism Core";
      return;
    }
    try {
      await loadScript("./live2d-display.min.js");
    } catch (error) {
      if (token !== previewToken) {
        return;
      }
      host.note.textContent = error instanceof Error ? error.message : "缺少 Live2D 运行时";
      return;
    }
    if (token !== previewToken) {
      return;
    }
    const pixi = pixiNamespace();
    const Model = pixi?.live2d?.Live2DModel;
    if (!pixi || !Model || !hoshi?.live2dManifest) {
      host.note.textContent = "缺少 Live2D 运行时";
      return;
    }
    const result = await hoshi.live2dManifest();
    if (token !== previewToken) {
      return;
    }
    if (!result.ok) {
      host.note.textContent = result.error;
      return;
    }
    if (pixi.live2d?.config) {
      pixi.live2d.config.sound = true;
    }
    if (!tickerReady) {
      Model.registerTicker(pixi.Ticker);
      tickerReady = true;
    }
    patchCubismCore();
    const manifest = result.manifest;
    const app = ensurePreviewApp(pixi, host.stage);
    let model: PreviewModel;
    try {
      model = await Model.from(manifest.modelUrl);
    } catch (error) {
      if (token === previewToken) {
        host.note.textContent = error instanceof Error ? error.message : "Live2D 加载失败";
      }
      return;
    }
    if (token !== previewToken) {
      destroyPreviewModel(model);
      return;
    }
    bindFocusParameters(model);
    fitPreview(model);
    restoreToggles(model, manifest.toggleIds ?? []);
    ensureMaskCapacity(model);
    const previous = previewModel;
    previewModel = model;
    previewKey = `live2d:${dir}`;
    app.stage.addChild(model);
    if (previous) {
      try {
        app.stage.removeChild(previous);
      } catch {
        /* 已不在 stage 上 */
      }
      destroyPreviewModel(previous);
    }
    app.start?.();
    const idle = (): void => {
      if (previewModel !== model || !manifest.bindings.idleGroup) {
        return;
      }
      void model.motion(manifest.bindings.idleGroup, undefined, 1);
    };
    model.internalModel.motionManager.on("motionFinish", idle);
    idle();
    host.note.textContent = "";
    host.stage.onpointermove = (event) => {
      if (previewModel !== model) {
        return;
      }
      const rect = app.view.getBoundingClientRect();
      model.focus(event.clientX - rect.left, event.clientY - rect.top, true);
    };
    host.stage.onpointerleave = () => {
      if (previewModel === model) {
        model.focus(STAGE_W / 2, STAGE_H / 2, true);
      }
    };
    host.stage.onpointerdown = (event) => {
      if (previewModel !== model || event.button !== 0) {
        return;
      }
      const rect = app.view.getBoundingClientRect();
      playHit(model, event.clientX - rect.left, event.clientY - rect.top, manifest.bindings.tapGroup);
    };
  })().catch((error: unknown) => {
    if (token !== previewToken) {
      return;
    }
    host.note.textContent = error instanceof Error ? error.message : "Live2D 加载失败";
  });
}
