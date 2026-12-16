type PetState = "idle" | "listening" | "thinking" | "working" | "speaking" | "error";

interface PresentationAdapter {
  onState(state: PetState): void;
  onEmotion(emotion: Emotion): void;
  onReset(defaultEmotion: Emotion): void;
  clearCache?(): void;
  attention?(): void;
  onGesture?(gesture: Live2dGesture): void;
  dispose(): void;
}

interface PresentationTimer {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

interface PresentationOptions {
  defaultEmotion: Emotion;
  resetDelayMs: () => number;
  timer?: PresentationTimer;
}

interface Presentation {
  setAdapter(adapter: PresentationAdapter | null): void;
  setDefaultEmotion(emotion: Emotion): void;
  beginTurn(): void;
  finish(ok: boolean): void;
  reset(): void;
  isTurnInFlight(): boolean;
  onProgress(phase: string): void;
  onVoiceState(next: string): void;
  onSpeechIdle(): void;
  setEmotion(emotion: Emotion): void;
  onSentenceStart(index: number, emotion: Emotion, gesture?: Live2dGesture): void;
  refreshEmotion(): void;
  clearCache(): void;
  attention(): void;
  state(): PetState;
  currentEmotion(): Emotion;
  dispose(): void;
}

function createPresentation(options: PresentationOptions): Presentation {
  const timer: PresentationTimer = options.timer ?? {
    set: (fn, ms) => globalThis.setTimeout(fn, ms),
    clear: (handle) => globalThis.clearTimeout(handle as never)
  };
  let adapter: PresentationAdapter | null = null;
  let defaultEmotion: Emotion = options.defaultEmotion;
  let state: PetState = "idle";
  let emotion: Emotion = options.defaultEmotion;
  let turnActive = false;
  let resetHandle: unknown = null;
  let hasResetHandle = false;
  let appliedSentenceIndex: number | null = null;
  let appliedSentenceEmotion: Emotion | null = null;
  let appliedSentenceGesture: Live2dGesture | null = null;

  const cancelReset = (): void => {
    if (!hasResetHandle) {
      return;
    }
    timer.clear(resetHandle);
    resetHandle = null;
    hasResetHandle = false;
  };

  const setState = (next: PetState): void => {
    if (state === next) {
      return;
    }
    state = next;
    adapter?.onState(next);
  };

  const emitEmotion = (next: Emotion, force: boolean, cancelTimer: boolean): void => {
    if (cancelTimer) {
      cancelReset();
    }
    if (!force && next === emotion) {
      return;
    }
    emotion = next;
    adapter?.onEmotion(next);
  };

  const scheduleReset = (): void => {
    cancelReset();
    const delay = Math.max(0, options.resetDelayMs());
    resetHandle = timer.set(() => {
      resetHandle = null;
      hasResetHandle = false;
      if (turnActive || state !== "idle") {
        return;
      }
      if (emotion !== defaultEmotion) {
        emotion = defaultEmotion;
        adapter?.onEmotion(defaultEmotion);
      }
    }, delay);
    hasResetHandle = true;
  };

  return {
    setAdapter(next: PresentationAdapter | null): void {
      if (adapter === next) {
        return;
      }
      adapter?.dispose();
      adapter = next;
      if (!next) {
        return;
      }
      next.onState(state);
      next.onEmotion(emotion);
    },
    setDefaultEmotion(next: Emotion): void {
      defaultEmotion = next;
      if (!turnActive && state === "idle") {
        emitEmotion(next, false, true);
      }
    },
    beginTurn(): void {
      turnActive = true;
      appliedSentenceIndex = null;
      appliedSentenceEmotion = null;
      appliedSentenceGesture = null;
      cancelReset();
      setState("thinking");
    },
    finish(ok: boolean): void {
      turnActive = false;
      appliedSentenceIndex = null;
      appliedSentenceEmotion = null;
      appliedSentenceGesture = null;
      if (ok) {
        if (state === "speaking") {
          return;
        }
        setState("idle");
        scheduleReset();
        return;
      }
      cancelReset();
      setState("error");
      setState("idle");
      if (emotion !== defaultEmotion) {
        emotion = defaultEmotion;
        adapter?.onEmotion(defaultEmotion);
      }
    },
    reset(): void {
      turnActive = false;
      appliedSentenceIndex = null;
      appliedSentenceEmotion = null;
      appliedSentenceGesture = null;
      cancelReset();
      state = "idle";
      emotion = defaultEmotion;
      adapter?.onReset(defaultEmotion);
    },
    isTurnInFlight(): boolean {
      return turnActive;
    },
    onProgress(phase: string): void {
      if (phase === "tool_start") {
        if (state === "speaking") {
          return;
        }
        cancelReset();
        setState("working");
        return;
      }
      if (phase === "tool_done") {
        if (state === "working") {
          setState("thinking");
        }
      }
    },
    onVoiceState(next: string): void {
      if (next === "speaking") {
        if (state === "working") {
          return;
        }
        cancelReset();
        setState("speaking");
        return;
      }
      if (next === "thinking") {
        if (state === "working" || state === "speaking") {
          return;
        }
        cancelReset();
        setState("thinking");
        return;
      }
      if (next === "listening") {
        if (state === "working") {
          return;
        }
        cancelReset();
        setState("listening");
        return;
      }
      if (next === "idle") {
        if (state === "working") {
          return;
        }
        if (state !== "idle") {
          setState("idle");
        }
        if (!turnActive) {
          scheduleReset();
        }
      }
    },
    onSpeechIdle(): void {
      if (state === "speaking" || state === "thinking" || state === "listening") {
        cancelReset();
        setState("idle");
      }
      if (!turnActive) {
        scheduleReset();
      }
    },
    setEmotion(next: Emotion): void {
      if (state === "speaking") {
        return;
      }
      emitEmotion(next, false, true);
    },
    onSentenceStart(index: number, next: Emotion, gesture?: Live2dGesture): void {
      const nextGesture = gesture ?? null;
      if (
        appliedSentenceIndex === index &&
        appliedSentenceEmotion === next &&
        appliedSentenceGesture === nextGesture
      ) {
        return;
      }
      const sameEmotion = appliedSentenceIndex === index && appliedSentenceEmotion === next;
      const gestureChanged = Boolean(nextGesture) && (appliedSentenceIndex !== index || appliedSentenceGesture !== nextGesture);
      appliedSentenceIndex = index;
      appliedSentenceEmotion = next;
      appliedSentenceGesture = nextGesture;
      if (!sameEmotion) {
        emitEmotion(next, false, true);
      }
      if (gestureChanged && nextGesture) {
        adapter?.onGesture?.(nextGesture);
      }
    },
    refreshEmotion(): void {
      cancelReset();
      adapter?.onEmotion(emotion);
    },
    clearCache(): void {
      adapter?.clearCache?.();
    },
    attention(): void {
      adapter?.attention?.();
    },
    state(): PetState {
      return state;
    },
    currentEmotion(): Emotion {
      return emotion;
    },
    dispose(): void {
      turnActive = false;
      cancelReset();
      adapter?.dispose();
      adapter = null;
    }
  };
}

(globalThis as unknown as { hoshiPresentation: { createPresentation: typeof createPresentation } }).hoshiPresentation =
  {
    createPresentation
  };
