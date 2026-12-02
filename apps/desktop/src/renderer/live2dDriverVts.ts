function createVtsDriver(): Live2dDriver {
  const lib = (
    globalThis as unknown as {
      hoshiLive2dMotion: {
        createLive2dMotion: typeof createLive2dMotion;
        createBlink: typeof createBlink;
        resolveFocusIds: typeof resolveFocusIds;
      };
      hoshiLive2dDriver: { framingTransform: typeof framingTransform; pickDriverEmotion: typeof pickDriverEmotion };
    }
  );
  const motion = lib.hoshiLive2dMotion.createLive2dMotion();
  const blink = lib.hoshiLive2dMotion.createBlink();
  const framingOf = lib.hoshiLive2dDriver.framingTransform;
  const pickEmotion = lib.hoshiLive2dDriver.pickDriverEmotion;
  let ctx: Live2dDriverContext | null = null;
  let state: Live2dDriverState = "idle";
  let elapsed = 0;
  let base: Live2dFramingBase = { scale: 1, width: 1, height: 1 };
  let focus = { angleX: "", angleY: "", angleZ: "", eyeX: "", eyeY: "", bodyX: "" };
  let current: Live2dFramingTransform = { scale: 1, x: 0, y: 0 };
  let target: Live2dFramingTransform = { scale: 1, x: 0, y: 0 };
  let override: Live2dFramingSetting = "auto";

  const parameterIds = (core: Live2dDriverParamCore): string[] => {
    const raw = core._parameterIds ?? [];
    const ids: string[] = [];
    for (const id of raw) {
      if (typeof id === "string" && id.length > 0) {
        ids.push(id);
      }
    }
    return ids;
  };

  const applyBlink = (core: Live2dDriverParamCore, amount: number): void => {
    const closure = Math.max(0, Math.min(1, amount)) * 0.95;
    for (const pair of [
      ["ParamEyeLOpen", "PARAM_EYE_L_OPEN"],
      ["ParamEyeROpen", "PARAM_EYE_R_OPEN"]
    ]) {
      for (const id of pair) {
        const index = core.getParameterIndex(id);
        if (!(index >= 0)) {
          continue;
        }
        const open = Math.min(core.getParameterValueById(id), 1 - closure);
        core.setParameterValueById(id, open);
        break;
      }
    }
  };

  const retargetFraming = (): void => {
    const mode: Live2dFramingMode = override !== "auto" ? override : "half";
    target = framingOf(mode, base);
  };

  const animateFraming = (delta: number): void => {
    if (!ctx) {
      return;
    }
    const step = 1 - Math.exp(-Math.max(0, delta) / 0.18);
    current.scale += (target.scale - current.scale) * step;
    current.y += (target.y - current.y) * step;
    current.x += (target.x - current.x) * step;
    ctx.model.scale.set(current.scale);
    ctx.model.x = current.x;
    ctx.model.y = current.y;
  };

  return {
    configure(next: Live2dDriverContext): void {
      ctx = next;
      elapsed = 0;
      motion.reset();
      focus = lib.hoshiLive2dMotion.resolveFocusIds(parameterIds(next.core), next.manifest.focus);
      base = { scale: next.stage.baseScale, width: next.stage.width, height: next.stage.height };
      current = framingOf("half", base);
      target = { ...current };
      retargetFraming();
    },
    setState(next: Live2dDriverState): void {
      state = next;
      retargetFraming();
    },
    emotion(next: string): void {
      if (!ctx) {
        return;
      }
      const available = new Set<string>([
        ...Object.keys(ctx.manifest.bindings.emotions ?? {}),
        ...Object.keys(ctx.manifest.bindings.motions ?? {}),
        "normal"
      ]);
      const expression = ctx.manifest.bindings.emotions[pickEmotion(next, [...available])] ?? "";
      if (!expression) {
        return;
      }
      void ctx.model.expression(expression).catch(() => {});
    },
    attention(): void {
      motion.startAttention(performance.now());
    },
    look(x: number, y: number): void {
      motion.setLook(x, y);
    },
    tap(): void {
      if (!ctx) {
        return;
      }
      motion.startAttention(performance.now());
      const group = ctx.manifest.bindings.tapGroup;
      if (group && group !== ctx.manifest.bindings.idleGroup) {
        ctx.motion(group, 3);
        return;
      }
      const idle = ctx.manifest.bindings.idleGroup;
      if (idle) {
        ctx.motion(idle, 2);
      }
    },
    hit(name: string): boolean {
      if (!ctx) {
        return false;
      }
      motion.startAttention(performance.now());
      const groups = ctx.model.internalModel.motionManager.definitions ?? {};
      const group = name in groups ? name : ctx.manifest.bindings.tapGroup;
      if (!group || group === ctx.manifest.bindings.idleGroup) {
        return false;
      }
      ctx.motion(group, 3);
      return true;
    },
    setAuto(toggles: Live2dAutoToggles): void {
      if (ctx) {
        ctx.auto = toggles;
      }
    },
    setFraming(mode: Live2dFramingSetting): void {
      override = mode;
      retargetFraming();
    },
    beforeUpdate(now: number, delta: number): void {
      if (!ctx) {
        return;
      }
      elapsed += delta;
      const values = motion.sample({
        now,
        delta,
        elapsed,
        state,
        reducedMotion: globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
      });
      if (ctx.auto?.head !== false) {
        if (focus.angleX) {
          ctx.addParam(focus.angleX, values.yaw);
        }
        if (focus.angleY) {
          ctx.addParam(focus.angleY, values.pitch);
        }
        if (focus.angleZ) {
          ctx.addParam(focus.angleZ, values.roll);
        }
        if (focus.eyeX) {
          ctx.addParam(focus.eyeX, values.gazeX);
        }
        if (focus.eyeY) {
          ctx.addParam(focus.eyeY, values.gazeY);
        }
      }
      if (ctx.auto?.body !== false && focus.bodyX) {
        ctx.addParam(focus.bodyX, values.body);
      }
      if (ctx.auto?.blink !== false) {
        applyBlink(ctx.core, Math.max(values.blink, blink.sample(now)));
      }
      animateFraming(delta);
    },
    dispose(): void {
      motion.reset();
      ctx = null;
    }
  };
}

(globalThis as unknown as {
  hoshiLive2dDriver: { registerLive2dDriver: typeof registerLive2dDriver };
}).hoshiLive2dDriver.registerLive2dDriver("vts", createVtsDriver);
