import type { Live2dBindings, Live2dExpressionLayers } from "@hoshi/shared";
import type { BindFile } from "./bindings";

/** 眼睛/特效类，和脸叠加不互斥 */
const POSE_HINTS = /星星眼|爱心眼|白眼|圈圈眼|眩晕|虎牙|剪刀眼|吐舌|脸红/;
/** 道具/遮挡类，勾选后一直叠着 */
const APPEARANCE_HINTS =
  /眼镜|眼罩|拿刀|拿手机|抱兔子|麦克风|笔芯|飞头|黑眼|脸黑|去水印|刘海透明度|呼气|asmr|物语/;

type LayerKey = keyof Live2dExpressionLayers;

const LAYER_KEYS: readonly LayerKey[] = ["face", "pose", "appearance"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 显式配置优先，取第一个命中的层 */
function readExplicit(value: unknown, pool: Set<string>): Map<string, LayerKey> {
  const out = new Map<string, LayerKey>();
  if (!isRecord(value)) {
    return out;
  }
  for (const key of LAYER_KEYS) {
    const list = value[key];
    if (!Array.isArray(list)) {
      continue;
    }
    for (const item of list) {
      if (typeof item !== "string") {
        continue;
      }
      const name = item.trim();
      if (!name || !pool.has(name) || out.has(name)) {
        continue;
      }
      out.set(name, key);
    }
  }
  return out;
}

/** 情绪绑定用到的表情必须留在脸层，否则切情绪会被姿势层顶掉。 */
export function classifyExpressions(
  names: readonly string[],
  bind: BindFile | null,
  bindings: Live2dBindings
): Live2dExpressionLayers {
  const pool = new Set(names.filter((name) => name.length > 0));
  const explicit = readExplicit(bind?.layers, pool);
  const faceOnly = new Set(Object.values(bindings.emotions));
  const layers: Live2dExpressionLayers = { face: [], pose: [], appearance: [] };
  for (const name of pool) {
    if (faceOnly.has(name)) {
      layers.face.push(name);
      continue;
    }
    const explicitKey = explicit.get(name);
    if (explicitKey) {
      layers[explicitKey].push(name);
      continue;
    }
    if (APPEARANCE_HINTS.test(name)) {
      layers.appearance.push(name);
    } else if (POSE_HINTS.test(name)) {
      layers.pose.push(name);
    } else {
      layers.face.push(name);
    }
  }
  return layers;
}
