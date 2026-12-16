type Live2dLayerBlend = "add" | "multiply" | "overwrite";

interface Live2dLayerParameter {
  id: string;
  value: number;
  blend: Live2dLayerBlend;
}

interface Live2dParsedExpression {
  parameters: Live2dLayerParameter[];
  fadeIn: number;
  fadeOut: number;
}

interface Live2dLayerEntry {
  parameters: Live2dLayerParameter[];
  fadeIn: number;
  fadeOut: number;
  weight: number;
  target: number;
  constant: boolean;
  holdFirst: boolean;
}

interface Live2dExpressionLayer {
  /** 单通道：新表情淡入，其它同通道表情淡出 */
  play(name: string, parsed: Live2dParsedExpression): void;
  release(): void;
  /** 常驻道具：按名单增删，权重恒为 1 */
  setConstant(items: ReadonlyArray<{ name: string; parsed: Live2dParsedExpression }>): void;
  clear(): void;
  playing(): string[];
  beforeUpdate(core: Live2dDriverParamCore, delta: number): void;
}

function readBlend(value: unknown): Live2dLayerBlend {
  const text = typeof value === "string" ? value.toLowerCase() : "add";
  return text === "multiply" || text === "overwrite" ? text : "add";
}

function readSeconds(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) {
    return fallback;
  }
  return Math.min(10, n);
}

/** exp3 的 Parameters / Blend / FadeInTime；解析不了就返回 null。 */
function parseExpressionJson(value: unknown): Live2dParsedExpression | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const raw = Array.isArray(record.Parameters) ? record.Parameters : [];
  const parameters: Live2dLayerParameter[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      continue;
    }
    const param = item as Record<string, unknown>;
    const id = typeof param.Id === "string" ? param.Id.trim() : "";
    const value = typeof param.Value === "number" ? param.Value : Number(param.Value);
    if (!id || !Number.isFinite(value)) {
      continue;
    }
    parameters.push({ id, value, blend: readBlend(param.Blend) });
  }
  if (parameters.length === 0) {
    return null;
  }
  return {
    parameters,
    fadeIn: readSeconds(record.FadeInTime, 1),
    fadeOut: readSeconds(record.FadeOutTime, 1)
  };
}

function clampLayerValue(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  const lo = Number.isFinite(min) ? min : value;
  const hi = Number.isFinite(max) ? max : value;
  return Math.min(hi, Math.max(lo, value));
}

