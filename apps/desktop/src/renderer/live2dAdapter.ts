interface Live2dAdapterDeps {
  setEmotion: (emotion: string) => void;
  setState: (state: PetState) => void;
  stopMouth: () => void;
  attention?: () => void;
  gesture?: (gesture: Live2dGesture) => void;
}

interface Live2dAdapter extends PresentationAdapter {
  attention(): void;
}

function createLive2dAdapter(deps: Live2dAdapterDeps): Live2dAdapter {
  let disposed = false;
  let state: PetState = "idle";

  return {
    onState(next: PetState): void {
      if (disposed) {
        return;
      }
      if (state === "speaking" && next !== "speaking") {
        deps.stopMouth();
      }
      state = next;
      deps.setState(next);
    },
    onEmotion(emotion: Emotion): void {
      if (disposed) {
        return;
      }
      deps.setEmotion(emotion);
    },
    onReset(defaultEmotion: Emotion): void {
      if (disposed) {
        return;
      }
      deps.stopMouth();
      state = "idle";
      deps.setEmotion(defaultEmotion);
      deps.setState("idle");
    },
    attention(): void {
      if (disposed) {
        return;
      }
      deps.attention?.();
    },
    onGesture(gesture: Live2dGesture): void {
      if (disposed) {
        return;
      }
      deps.gesture?.(gesture);
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      deps.stopMouth();
      state = "idle";
      deps.setState("idle");
    }
  };
}

(globalThis as unknown as { hoshiLive2dAdapter: { createLive2dAdapter: typeof createLive2dAdapter } }).hoshiLive2dAdapter =
  {
    createLive2dAdapter
  };
