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

function writeParameter(
  core: Live2dDriverParamCore,
  parameter: Live2dLayerParameter,
  weight: number
): void {
  if (weight <= 0 || core.getParameterIndex(parameter.id) < 0) {
    return;
  }
  if (parameter.blend === "multiply") {
    core.multiplyParameterValueById(parameter.id, 1 + (parameter.value - 1) * weight);
    return;
  }
  if (parameter.blend === "overwrite") {
    const current = core.getParameterValueById(parameter.id);
    core.setParameterValueById(parameter.id, current + (parameter.value - current) * weight);
    return;
  }
  core.addParameterValueById(parameter.id, parameter.value * weight);
}

function createExpressionLayer(): Live2dExpressionLayer {
  const entries = new Map<string, Live2dLayerEntry>();

  const add = (
    name: string,
    parsed: Live2dParsedExpression,
    target: number,
    weight: number,
    constant: boolean
  ): void => {
    const existing = entries.get(name);
    if (existing) {
      existing.target = target;
      existing.constant = constant;
      if (constant) {
        existing.weight = 1;
      }
      return;
    }
    entries.set(name, {
      parameters: parsed.parameters,
      fadeIn: parsed.fadeIn,
      fadeOut: parsed.fadeOut,
      weight,
      target,
      constant
    });
  };

  return {
    play(name: string, parsed: Live2dParsedExpression): void {
      for (const [key, entry] of entries) {
        if (key !== name && !entry.constant) {
          entry.target = 0;
        }
      }
      add(name, parsed, 1, 0, false);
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
        if (entry.weight < entry.target) {
          entry.weight = Math.min(entry.target, entry.weight + step / Math.max(0.01, entry.fadeIn));
        } else if (entry.weight > entry.target) {
          entry.weight = Math.max(entry.target, entry.weight - step / Math.max(0.01, entry.fadeOut));
        }
        if (entry.weight <= 0 && entry.target <= 0) {
          entries.delete(name);
          continue;
        }
        for (const parameter of entry.parameters) {
          writeParameter(core, parameter, entry.weight);
        }
      }
    }
  };
}

(globalThis as unknown as {
  hoshiLive2dLayer: {
    parseExpressionJson: typeof parseExpressionJson;
    createExpressionLayer: typeof createExpressionLayer;
  };
}).hoshiLive2dLayer = { parseExpressionJson, createExpressionLayer };
