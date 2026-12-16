import {
  isEmotion,
  isLive2dGesture,
  type Live2dCapabilities,
  type Live2dExpressionLayers,
  type Live2dGesture,
  type Live2dManifest,
  type Live2dMode,
  type Live2dModeSetting,
  type Live2dMotionGroup,
  type Live2dPreset,
  type Live2dPresetKind,
  type Live2dPresetSource
} from "@hoshi/shared";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildCapabilities, live2dFileUrl, type ModelCapabilities } from "./capabilities";
import {
  readBind,
  readDefaults,
  readFocus,
  resolveBindings,
  resolveGestures,
  type BindFile,
  type ResolvedGesture
} from "./bindings";
import { classifyExpressions } from "./layers";

export {
  findModelFile,
  patchModel3File,
  resolveLive2dFile,
  resolveLive2dRequest
} from "./capabilities";

export function resolveLive2dMode(
  bind: BindFile | null,
  caps: ModelCapabilities,
  requested: Live2dModeSetting
): Live2dMode {
  if (requested === "emotion" || requested === "vts") {
    return requested;
  }
  if (
    bind !== null &&
    ((typeof bind.emotions === "object" && bind.emotions !== null) ||
      (typeof bind.motions === "object" && bind.motions !== null))
  ) {
    return "emotion";
  }
  // VTS 导出的 model3.json 不声明动作/表情，动作与表情放在目录里由 VTube Studio 管理。
  if (!caps.declaredMotions) {
    return "vts";
  }
  if (caps.declaredExpressions) {
    return "emotion";
  }
  const names = caps.expressions.map((item) => item.name);
  const resolved = resolveBindings(names, Object.keys(caps.motionGroups), bind);
  return new Set(Object.values(resolved.suggested.emotions)).size >= 3 ? "emotion" : "vts";
}

function capabilitiesOf(caps: ModelCapabilities): Live2dCapabilities {
  const motionGroups: Live2dMotionGroup[] = Object.entries(caps.motionGroups).map(([name, files]) => ({
    name,
    count: files.length,
    sound: files.some((file) => Boolean(file.sound)),
    loop: files.length > 0 && files.every((file) => file.loop),
    hasLoop: files.some((file) => file.loop)
  }));
  return {
    expressions: caps.expressions.map((item) => item.name),
    motionGroups,
    hitAreas: caps.hitAreas,
    lipSyncIds: caps.lipSyncIds,
    toggleIds: caps.toggleIds,
    hasPhysics: caps.hasPhysics,
    hasPose: caps.hasPose
  };
}

/**
 * 没有 Idle 组时，从带 Loop 的动作里挑一个当待机，避免模型站着不动。
 * VTS 导出的动作常以文件名分组（如 Scene1），Meta.Loop 是唯一线索。
 */
function pickLoopGroup(caps: ModelCapabilities): string {
  const root = dirname(caps.modelFile);
  for (const [group, files] of Object.entries(caps.motionGroups)) {
    const file = files[0]?.file;
    if (!file) {
      continue;
    }
    try {
      const raw = JSON.parse(readFileSync(join(root, file), "utf8")) as { Meta?: { Loop?: unknown } };
      if (raw.Meta?.Loop === true) {
        return group;
      }
    } catch {
      /* 动作文件读不了就跳过 */
    }
  }
  return "";
}

const GESTURE_LABELS: Record<Live2dGesture, string> = {
  heart: "比心",
  comfort: "安抚",
  hold_star: "抱星星",
  lean: "凑近"
};

function expressionPresetCheck(
  name: string,
  expressionData: Record<string, unknown>
): { usable: boolean; reason?: string } {
  if (!Object.prototype.hasOwnProperty.call(expressionData, name)) {
    return { usable: false, reason: "缺少表情文件" };
  }
  const raw = expressionData[name];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { usable: false, reason: "表情数据无法解析" };
  }
  const parameters = (raw as { Parameters?: unknown }).Parameters;
  if (!Array.isArray(parameters) || parameters.length === 0) {
    return { usable: false, reason: "表情数据无法解析" };
  }
  return { usable: true };
}

