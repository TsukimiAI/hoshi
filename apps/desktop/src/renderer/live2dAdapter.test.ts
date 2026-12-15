import { describe, expect, it } from "vitest";
import "./live2dAdapter";

interface Live2dAdapter {
  onState(state: string): void;
  onEmotion(emotion: string): void;
  onReset(defaultEmotion: string): void;
  attention(): void;
  dispose(): void;
}

const { createLive2dAdapter } = (
  globalThis as unknown as {
    hoshiLive2dAdapter: {
      createLive2dAdapter: (deps: {
        setEmotion: (emotion: string) => void;
        setState: (state: string) => void;
        stopMouth: () => void;
        attention?: () => void;
      }) => Live2dAdapter;
    };
  }
).hoshiLive2dAdapter;

function setup() {
  const emissions: string[] = [];
  const states: string[] = [];
  let mouths = 0;
  let attentions = 0;
  const adapter = createLive2dAdapter({
    setEmotion: (emotion) => {
      emissions.push(emotion);
    },
    setState: (state) => {
      states.push(state);
    },
    stopMouth: () => {
      mouths += 1;
    },
    attention: () => {
      attentions += 1;
    }
  });
  return {
    adapter,
    emissions,
    states,
    counts: () => ({ mouths, attentions })
  };
}

describe("live2dAdapter", () => {
  it("状态下发与表情下发", () => {
    const { adapter, emissions, states } = setup();
    adapter.onState("thinking");
    adapter.onEmotion("happy");
    expect(states).toEqual(["thinking"]);
    expect(emissions).toEqual(["happy"]);
  });

  it("离开 speaking 时停止口型", () => {
    const { adapter, counts } = setup();
    adapter.onState("speaking");
    adapter.onState("speaking");
    expect(counts().mouths).toBe(0);
    adapter.onState("idle");
    expect(counts().mouths).toBe(1);
  });

  it("reset 停口型并回默认表情与 idle", () => {
    const { adapter, emissions, states, counts } = setup();
    adapter.onState("speaking");
    adapter.onEmotion("angry");
    adapter.onReset("normal");
    expect(counts().mouths).toBe(1);
    expect(emissions).toEqual(["angry", "normal"]);
    expect(states).toEqual(["speaking", "idle"]);
  });

  it("dispose 停口型并回 idle，之后忽略写入", () => {
    const { adapter, emissions, states, counts } = setup();
    adapter.onState("speaking");
    adapter.dispose();
    expect(counts().mouths).toBe(1);
    expect(states.at(-1)).toBe("idle");
    adapter.onState("thinking");
    adapter.onEmotion("happy");
    adapter.attention();
    expect(states.filter((state) => state === "thinking")).toEqual([]);
    expect(emissions).toEqual([]);
    expect(counts().attentions).toBe(0);
  });

  it("attention 转发到舞台", () => {
    const { adapter, counts } = setup();
    adapter.attention();
    expect(counts().attentions).toBe(1);
  });
});
