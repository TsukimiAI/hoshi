import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { isEmotion, type Emotion, type Live2dBindings, type Live2dFocusIds } from "@hoshi/shared";

export interface BindFile {
  emotions?: unknown;
  motions?: unknown;
  idleGroup?: unknown;
  tapGroup?: unknown;
  layers?: unknown;
  defaults?: unknown;
  focus?: unknown;
}

export const DEFAULT_FOCUS: Live2dFocusIds = {
  angleX: "ParamAngleX",
  angleY: "ParamAngleY",
  angleZ: "ParamAngleZ",
  eyeX: "ParamEyeBallX",
  eyeY: "ParamEyeBallY",
  bodyX: "ParamBodyAngleX"
};

const FOCUS_KEYS = Object.keys(DEFAULT_FOCUS) as Array<keyof Live2dFocusIds>;

export function readFocus(value: unknown): Live2dFocusIds {
  const focus: Live2dFocusIds = { ...DEFAULT_FOCUS };
  if (!isRecord(value)) {
    return focus;
  }
  for (const key of FOCUS_KEYS) {
    const target = value[key];
    if (typeof target === "string" && target.trim()) {
      focus[key] = target.trim();
    }
  }
  return focus;
}

export function readDefaults(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isRecord(value)) {
    return out;
  }
  for (const [id, raw] of Object.entries(value)) {
    if (typeof raw === "number" && Number.isFinite(raw) && id.trim()) {
      out[id.trim()] = raw;
    }
  }
  return out;
}

export interface ResolvedBindings {
  bindings: Live2dBindings;
  suggested: Live2dBindings;
}

interface NameHint {
  match: RegExp;
  emotions: readonly Emotion[];
}

const NAME_HINTS: readonly NameHint[] = [
  { match: /smile|happy|joy|笑|喜/, emotions: ["happy", "very-happy", "expect", "wry"] },
  { match: /blush|shy|脸红|羞/, emotions: ["shy", "like", "very-like", "yandere"] },
  { match: /angry|rage|怒|生气/, emotions: ["angry", "shy-and-indignation", "disdain", "resist", "resentment"] },
  { match: /sad|cry|泪|哭/, emotions: ["sad"] },
  { match: /surpris|shock|惊/, emotions: ["shock", "doubt", "confused"] },
  { match: /^(normal|default|默认)$/, emotions: ["normal"] }
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readBind(modelFile: string, root: string): BindFile | null {
  const candidates = [join(dirname(modelFile), "hoshi.live2d.json"), join(root, "hoshi.live2d.json")];
  for (const file of candidates) {
    if (!existsSync(file) || !statSync(file).isFile()) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    } catch {
      throw new Error("hoshi.live2d.json 无法读取");
    }
    if (!isRecord(parsed)) {
      throw new Error("hoshi.live2d.json 无法读取");
    }
    return parsed;
  }
  return null;
}

/** 只认名字里的白名单关键词，命中即停，不补齐、不轮询。 */
export function guessEmotions(names: readonly string[]): Partial<Record<Emotion, string>> {
  const pool = names.filter((name) => name.length > 0);
  const map: Partial<Record<Emotion, string>> = {};
  const used = new Set<string>();
  for (const hint of NAME_HINTS) {
    const name = pool.find((item) => !used.has(item) && hint.match.test(item.toLowerCase()));
    if (!name) {
      continue;
    }
    used.add(name);
    for (const emotion of hint.emotions) {
      if (!map[emotion]) {
        map[emotion] = name;
      }
    }
  }
  return map;
}

export function guessMotions(
  groups: readonly string[],
  skip: readonly string[]
): Partial<Record<Emotion, string>> {
  const blocked = new Set(skip);
  return guessEmotions(groups.filter((group) => !blocked.has(group)));
}

export function pickIdle(groups: readonly string[], bind: BindFile | null): string {
  if (bind && typeof bind.idleGroup === "string" && groups.includes(bind.idleGroup)) {
    return bind.idleGroup;
  }
  if (groups.includes("Idle")) {
    return "Idle";
  }
  return groups.find((group) => group.toLowerCase().includes("idle")) ?? "";
}

export function pickTap(groups: readonly string[], idle: string, bind: BindFile | null): string {
  if (bind && typeof bind.tapGroup === "string") {
    return groups.includes(bind.tapGroup) ? bind.tapGroup : "";
  }
  const hit = groups.find((group) => group !== idle && /^(tap|tapbody|touch)/i.test(group));
  return hit ?? "";
}

function explicitEmotions(names: readonly string[], value: unknown): Partial<Record<Emotion, string>> {
  if (!isRecord(value)) {
    return {};
  }
  const byName = new Map(names.map((name) => [name, name]));
  const byLower = new Map(names.map((name) => [name.toLowerCase(), name]));
  const map: Partial<Record<Emotion, string>> = {};
  for (const [key, target] of Object.entries(value)) {
    if (!isEmotion(key) || typeof target !== "string") {
      continue;
    }
    const hit = byName.get(target) ?? byLower.get(target.toLowerCase());
    if (hit) {
      map[key] = hit;
    }
  }
  return map;
}

function explicitMotions(groups: readonly string[], value: unknown, idle: string): Partial<Record<Emotion, string>> {
  if (!isRecord(value)) {
    return {};
  }
  const map: Partial<Record<Emotion, string>> = {};
  for (const [key, target] of Object.entries(value)) {
    if (!isEmotion(key) || typeof target !== "string" || !groups.includes(target) || target === idle) {
      continue;
    }
    map[key] = target;
  }
  return map;
}

export function resolveBindings(
  expressionNames: readonly string[],
  groups: readonly string[],
  bind: BindFile | null
): ResolvedBindings {
  const idleGroup = pickIdle(groups, bind);
  const tapGroup = pickTap(groups, idleGroup, bind);
  const suggested: Live2dBindings = {
    emotions: guessEmotions(expressionNames),
    motions: guessMotions(groups, [idleGroup, tapGroup]),
    idleGroup,
    tapGroup
  };
  const explicit = {
    emotions: explicitEmotions(expressionNames, bind?.emotions),
    motions: explicitMotions(groups, bind?.motions, idleGroup)
  };
  const hasExplicit = isRecord(bind?.emotions) || isRecord(bind?.motions);
  const bindings: Live2dBindings = hasExplicit
    ? { emotions: explicit.emotions, motions: explicit.motions, idleGroup, tapGroup }
    : suggested;
  return { bindings, suggested };
}