function buildPresets(
  layers: Live2dExpressionLayers,
  bindings: { emotions: Partial<Record<string, string>> },
  gestures: readonly ResolvedGesture[],
  expressionData: Record<string, unknown>
): Live2dPreset[] {
  const presets: Live2dPreset[] = [];
  const emotionsByTarget = new Map<string, string[]>();
  for (const [emotion, target] of Object.entries(bindings.emotions)) {
    if (!target) {
      continue;
    }
    const list = emotionsByTarget.get(target) ?? [];
    list.push(emotion);
    emotionsByTarget.set(target, list);
  }
  for (const [target, emotions] of emotionsByTarget) {
    const check = expressionPresetCheck(target, expressionData);
    presets.push({
      id: `face:emotion:${target}`,
      label: target,
      kind: "face",
      target,
      source: "emotion",
      trigger: emotions.join(","),
      usable: check.usable,
      ...(check.reason ? { reason: check.reason } : {}),
      defaultEnabled: check.usable
    });
  }
  for (const target of layers.pose) {
    const check = expressionPresetCheck(target, expressionData);
    presets.push({
      id: `pose:idle:${target}`,
      label: target,
      kind: "pose",
      target,
      source: "idlePose",
      trigger: "",
      usable: check.usable,
      ...(check.reason ? { reason: check.reason } : {}),
      defaultEnabled: check.usable
    });
  }
  for (const item of gestures) {
    let usable = item.usable;
    let reason = item.reason;
    if (usable && (item.kind === "face" || item.kind === "pose")) {
      const check = expressionPresetCheck(item.target, expressionData);
      usable = check.usable;
      reason = check.reason;
    }
    presets.push({
      id: `gesture:${item.gesture}`,
      label: `${GESTURE_LABELS[item.gesture]}${item.target ? ` → ${item.target}` : ""}`,
      kind: item.kind,
      target: item.target,
      source: "gesture",
      trigger: item.gesture,
      usable,
      ...(reason ? { reason } : {}),
      defaultEnabled: usable
    });
  }
  return presets;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readVarietyGroups(value: unknown, groups: readonly string[]): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const name = item.trim();
    if (!name || seen.has(name) || !groups.includes(name)) {
      continue;
    }
    seen.add(name);
    out.push(name);
  }
  return out;
}

function mergeExplicitPresets(
  derived: readonly Live2dPreset[],
  raw: unknown,
  expressionData: Record<string, unknown>,
  groups: readonly string[]
): Live2dPreset[] {
  const list = derived.map((item) => ({ ...item }));
  const indexById = new Map(list.map((item, index) => [item.id, index]));
  if (!Array.isArray(raw)) {
    return list;
  }
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) {
      continue;
    }
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!id) {
      continue;
    }
    if (seen.has(id)) {
      const existingIndex = indexById.get(id);
      if (existingIndex !== undefined) {
        const dup = list[existingIndex]!;
        list[existingIndex] = {
          ...dup,
          usable: false,
          reason: "预设 id 重复",
          defaultEnabled: false
        };
      }
      continue;
    }
    seen.add(id);
    const base = indexById.has(id) ? list[indexById.get(id)!]! : null;
    const kind: Live2dPresetKind =
      entry.kind === undefined ? base?.kind ?? "face" : entry.kind === "face" || entry.kind === "pose" || entry.kind === "motion" ? entry.kind : base?.kind ?? "face";
    const source: Live2dPresetSource =
      entry.source === undefined
        ? base?.source ?? "emotion"
        : entry.source === "emotion" || entry.source === "gesture" || entry.source === "idlePose"
          ? entry.source
          : base?.source ?? "emotion";
    const target =
      typeof entry.target === "string" ? entry.target.trim() : base?.target ?? "";
    const label =
      typeof entry.label === "string" && entry.label.trim()
        ? entry.label.trim()
        : base?.label ?? target ?? id;
    let trigger = source === "idlePose" ? "" : typeof entry.trigger === "string" ? entry.trigger.trim() : base?.trigger ?? "";
    const defaultEnabled =
      typeof entry.defaultEnabled === "boolean" ? entry.defaultEnabled : base?.defaultEnabled ?? true;
    const reasons: string[] = [];
    if (!base && entry.kind === undefined) {
      reasons.push("缺少 kind");
    }
    if (entry.kind !== undefined && entry.kind !== "face" && entry.kind !== "pose" && entry.kind !== "motion") {
      reasons.push("kind 必须为 face/pose/motion");
    }
    if (!base && entry.source === undefined) {
      reasons.push("缺少 source");
    }
    if (entry.source !== undefined && entry.source !== "emotion" && entry.source !== "gesture" && entry.source !== "idlePose") {
      reasons.push("source 必须为 emotion/gesture/idlePose");
    }
    if (entry.defaultEnabled !== undefined && typeof entry.defaultEnabled !== "boolean") {
      reasons.push("defaultEnabled 必须为布尔值");
    }
    if (!target) {
      reasons.push("缺少目标");
    } else if (kind === "face" || kind === "pose") {
      const check = expressionPresetCheck(target, expressionData);
      if (!check.usable) {
        reasons.push(check.reason ?? "表情不可用");
      }
    } else if (!groups.includes(target)) {
      reasons.push(`动作组不存在：${target}`);
    }
    if (source === "emotion" && target) {
      const tokens = trigger
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
      if (tokens.length === 0) {
        reasons.push("缺少情绪触发词");
      } else if (tokens.some((item) => !isEmotion(item))) {
        reasons.push(`未知情绪：${tokens.find((item) => !isEmotion(item)) ?? ""}`);
      } else {
        trigger = tokens.join(",");
      }
    } else if (source === "gesture" && !isLive2dGesture(trigger)) {
      reasons.push(`未知手势触发词：${trigger || "空"}`);
    }
    const usable = reasons.length === 0;
    const preset: Live2dPreset = {
      id,
      label,
      kind,
      target,
      source,
      trigger,
      usable,
      ...(usable ? {} : { reason: reasons.join("；") }),
      defaultEnabled: usable ? defaultEnabled : false
    };
    if (base) {
      list[indexById.get(id)!] = preset;
    } else {
      indexById.set(id, list.length);
      list.push(preset);
    }
  }
  const gestureTriggers = new Set<string>();
  return list.map((item) => {
    if (item.source !== "gesture") {
      return item;
    }
    if (!item.usable) {
      return item;
    }
    if (item.trigger && gestureTriggers.has(item.trigger)) {
      return { ...item, usable: false, reason: "同一手势已有预设" };
    }
    if (item.trigger) {
      gestureTriggers.add(item.trigger);
    }
    return item;
  });
}

