type Live2dMotionState = "idle" | "listening" | "thinking" | "working" | "speaking" | "error";
interface Live2dMotionValues {
  yaw: number;
  pitch: number;
  roll: number;
  body: number;
  gazeX: number;
  gazeY: number;
  blink: number;
}

interface Live2dMotionInput {
  now: number;
  delta: number;
  elapsed: number;
  state: Live2dMotionState;
  reducedMotion: boolean;
}

/** 光标跟随权重：眼睛全量、头部分量、身体更少，接近 VTS 的默认跟随手感 */
const LOOK_EYE = 1;
const LOOK_HEAD_YAW = 20;
const LOOK_HEAD_PITCH = 14;
const LOOK_ROLL = 4;
const LOOK_BODY = 7;

const ATTENTION_SECONDS = 0.9;
const TAP_CURVE: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [0.12, -1],
  [0.32, 0.42],
  [0.7, 0],
  [0.9, 0]
];
const EYE_CURVE: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [0.09, 1],
  [0.16, 1],
  [0.35, 0],
  [0.4, 0]
];
const MOTION_KEYS: ReadonlyArray<keyof Live2dMotionValues> = [
  "yaw",
  "pitch",
  "roll",
  "body",
  "gazeX",
  "gazeY",
  "blink"
];

function smoothCurve(t: number, points: ReadonlyArray<readonly [number, number]>): number {
  for (let i = 1; i < points.length; i += 1) {
    const end = points[i]!;
    const previous = points[i - 1]!;
    if (t <= end[0]) {
      const span = end[0] - previous[0];
      const ratio = span <= 0 ? 1 : Math.max(0, Math.min(1, (t - previous[0]) / span));
      const eased = ratio * ratio * (3 - 2 * ratio);
      return previous[1] + (end[1] - previous[1]) * eased;
    }
  }
  return points[points.length - 1]![1];
}

function createLive2dMotion(): {
  startAttention(now: number): void;
  release(): void;
  reset(): void;
  setLook(x: number, y: number): void;
  sample(input: Live2dMotionInput): Live2dMotionValues;
} {
  let attentionAt: number | null = null;
  const look = { x: 0, y: 0, active: false };
  const values: Live2dMotionValues = {
    yaw: 0,
    pitch: 0,
    roll: 0,
    body: 0,
    gazeX: 0,
    gazeY: 0,
    blink: 0
  };
  const zero = (): void => {
    for (const key of MOTION_KEYS) {
      values[key] = 0;
    }
  };

  return {
    startAttention(now: number): void {
      attentionAt = now;
    },
    release(): void {
      attentionAt = null;
    },
    reset(): void {
      attentionAt = null;
      look.x = 0;
      look.y = 0;
      look.active = false;
      zero();
    },
    setLook(x: number, y: number): void {
      look.x = Math.max(-1, Math.min(1, x));
      look.y = Math.max(-1, Math.min(1, y));
      look.active = look.x !== 0 || look.y !== 0;
    },
    sample(input: Live2dMotionInput): Live2dMotionValues {
      const { now, delta, elapsed, state, reducedMotion } = input;
      const age =
        attentionAt === null ? Number.POSITIVE_INFINITY : Math.max(0, (now - attentionAt) / 1000);
      if (age > ATTENTION_SECONDS) {
        attentionAt = null;
      }
      const tap = age <= ATTENTION_SECONDS ? smoothCurve(age, TAP_CURVE) : 0;
      const eye = age <= 0.4 ? smoothCurve(age, EYE_CURVE) : 0;
      const speaking = state === "speaking";
      const thinking = state === "thinking";
      const listening = state === "listening";
      const working = state === "working";
      const damp = reducedMotion ? 0.35 : 1;
      const cycle = reducedMotion ? 0 : elapsed;
      const lookYaw = look.active ? look.x * LOOK_HEAD_YAW : 0;
      const lookPitch = look.active ? look.y * LOOK_HEAD_PITCH : 0;
      const target: Live2dMotionValues = working
        ? {
            yaw: (1.5 + Math.sin(cycle * 0.55) * 0.7) * damp + lookYaw,
            pitch: (-8 + Math.sin(cycle * 0.8) * 0.9 + tap * 12) * damp + lookPitch,
            roll:
              (-2.5 + Math.sin(cycle * 0.4) * 0.4) * damp +
              tap * 2 * damp +
              (look.active ? look.x * LOOK_ROLL : 0),
            body: (Math.sin(cycle * 0.55) * 0.55 + tap * 1.8) * damp + (look.active ? look.x * LOOK_BODY : 0),
            gazeX: 0.14 + Math.sin(cycle * 0.4) * 0.03 + (look.active ? look.x * LOOK_EYE : 0),
            gazeY: -0.28 + (look.active ? look.y * LOOK_EYE : 0),
            blink: reducedMotion ? 0 : 0.16
          }
        : {
            yaw:
              (thinking ? 5 + Math.sin(elapsed * 0.45) * 0.8 : Math.sin(elapsed * 0.75) * (speaking ? 9 : 3.5)) *
                damp +
              lookYaw,
            pitch: ((thinking ? -5 : listening ? 3.5 : Math.sin(elapsed * 1.1) * 2.5) + tap * 12) * damp + lookPitch,
            roll:
              (thinking
                ? -8 + Math.sin(elapsed * 0.35) * 0.7
                : Math.sin(elapsed * 0.65) * (speaking ? 6 : 2.5)) * damp +
              tap * 2 * damp +
              (look.active ? look.x * LOOK_ROLL : 0),
            body:
              (Math.sin(elapsed * 0.75) * (speaking ? 4 : 2.5) + tap * 2) * damp +
              (look.active ? look.x * LOOK_BODY : 0),
            gazeX: (thinking ? 0.3 + Math.sin(elapsed * 0.4) * 0.035 : 0) + (look.active ? look.x * LOOK_EYE : 0),
            gazeY: (thinking ? 0.18 : age < ATTENTION_SECONDS ? 0.1 : 0) + (look.active ? look.y * LOOK_EYE : 0),
            blink: reducedMotion ? 0 : eye
          };
      const attentionTau = age < ATTENTION_SECONDS ? 0.055 : 0.22;
      for (const key of MOTION_KEYS) {
        const tau = key === "blink" ? 0.035 : attentionTau;
        const step = 1 - Math.exp(-Math.max(0, delta) / tau);
        values[key] += (target[key] - values[key]) * step;
      }
      return values;
    }
  };
}

