import { describe, expect, it } from "vitest";
import "./live2dMotion";
import "./live2dDriver";
import "./live2dDriverEmotion";
import "./live2dDriverVts";

const motionLib = (
  globalThis as unknown as {
    hoshiLive2dMotion: {
      createLive2dMotion: () => {
        startAttention(now: number): void;
        release(): void;
        reset(): void;
        sample(input: {
          now: number;
          delta: number;
          elapsed: number;
          state: "idle" | "listening" | "thinking" | "working" | "speaking" | "error";
          reducedMotion: boolean;
        }): {
          yaw: number;
          pitch: number;
          roll: number;
          body: number;
          gazeX: number;
          gazeY: number;
          blink: number;
        };
      };
      resolveFocusIds: (
        available: string[],
        configured?: Partial<Record<"angleX", string>>
      ) => Record<"angleX" | "angleY" | "angleZ" | "eyeX" | "eyeY" | "bodyX", string>;
    };
  }
).hoshiLive2dMotion;

const driverLib = (
  globalThis as unknown as {
    hoshiLive2dDriver: {
      clampParam: (value: number, min: number, max: number) => number;
      framingTransform: (
        mode: "full" | "half" | "close",
        base: { scale: number; width: number; height: number }
      ) => { scale: number; x: number; y: number };
      createLive2dDriver: (mode: "emotion" | "vts") => unknown;
    };
  }
).hoshiLive2dDriver;

function run(
  motion: ReturnType<typeof motionLib.createLive2dMotion>,
  state: "idle" | "thinking" | "speaking",
  frames: number,
  reducedMotion = false
): void {
  for (let i = 0; i < frames; i += 1) {
    motion.sample({ now: i * 16, delta: 0.016, elapsed: i * 0.016, state, reducedMotion });
  }
}

describe("live2d motion", () => {
  it("待机时摆幅很小，思考时转向一侧", () => {
    const idle = motionLib.createLive2dMotion();
    run(idle, "idle", 200);
    const idleValues = idle.sample({
      now: 4000,
      delta: 0.016,
      elapsed: 4,
      state: "idle",
      reducedMotion: false
    });
    expect(Math.abs(idleValues.yaw)).toBeLessThanOrEqual(3.55);

    const thinking = motionLib.createLive2dMotion();
    run(thinking, "thinking", 200);
    const thinkingValues = thinking.sample({
      now: 4000,
      delta: 0.016,
      elapsed: 4,
      state: "thinking",
      reducedMotion: false
    });
    expect(thinkingValues.yaw).toBeGreaterThan(2);
    expect(thinkingValues.roll).toBeLessThan(0);
    expect(thinkingValues.gazeY).toBeGreaterThan(0);
  });

  it("注意力脉冲后自动衰减", () => {
    const motion = motionLib.createLive2dMotion();
    motion.startAttention(0);
    run(motion, "idle", 6);
    const peak = motion.sample({
      now: 96,
      delta: 0.016,
      elapsed: 0.096,
      state: "idle",
      reducedMotion: false
    });
    expect(peak.blink).toBeGreaterThan(0);

    run(motion, "idle", 120);
    const settled = motion.sample({
      now: 2100,
      delta: 0.016,
      elapsed: 2.1,
      state: "idle",
      reducedMotion: false
    });
    expect(settled.blink).toBeLessThan(0.01);
  });

  it("working 专注状态低头偏视并半眨眼", () => {
    const working = motionLib.createLive2dMotion();
    for (let i = 0; i < 200; i += 1) {
      working.sample({
        now: i * 16,
        delta: 0.016,
        elapsed: i * 0.016,
        state: "working",
        reducedMotion: false
      });
    }
    const values = working.sample({
      now: 4000,
      delta: 0.016,
      elapsed: 4,
      state: "working",
      reducedMotion: false
    });
    expect(values.pitch).toBeLessThan(-5);
    expect(values.gazeY).toBeLessThan(-0.2);
    expect(values.blink).toBeGreaterThan(0.1);
    expect(Math.abs(values.body)).toBeLessThan(2);
  });

  it("reduced-motion 压低摆动并关闭兜底眨眼", () => {
    const normal = motionLib.createLive2dMotion();
    run(normal, "speaking", 200);
    const loud = normal.sample({
      now: 4000,
      delta: 0.016,
      elapsed: 4,
      state: "speaking",
      reducedMotion: false
    });

    const calm = motionLib.createLive2dMotion();
    run(calm, "speaking", 200, true);
    const quiet = calm.sample({
      now: 4000,
      delta: 0.016,
      elapsed: 4,
      state: "speaking",
      reducedMotion: true
    });
    expect(Math.abs(quiet.yaw)).toBeLessThan(Math.abs(loud.yaw));
    expect(quiet.blink).toBe(0);
  });

  it("焦点参数按配置、驼峰、大写顺序回退", () => {
    expect(
      motionLib.resolveFocusIds(["ParamAngleX", "PARAM_ANGLE_X"], { angleX: "Custom" }).angleX
    ).toBe("ParamAngleX");
    expect(
      motionLib.resolveFocusIds(["Custom", "ParamAngleX"], { angleX: "Custom" }).angleX
    ).toBe("Custom");
    expect(motionLib.resolveFocusIds(["PARAM_ANGLE_X"]).angleX).toBe("PARAM_ANGLE_X");
    expect(motionLib.resolveFocusIds([]).angleX).toBe("");
    expect(motionLib.resolveFocusIds(["PARAM_EYE_BALL_X"]).eyeX).toBe("PARAM_EYE_BALL_X");
  });
});