export function buildLive2dManifest(root: string, requested: Live2dModeSetting = "auto"): Live2dManifest {
  const caps = buildCapabilities(root);
  const bind = readBind(caps.modelFile, caps.id);
  const names = caps.expressions.map((item) => item.name);
  const resolved = resolveBindings(names, Object.keys(caps.motionGroups), bind);
  const idleGroup = resolved.bindings.idleGroup || pickLoopGroup(caps);
  const expressions: Record<string, string> = {};
  const expressionUrls: Record<string, string> = {};
  const expressionData: Record<string, unknown> = {};
  const modelDir = dirname(caps.modelFile);
  for (const item of caps.expressions) {
    expressions[item.name] = item.file;
    expressionUrls[item.name] = live2dFileUrl(caps.id, join(modelDir, item.file));
    try {
      expressionData[item.name] = JSON.parse(readFileSync(join(modelDir, item.file), "utf8")) as unknown;
    } catch {
      /* 表情文件读不了就留给渲染层按 URL 再取 */
    }
  }
  const layers = classifyExpressions(names, bind, resolved.bindings);
  const gestures = resolveGestures(
    names,
    layers.pose,
    Object.keys(caps.motionGroups),
    bind,
    [idleGroup, resolved.bindings.tapGroup]
  );
  const groupNames = Object.keys(caps.motionGroups);
  const derivedPresets = buildPresets(layers, resolved.bindings, gestures, expressionData);
  const presets = mergeExplicitPresets(derivedPresets, bind?.presets, expressionData, groupNames);
  const varietyGroups = readVarietyGroups(bind?.varietyGroups, groupNames);
  return {
    id: caps.id,
    modelUrl: caps.modelUrl,
    poseUrl: caps.poseFile ? live2dFileUrl(caps.id, join(dirname(caps.modelFile), caps.poseFile)) : undefined,
    mode: resolveLive2dMode(bind, caps, requested),
    expressions,
    expressionUrls,
    expressionData,
    layers,
    bindings: { ...resolved.bindings, idleGroup },
    suggested: resolved.suggested,
    toggleIds: caps.toggleIds,
    defaults: readDefaults(bind?.defaults),
    focus: readFocus(bind?.focus),
    lipSyncIds: caps.lipSyncIds,
    capabilities: capabilitiesOf(caps),
    presets,
    ...(varietyGroups !== undefined ? { varietyGroups } : {})
  };
}