/**
 * 焦点参数通常只有一套命名，但 VTS 导出多为 ParamAngleX，旧版 Cubism 2 模板用 PARAM_ANGLE_X。
 * 依次尝试：显式配置 → 驼峰 → 大写下划线；都没有就返回空串，调用方据此跳过。
 */
function resolveFocusIds(
  available: readonly string[],
  configured: Partial<Record<"angleX" | "angleY" | "angleZ" | "eyeX" | "eyeY" | "bodyX", string>> | undefined
): Record<"angleX" | "angleY" | "angleZ" | "eyeX" | "eyeY" | "bodyX", string> {
  const pool = new Set(available);
  const candidates: Record<"angleX" | "angleY" | "angleZ" | "eyeX" | "eyeY" | "bodyX", readonly string[]> = {
    angleX: [configured?.angleX ?? "", "ParamAngleX", "PARAM_ANGLE_X"],
    angleY: [configured?.angleY ?? "", "ParamAngleY", "PARAM_ANGLE_Y"],
    angleZ: [configured?.angleZ ?? "", "ParamAngleZ", "PARAM_ANGLE_Z"],
    eyeX: [configured?.eyeX ?? "", "ParamEyeBallX", "PARAM_EYE_BALL_X"],
    eyeY: [configured?.eyeY ?? "", "ParamEyeBallY", "PARAM_EYE_BALL_Y"],
    bodyX: [configured?.bodyX ?? "", "ParamBodyAngleX", "PARAM_BODY_ANGLE_X"]
  };
  const out = {} as Record<"angleX" | "angleY" | "angleZ" | "eyeX" | "eyeY" | "bodyX", string>;
  for (const key of Object.keys(candidates) as Array<keyof typeof candidates>) {
    out[key] = candidates[key].find((id) => id.length > 0 && pool.has(id)) ?? "";
  }
  return out;
}

/** 周期性眨眼：播放动作时 SDK 会跳过 eyeBlink，需要自己补。 */
function createBlink(): { sample(now: number): number } {
  let next = 0;
  let start = -1;
  return {
    sample(now: number): number {
      if (start < 0 && now >= next) {
        start = now;
        next = now + 2600 + Math.random() * 3000;
      }
      if (start < 0) {
        return 0;
      }
      const t = (now - start) / 1000;
      if (t >= 0.18) {
        start = -1;
        return 0;
      }
      return t < 0.09 ? t / 0.09 : (0.18 - t) / 0.09;
    }
  };
}

const globalScope = globalThis as unknown as {
  hoshiLive2dMotion: {
    createLive2dMotion: typeof createLive2dMotion;
    createBlink: typeof createBlink;
    resolveFocusIds: typeof resolveFocusIds;
    smoothCurve: typeof smoothCurve;
  };
};
globalScope.hoshiLive2dMotion = { createLive2dMotion, createBlink, resolveFocusIds, smoothCurve };