function easeLayerWeight(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

function writeBlended(
  core: Live2dDriverParamCore,
  id: string,
  blend: Live2dLayerBlend,
  value: number,
  weight: number
): void {
  if (weight <= 0) {
    return;
  }
  const index = core.getParameterIndex(id);
  if (index < 0) {
    return;
  }
  const current = core.getParameterValueById(id);
  let next: number;
  if (blend === "multiply") {
    next = current * (1 + (value - 1) * weight);
  } else if (blend === "overwrite") {
    next = current + (value - current) * weight;
  } else {
    next = current + value * weight;
  }
  core.setParameterValueById(
    id,
    clampLayerValue(next, core.getParameterMinimumValue(index), core.getParameterMaximumValue(index))
  );
}

interface LayerBlendBucket {
  sum: number;
  weight: number;
}

function createExpressionLayer(): Live2dExpressionLayer {
  const entries = new Map<string, Live2dLayerEntry>();

  const add = (
    name: string,
    parsed: Live2dParsedExpression,
    target: number,
    weight: number,
    constant: boolean,
    holdFirst = false
  ): void => {
    const existing = entries.get(name);
    if (existing) {
      existing.target = target;
      existing.constant = constant;
      if (constant) {
        existing.weight = 1;
      }
      if (target > 0) {
        existing.holdFirst = false;
      }
      return;
    }
    entries.set(name, {
      parameters: parsed.parameters,
      fadeIn: parsed.fadeIn,
      fadeOut: parsed.fadeOut,
      weight,
      target,
      constant,
      holdFirst
    });
  };

  return {
    play(name: string, parsed: Live2dParsedExpression): void {
      const smooth = parsed.fadeIn > 0;
      let switching = false;
      for (const [key, entry] of entries) {
        if (key !== name && !entry.constant) {
          if (entry.weight > 0 || entry.target > 0) {
            switching = true;
          }
          // 交叉淡入首帧新旧都不推进，旧表情完整保留一帧后再平滑交接。
          if (smooth && entry.target > 0 && entry.weight > 0) {
            entry.holdFirst = true;
          }
          entry.target = 0;
        }
      }
      add(name, parsed, 1, 0, false, switching && smooth);
    },
    release(): void {
      for (const entry of entries.values()) {
        if (!entry.constant) {
          entry.target = 0;
        }
      }
    },
    setConstant(items): void {
      const keep = new Set(items.map((item) => item.name));
      for (const [key, entry] of entries) {
        if (entry.constant && !keep.has(key)) {
          entry.target = 0;
        }
      }
      for (const item of items) {
        add(item.name, item.parsed, 1, 1, true);
      }
    },
    clear(): void {
      entries.clear();
    },
    playing(): string[] {
      return [...entries.keys()];
    },
    beforeUpdate(core: Live2dDriverParamCore, delta: number): void {
      const step = Math.max(0, delta);
      for (const [name, entry] of entries) {
        if (entry.holdFirst) {
          entry.holdFirst = false;
        } else if (entry.weight < entry.target) {
          entry.weight = Math.min(entry.target, entry.weight + step / Math.max(0.01, entry.fadeIn));
        } else if (entry.weight > entry.target) {
          entry.weight = Math.max(entry.target, entry.weight - step / Math.max(0.01, entry.fadeOut));
        }
        if (entry.weight <= 0 && entry.target <= 0) {
          entries.delete(name);
        }
      }

      const transient = new Map<string, Map<Live2dLayerBlend, LayerBlendBucket>>();
      const strengths = new Map<string, number>();
      for (const entry of entries.values()) {
        const eased = easeLayerWeight(entry.weight);
        if (eased <= 0) {
          continue;
        }
        if (entry.constant) {
          for (const parameter of entry.parameters) {
            writeBlended(core, parameter.id, parameter.blend, parameter.value, eased);
          }
          continue;
        }
        for (const parameter of entry.parameters) {
          let groups = transient.get(parameter.id);
          if (!groups) {
            groups = new Map();
            transient.set(parameter.id, groups);
          }
          const bucket = groups.get(parameter.blend) ?? { sum: 0, weight: 0 };
          bucket.sum += eased * parameter.value;
          bucket.weight += eased;
          groups.set(parameter.blend, bucket);
          strengths.set(parameter.id, Math.min(1, (strengths.get(parameter.id) ?? 0) + eased));
        }
      }

      for (const [id, groups] of transient) {
        const strength = strengths.get(id) ?? 1;
        for (const blend of ["overwrite", "multiply", "add"] as const) {
          const bucket = groups.get(blend);
          if (!bucket || bucket.weight <= 0) {
            continue;
          }
          writeBlended(core, id, blend, bucket.sum / bucket.weight, strength);
        }
      }
    }
  };
}

interface Live2dLoopMotion {
  setIsLoop?(loop: boolean): void;
}

interface Live2dLoopMotionManager {
  motionGroups?: Record<string, Array<Live2dLoopMotion | null>>;
  loadMotion?(group: string, index: number): Promise<Live2dLoopMotion | null | undefined>;
}

const loopPatchedManagers = new WeakSet<object>();
const loopGroupByManager = new WeakMap<object, Set<string>>();

/**
 * pixi-live2d-display 解析了 Meta.Loop 却从不下发 setIsLoop，循环动作只能播完重播。
 * 包装该实例的 loadMotion 并在首次播放前把已预加载动作一并置为循环，避免与 startMotion 竞态。
 */
function applyLoopMotions(motionManager: Live2dLoopMotionManager | null | undefined, loopGroups: readonly string[]): void {
  if (!motionManager) {
    return;
  }
  let groups = loopGroupByManager.get(motionManager);
  if (!groups) {
    groups = new Set<string>();
    loopGroupByManager.set(motionManager, groups);
  }
  for (const group of loopGroups) {
    groups.add(group);
  }
  if (!loopPatchedManagers.has(motionManager)) {
    loopPatchedManagers.add(motionManager);
    const original = motionManager.loadMotion;
    if (typeof original === "function") {
      motionManager.loadMotion = function (this: Live2dLoopMotionManager, group: string, index: number) {
        const pending = original.call(this, group, index);
        const manager = this;
        if (!groups?.has(group)) {
          return pending;
        }
        return Promise.resolve(pending).then((motion) => {
          if (manager === motionManager && groups?.has(group)) {
            motion?.setIsLoop?.(true);
          }
          return motion;
        });
      };
    }
  }
  for (const group of loopGroups) {
    const list = motionManager.motionGroups?.[group];
    if (!Array.isArray(list)) {
      continue;
    }
    for (const motion of list) {
      motion?.setIsLoop?.(true);
    }
  }
}

(globalThis as unknown as {
  hoshiLive2dLayer: {
    parseExpressionJson: typeof parseExpressionJson;
    createExpressionLayer: typeof createExpressionLayer;
    applyLoopMotions: typeof applyLoopMotions;
  };
}).hoshiLive2dLayer = { parseExpressionJson, createExpressionLayer, applyLoopMotions };
