import type {
  Live2dCapabilities,
  Live2dManifest,
  Live2dMode,
  Live2dModeSetting,
  Live2dMotionGroup
} from "@hoshi/shared";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildCapabilities, live2dFileUrl, type ModelCapabilities } from "./capabilities";
import { readBind, readDefaults, readFocus, resolveBindings, type BindFile } from "./bindings";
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

function capabilitiesOf(caps: ModelCapabilities): Live2dCapabilities {  const motionGroups: Live2dMotionGroup[] = Object.entries(caps.motionGroups).map(([name, files]) => ({
    name,
    count: files.length,
    sound: files.some((file) => Boolean(file.sound))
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

export function buildLive2dManifest(root: string, requested: Live2dModeSetting = "auto"): Live2dManifest {
  const caps = buildCapabilities(root);
  const bind = readBind(caps.modelFile, caps.id);
  const names = caps.expressions.map((item) => item.name);
  const resolved = resolveBindings(names, Object.keys(caps.motionGroups), bind);
  const idleGroup = resolved.bindings.idleGroup || pickLoopGroup(caps);
  const expressions: Record<string, string> = {};
  const expressionUrls: Record<string, string> = {};
  for (const item of caps.expressions) {
    expressions[item.name] = item.file;
    expressionUrls[item.name] = live2dFileUrl(caps.id, join(dirname(caps.modelFile), item.file));
  }
  const layers = classifyExpressions(names, bind, resolved.bindings);
  return {
    id: caps.id,
    modelUrl: caps.modelUrl,
    poseUrl: caps.poseFile ? live2dFileUrl(caps.id, join(dirname(caps.modelFile), caps.poseFile)) : undefined,
    mode: resolveLive2dMode(bind, caps, requested),
    expressions,
    expressionUrls,
    layers,
    bindings: { ...resolved.bindings, idleGroup },
    suggested: resolved.suggested,
    toggleIds: caps.toggleIds,
    defaults: readDefaults(bind?.defaults),
    focus: readFocus(bind?.focus),
    lipSyncIds: caps.lipSyncIds,
    capabilities: capabilitiesOf(caps)
  };
}
