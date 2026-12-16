import type { Emotion } from "./emotion";

export const LIVE2D_GESTURES = ["heart", "comfort", "hold_star", "lean"] as const;
export type Live2dGesture = (typeof LIVE2D_GESTURES)[number];

export function isLive2dGesture(value: unknown): value is Live2dGesture {
  return typeof value === "string" && (LIVE2D_GESTURES as readonly string[]).includes(value);
}

export type Live2dPresetKind = "face" | "pose" | "motion";
export type Live2dPresetSource = "emotion" | "gesture" | "idlePose";

export interface Live2dPreset {
  id: string;
  label: string;
  kind: Live2dPresetKind;
  target: string;
  source: Live2dPresetSource;
  /** emotion 为情感名，gesture 为姿势词，idlePose 为空串 */
  trigger: string;
  usable: boolean;
  reason?: string;
  defaultEnabled: boolean;
}

export interface Live2dBindings {
  emotions: Partial<Record<Emotion, string>>;
  motions: Partial<Record<Emotion, string>>;
  idleGroup: string;
  tapGroup: string;
}

/** 视线/头部参数名覆盖：VTS 模型常用 AngleX 而不是 ParamAngleX */
export interface Live2dFocusIds {
  angleX: string;
  angleY: string;
  angleZ: string;
  eyeX: string;
  eyeY: string;
  bodyX: string;
}

/** emotion：按情感切表情/动作；vts：状态驱动的参数动画，不依赖情感差分 */
export type Live2dMode = "emotion" | "vts";

export interface Live2dMotionGroup {
  name: string;
  count: number;
  sound: boolean;
  /** 组内动作的 motion3 Meta.Loop 全为 true */
  loop?: boolean;
  /** 组内任一动作为循环 */
  hasLoop?: boolean;
}

/** 表情按用途分层：脸、姿势/眼神特效、常驻外观道具 */
export interface Live2dExpressionLayers {
  face: string[];
  pose: string[];
  appearance: string[];
}

export interface Live2dCapabilities {
  expressions: string[];
  motionGroups: Live2dMotionGroup[];
  hitAreas: string[];
  lipSyncIds: string[];
  toggleIds: string[];
  hasPhysics: boolean;
  hasPose: boolean;
}

export interface Live2dManifest {
  /** 模型目录，用于渲染层去重 */
  id: string;
  modelUrl: string;
  /** pose3.json 的 URL；pixi 不加载部件姿势组，由渲染层自行处理 */
  poseUrl?: string;
  /** 实际生效的模式，来自自动判定或设置覆盖 */
  mode: Live2dMode;
  expressions: Record<string, string>;
  /** 表情文件的绝对 URL，渲染层分层叠加时按需取 JSON */
  expressionUrls?: Record<string, string>;
  /** 表情 JSON 原文，随 manifest 下发，渲染层不必再请求文件 */
  expressionData?: Record<string, unknown>;
  /** 每个表情属于哪一层 */
  layers?: Live2dExpressionLayers;
  /** 实际生效的绑定：显式配置优先，否则取白名单命中 */
  bindings: Live2dBindings;
  /** 仅按名字推测的结果，给设置页与调试看，运行时不用 */
  suggested: Live2dBindings;
  /** 表情里会改写的参数名；默认值由渲染层从 moc 读 */
  toggleIds: string[];
  /** 静态开关的固定值，覆盖 moc 默认值 */
  defaults: Record<string, number>;
  focus: Live2dFocusIds;
  lipSyncIds: string[];
  capabilities: Live2dCapabilities;
  presets: Live2dPreset[];
  /** 显式指定可参与随机待机动作的动作组白名单 */
  varietyGroups?: string[];
}

export type Live2dManifestResult =
  | { ok: true; manifest: Live2dManifest }
  | { ok: false; error: string };
