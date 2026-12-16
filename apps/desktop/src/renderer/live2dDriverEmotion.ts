function createEmotionDriver(): Live2dDriver {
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
  let emotion = "normal";
  let gesture = "";
  let state: Live2dDriverState = "idle";
  let elapsed = 0;
  let focus = { angleX: "", angleY: "", angleZ: "", eyeX: "", eyeY: "", bodyX: "" };
  let base: Live2dFramingBase = { scale: 1, width: 1, height: 1 };
  let current: Live2dFramingTransform = { scale: 1, x: 0, y: 0 };
  let target: Live2dFramingTransform = { scale: 1, x: 0, y: 0 };
  let override: Live2dFramingSetting = "auto";
  let appliedExpression = "";
  let expressionActive = false;
  let paused = false;

  const targetMode = (): Live2dFramingMode => {
    if (override !== "auto") {
      return override;
    }
    return "half";
  };

  const retarget = (): void => {
    target = framingOf(targetMode(), base);
  };

  const animate = (delta: number): void => {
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

  const applyBlink = (core: Live2dDriverParamCore, amount: number): void => {
    const closure = Math.max(0, Math.min(1, amount)) * 0.95;
    for (const id of ["ParamEyeLOpen", "PARAM_EYE_L_OPEN", "ParamEyeROpen", "PARAM_EYE_R_OPEN"]) {
      if (core.getParameterIndex(id) < 0) {
        continue;
      }
      core.setParameterValueById(id, Math.min(core.getParameterValueById(id), 1 - closure));
    }
  };

  const pickedEmotion = (): { picked: string; expression: string; group: string } => {
    if (!ctx) {
      return { picked: "", expression: "", group: "" };
    }
    const bindings = ctx.manifest.bindings;
    const available = new Set<string>([
      ...Object.keys(bindings.emotions ?? {}),
      ...Object.keys(bindings.motions ?? {}),
      "normal"
    ]);
    const picked = pickEmotion(emotion, [...available]);
    return {
      picked,
      expression: bindings.emotions[picked] ?? "",
      group: bindings.motions[picked] ?? ""
    };
  };

  const applyExpression = (force: boolean): void => {
    if (!ctx) {
      return;
    }
    const { expression } = pickedEmotion();
    const preset = ctx.manifest.presets?.find(
      (item) => item.kind === "face" && item.source === "emotion" && item.target === expression
    );
    const expressionOn =
      !!expression &&
      (!preset || (preset.usable && (ctx.auto?.presets?.[preset.id] ?? preset.defaultEnabled)));
    if (expressionOn) {
      if (force || !expressionActive || appliedExpression !== expression) {
        ctx.expression(expression);
        appliedExpression = expression;
        expressionActive = true;
      }
      return;
    }
    if (force || expressionActive) {
      ctx.resetExpression();
      ctx.restoreToggles();
      ctx.applyDefaults();
      appliedExpression = "";
      expressionActive = false;
    }
  };

  const applyMotion = (force: boolean): void => {
    if (!ctx) {
      return;
    }
    const { group } = pickedEmotion();
    const idle = ctx.manifest.bindings.idleGroup;
    if (group && group !== idle) {
      if (!force && gesture === group) {
        return;
      }
      gesture = group;
      ctx.motion(group, 3, "emotion");
      return;
    }
    if (!gesture) {
      return;
    }
    gesture = "";
    ctx.stopMotions("emotion");
    if (idle) {
      ctx.motion(idle, 1, "emotion");
    }
  };

  return {
    configure(next: Live2dDriverContext): void {
      ctx = next;
      gesture = "";
      elapsed = 0;
      paused = false;
      appliedExpression = "";
      expressionActive = false;
      motion.reset();
      const raw = next.core._parameterIds ?? [];
      const ids = raw.filter((id): id is string => typeof id === "string" && id.length > 0);
      focus = lib.hoshiLive2dMotion.resolveFocusIds(ids, next.manifest.focus);
      base = { scale: next.stage.baseScale, width: next.stage.width, height: next.stage.height };
      current = framingOf(targetMode(), base);
      retarget();
      applyExpression(true);
      applyMotion(true);
    },
    setState(next: Live2dDriverState): void {
      state = next;
      retarget();
    },
    emotion(next: string): void {
      if (!ctx) {
        emotion = next;
        return;
      }
      if (next === emotion) {
        return;
      }
      emotion = next;
      applyExpression(true);
      applyMotion(true);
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
      if (group) {
        ctx.motion(group, 3, "tap");
      }
    },
    hit(name: string): boolean {
      if (!ctx) {
        return false;
      }
      const groups = ctx.model.internalModel.motionManager.definitions ?? {};
      if (!(name in groups)) {
        return false;
      }
      ctx.motion(name, 3, "tap");
      return true;
    },
    setAuto(toggles: Live2dAutoToggles): void {
      if (!ctx) {
        return;
      }
      ctx.auto = toggles;
      applyExpression(false);
    },
    refreshExpression(): void {
      if (!ctx) {
        return;
      }
      applyExpression(true);
    },
    setFraming(mode: Live2dFramingSetting): void {
      override = mode;
      retarget();
    },
    setStage(stage: { width: number; height: number; baseScale: number }): void {
      base = { scale: stage.baseScale, width: stage.width, height: stage.height };
      retarget();
    },
    setPaused(next: boolean): void {
      paused = next;
    },
    isFramingSettled(): boolean {
      return (
        Math.abs(current.scale - target.scale) < 1e-3 &&
        Math.abs(current.x - target.x) < 0.5 &&
        Math.abs(current.y - target.y) < 0.5
      );
    },
    beforeUpdate(now: number, delta: number): void {
      if (!ctx) {
        return;
      }
      if (paused) {
        animate(delta);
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
      animate(delta);
    },
    dispose(): void {
      ctx = null;
      gesture = "";
      appliedExpression = "";
      expressionActive = false;
      motion.reset();
    }
  };
}

(globalThis as unknown as {
  hoshiLive2dDriver: { registerLive2dDriver: typeof registerLive2dDriver };
}).hoshiLive2dDriver.registerLive2dDriver("emotion", createEmotionDriver);
