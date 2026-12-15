import { describe, expect, it } from "vitest";
import "./spriteAdapter";

interface SpriteAdapter {
  onState(state: string): void;
  onEmotion(emotion: string): void;
  onReset(defaultEmotion: string): void;
  clearCache(): void;
  invalidate(emotion: string): void;
  dispose(): void;
}

const { createSpriteAdapter } = (
  globalThis as unknown as {
    hoshiSpriteAdapter: {
      createSpriteAdapter: (deps: {
        img: { hidden: boolean; src: string; alt: string };
        load: (emotion: string) => Promise<string>;
        onError?: (error: unknown) => void;
      }) => SpriteAdapter;
    };
  }
).hoshiSpriteAdapter;

function makeImg() {
  return { hidden: true, src: "", alt: "" };
}

describe("spriteAdapter", () => {
  it("切表情时加载对应立绘并缓存，重复请求不再加载", async () => {
    const img = makeImg();
    let loads = 0;
    const adapter = createSpriteAdapter({
      img: img as unknown as HTMLImageElement,
      load: async (emotion) => {
        loads += 1;
        return `sprite:${emotion}`;
      }
    });
    adapter.onEmotion("happy");
    await Promise.resolve();
    expect(img.src).toBe("sprite:happy");
    expect(img.hidden).toBe(false);
    expect(img.alt).toBe("happy");
    adapter.onEmotion("happy");
    await Promise.resolve();
    expect(loads).toBe(1);
  });

  it("慢的旧请求结果不会覆盖新表情", async () => {
    const img = makeImg();
    const pending: Array<{ emotion: string; resolve: (url: string) => void }> = [];
    const adapter = createSpriteAdapter({
      img: img as unknown as HTMLImageElement,
      load: (emotion) =>
        new Promise<string>((resolve) => {
          pending.push({ emotion, resolve });
        })
    });
    adapter.onEmotion("sad");
    adapter.onEmotion("happy");
    pending[1]!.resolve("sprite:happy");
    await Promise.resolve();
    expect(img.src).toBe("sprite:happy");
    pending[0]!.resolve("sprite:sad");
    await Promise.resolve();
    expect(img.src).toBe("sprite:happy");
  });

  it("dispose 后在途结果丢弃，重置回默认表情并忽略状态", async () => {
    const img = makeImg();
    let resolveLoad: ((url: string) => void) | null = null;
    const adapter = createSpriteAdapter({
      img: img as unknown as HTMLImageElement,
      load: () =>
        new Promise<string>((resolve) => {
          resolveLoad = resolve;
        })
    });
    adapter.onState("thinking");
    expect(img.src).toBe("");
    adapter.onEmotion("angry");
    adapter.dispose();
    resolveLoad?.("sprite:angry");
    await Promise.resolve();
    expect(img.src).toBe("");
  });

  it("invalidate 与 clearCache 后重新加载", async () => {
    const img = makeImg();
    let loads = 0;
    const adapter = createSpriteAdapter({
      img: img as unknown as HTMLImageElement,
      load: async (emotion) => {
        loads += 1;
        return `sprite:${emotion}:${loads}`;
      }
    });
    adapter.onEmotion("happy");
    await Promise.resolve();
    expect(img.src).toBe("sprite:happy:1");
    adapter.invalidate("happy");
    adapter.onEmotion("happy");
    await Promise.resolve();
    expect(img.src).toBe("sprite:happy:2");
    adapter.clearCache();
    adapter.onReset("normal");
    await Promise.resolve();
    expect(img.src).toBe("sprite:normal:3");
  });
});