describe("live2d driver helpers", () => {
  it("参数夹取到模型范围", () => {
    expect(driverLib.clampParam(5, 0, 1)).toBe(1);
    expect(driverLib.clampParam(-5, 0, 1)).toBe(0);
    expect(driverLib.clampParam(0.4, 0, 1)).toBe(0.4);
    expect(driverLib.clampParam(Number.NaN, 0, 1)).toBe(0);
  });

  it("半身构图在全身基础上放大并下移", () => {
    const base = { scale: 0.5, width: 168, height: 280 };
    const full = driverLib.framingTransform("full", base);
    expect(full).toEqual({ scale: 0.5, x: 84, y: 280 });
    const half = driverLib.framingTransform("half", base);
    expect(half.scale).toBeGreaterThan(full.scale);
    expect(half.y).toBeGreaterThan(full.y);
    expect(half.x).toBe(84);
    const close = driverLib.framingTransform("close", base);
    expect(close.scale).toBeGreaterThan(half.scale);
    expect(close.y).toBeGreaterThan(half.y);
  });

  it("模式驱动已注册", () => {
    expect(driverLib.createLive2dDriver("emotion")).not.toBeNull();
    expect(driverLib.createLive2dDriver("vts")).not.toBeNull();
  });

  it("VTS 驱动可配置并逐帧叠加参数", () => {
    const core = {
      getParameterIndex: (id: string) => (["ParamAngleX", "ParamAngleY", "ParamEyeBallX"].includes(id) ? 1 : -1),
      getParameterMinimumValue: () => -30,
      getParameterMaximumValue: () => 30,
      getParameterDefaultValue: () => 0,
      getParameterValueById: () => 0,
      setParameterValueById: () => {},
      addParameterValueById: () => {},
      getDrawableMaskCounts: () => [],
      getDrawableMasks: () => [],
      _parameterIds: ["ParamAngleX", "ParamAngleY", "ParamEyeBallX"]
    };
    const driver = driverLib.createLive2dDriver("vts") as {
      configure(ctx: unknown): void;
      setState(state: string): void;
      beforeUpdate(now: number, delta: number): void;
      tap(): void;
    };
    const written: string[] = [];
    const scales: number[] = [];
    driver.configure({
      model: {
        x: 0,
        y: 0,
        anchor: { set: () => {} },
        scale: { set: (n: number) => scales.push(n) },
        hitTest: () => [],
        motion: async () => true,
        expression: async () => true,
        internalModel: {
          coreModel: core,
          renderer: {},
          on: () => {},
          motionManager: { definitions: { Idle: [] }, on: () => {} }
        }
      },
      manifest: {
        expressions: {},
        bindings: { emotions: {}, motions: {}, idleGroup: "Idle", tapGroup: "" },
        lipSyncIds: []
      },
      core,
      stage: { width: 168, height: 280, baseScale: 0.3 },
      hasParam: () => true,
      addParam: (id: string) => written.push(id),
      motion: () => {},
      expression: () => {},
      stopMotions: () => {},
      resetExpression: () => {},
      restoreToggles: () => {},
      applyDefaults: () => {},
      framing: () => {}
    });
    driver.setState("speaking");
    driver.beforeUpdate(1000, 0.016);
    driver.tap();
    expect(written).toContain("ParamAngleX");
    expect(scales[0]).toBeGreaterThan(0.3 * 1.4);
  });
});
