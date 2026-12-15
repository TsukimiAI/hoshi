interface SpriteAdapterDeps {
  img: HTMLImageElement;
  load: (emotion: Emotion) => Promise<string>;
  onError?: (error: unknown) => void;
}

interface SpriteAdapter extends PresentationAdapter {
  invalidate(emotion: Emotion): void;
  clearCache(): void;
}

function createSpriteAdapter(deps: SpriteAdapterDeps): SpriteAdapter {
  const cache = new Map<Emotion, string>();
  let seq = 0;
  let disposed = false;
  let current: Emotion | null = null;

  const applySrc = (emotion: Emotion, src: string): void => {
    deps.img.hidden = false;
    deps.img.src = src;
    deps.img.alt = emotion;
  };

  const show = (emotion: Emotion): void => {
    if (disposed) {
      return;
    }
    seq += 1;
    const token = seq;
    current = emotion;
    const cached = cache.get(emotion);
    if (cached) {
      applySrc(emotion, cached);
      return;
    }
    void deps
      .load(emotion)
      .then((dataUrl) => {
        if (disposed || token !== seq || current !== emotion) {
          return;
        }
        cache.set(emotion, dataUrl);
        applySrc(emotion, dataUrl);
      })
      .catch((error: unknown) => {
        if (disposed || token !== seq) {
          return;
        }
        deps.onError?.(error);
      });
  };

  return {
    onState(): void {
      // 立绘没有交互阶段视觉，状态变化不触发任何绘制。
    },
    onEmotion(emotion: Emotion): void {
      show(emotion);
    },
    onReset(defaultEmotion: Emotion): void {
      show(defaultEmotion);
    },
    clearCache(): void {
      cache.clear();
    },
    invalidate(emotion: Emotion): void {
      cache.delete(emotion);
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      seq += 1;
      current = null;
      cache.clear();
    }
  };
}

(globalThis as unknown as { hoshiSpriteAdapter: { createSpriteAdapter: typeof createSpriteAdapter } }).hoshiSpriteAdapter =
  {
    createSpriteAdapter
  };
