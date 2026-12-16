import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  LIVE2D_GESTURES,
  isEmotion,
  type Emotion,
  type Live2dBindings,
  type Live2dFocusIds,
  type Live2dGesture
} from "@hoshi/shared";

export interface BindFile {
  emotions?: unknown;
  motions?: unknown;
  gestures?: unknown;
  idleGroup?: unknown;
  tapGroup?: unknown;
  layers?: unknown;
  defaults?: unknown;
  focus?: unknown;
  presets?: unknown;
  varietyGroups?: unknown;
}

export type GestureTargetKind = "face" | "pose" | "motion";

export interface ResolvedGesture {
  gesture: Live2dGesture;
  kind: GestureTargetKind;
  target: string;
  usable: boolean;
  reason?: string;
}

const GESTURE_HINTS: Record<Live2dGesture, RegExp> = {
  heart: /heart|love|比心|爱心/i,
  comfort: /comfort|pat|soothe|安抚|摸摸|拍头|顺毛/i,
  hold_star: /star|星星|抱星/i,
  lean: /lean|closeup|凑近|靠近|贴近/i
};

function readGestureBinding(
  value: unknown
): { target: string; kind?: GestureTargetKind } | null {
  if (typeof value === "string") {
    const target = value.trim();
    return target ? { target } : null;
  }
  if (!isRecord(value) || typeof value.target !== "string") {
    return null;
  }
  const target = value.target.trim();
  if (!target) {
    return null;
  }
  const kind =
    value.kind === "face" || value.kind === "pose" || value.kind === "motion" ? value.kind : undefined;
  return kind ? { target, kind } : { target };
}

function resolveGestureTarget(
  target: string,
  kindHint: GestureTargetKind | undefined,
  expressionNames: readonly string[],
  poseNames: readonly string[],
  groups: readonly string[]
): { kind: GestureTargetKind; target: string } | null {
  const inPose = poseNames.includes(target);
  const inExpression = expressionNames.includes(target);
  const inMotion = groups.includes(target);
  if (kindHint === "pose" && inPose) {
    return { kind: "pose", target };
  }
  if (kindHint === "face" && inExpression) {
    return { kind: "face", target };
  }
  if (kindHint === "motion" && inMotion) {
    return { kind: "motion", target };
  }
  if (inPose) {
    return { kind: "pose", target };
  }
  if (inExpression) {
    return { kind: "face", target };
  }
  if (inMotion) {
    return { kind: "motion", target };
  }
  return null;
}

export function resolveGestures(
  expressionNames: readonly string[],
  poseNames: readonly string[],
  groups: readonly string[],
  bind: BindFile | null,
  skipGroups: readonly string[] = []
): ResolvedGesture[] {
  const explicit = isRecord(bind?.gestures) ? bind.gestures : null;
  const skipped = new Set(skipGroups);
  const out: ResolvedGesture[] = [];
  for (const gesture of LIVE2D_GESTURES) {
    if (explicit && Object.prototype.hasOwnProperty.call(explicit, gesture)) {
      const raw = explicit[gesture];
      if (raw === null || raw === false) {
        out.push({ gesture, kind: "pose", target: "", usable: false, reason: "配置为不使用该姿势" });
        continue;
      }
      const binding = readGestureBinding(raw);
      if (!binding) {
        out.push({ gesture, kind: "pose", target: "", usable: false, reason: "gestures 配置无效" });
        continue;
      }
      const resolved = resolveGestureTarget(binding.target, binding.kind, expressionNames, poseNames, groups);
      if (!resolved) {
        out.push({
          gesture,
          kind: "pose",
          target: binding.target,
          usable: false,
          reason: `目标不存在：${binding.target}`
        });
        continue;
      }
      out.push({ gesture, kind: resolved.kind, target: resolved.target, usable: true });
      continue;
    }
    const hint = GESTURE_HINTS[gesture];
    const poseHit = poseNames.find((name) => hint.test(name));
    if (poseHit) {
      out.push({ gesture, kind: "pose", target: poseHit, usable: true });
      continue;
    }
    const expressionHit = expressionNames.find((name) => hint.test(name));
    if (expressionHit) {
      out.push({ gesture, kind: "face", target: expressionHit, usable: true });
      continue;
    }
    const motionHit = groups.find((group) => !skipped.has(group) && hint.test(group));
    if (motionHit) {
      out.push({ gesture, kind: "motion", target: motionHit, usable: true });
      continue;
    }
    out.push({
      gesture,
      kind: "pose",
      target: "",
      usable: false,
      reason: "未配置且未找到匹配的表情或动作"
    });
  }
  return out;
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
