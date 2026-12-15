import { describe, expect, it } from "vitest";
import "./presentation";

type PetState = "idle" | "listening" | "thinking" | "working" | "speaking" | "error";

interface Adapter {
  onState(state: PetState): void;
  onEmotion(emotion: string): void;
  onReset(defaultEmotion: string): void;
  clearCache?(): void;
  attention?(): void;
  dispose(): void;
}

const { createPresentation } = (
  globalThis as unknown as {
    hoshiPresentation: {
      createPresentation: (options: {
        defaultEmotion: string;
        resetDelayMs: () => number;
        timer?: { set: (fn: () => void, ms: number) => unknown; clear: (handle: unknown) => void };
      }) => {
        setAdapter: (adapter: Adapter | null) => void;
        setDefaultEmotion: (emotion: string) => void;
        beginTurn: () => void;
        finish: (ok: boolean) => void;
        reset: () => void;
        isTurnInFlight: () => boolean;
        onProgress: (phase: string) => void;
        onVoiceState: (next: string) => void;
        onSpeechIdle: () => void;
        setEmotion: (emotion: string) => void;
        onSentenceStart: (index: number, emotion: string) => void;
        refreshEmotion: () => void;
        clearCache: () => void;
        attention: () => void;
        state: () => PetState;
        currentEmotion: () => string;
        dispose: () => void;
      };
    };
  }
).hoshiPresentation;

function makeTimer() {
  const callbacks = new Map<number, { fn: () => void; ms: number }>();
  let seq = 0;
  return {
    timer: {
      set: (fn: () => void, ms: number) => {
        seq += 1;
        callbacks.set(seq, { fn, ms });
        return seq;
      },
      clear: (handle: unknown) => {
        callbacks.delete(handle as number);
      }
    },
    pending: () => callbacks.size,
    fireAll: () => {
      const list = Array.from(callbacks.values());
      callbacks.clear();
      for (const item of list) {
        item.fn();
      }
    }
  };
}

function makeAdapter() {
  const states: PetState[] = [];
  const emotions: string[] = [];
  const resets: string[] = [];
  let disposed = 0;
  let attention = 0;
  let cleared = 0;
  const adapter: Adapter = {
    onState: (state) => {
      states.push(state);
    },
    onEmotion: (emotion) => {
      emotions.push(emotion);
    },
    onReset: (emotion) => {
      resets.push(emotion);
    },
    clearCache: () => {
      cleared += 1;
    },
    attention: () => {
      attention += 1;
    },
    dispose: () => {
      disposed += 1;
    }
  };
  return {
    adapter,
    states,
    emotions,
    resets,
    counts: () => ({ disposed, attention, cleared })
  };
}

function attach(presenter: { setAdapter: (adapter: Adapter) => void }, harness: ReturnType<typeof makeAdapter>) {
  presenter.setAdapter(harness.adapter);
  harness.emotions.length = 0;
  harness.states.length = 0;
}

function setup(defaultEmotion = "normal") {
  const t = makeTimer();
  let delay = 2000;
  const presenter = createPresentation({
    defaultEmotion,
    resetDelayMs: () => delay,
    timer: t.timer
  });
  return { presenter, t, setDelay: (ms: number) => (delay = ms) };
}

describe("presentation", () => {
  it("状态与表情正交，工具进度只在非 speaking 生效", () => {
    const { presenter } = setup();
    const a = makeAdapter();
    attach(presenter, a);
    presenter.beginTurn();
    expect(presenter.state()).toBe("thinking");
    presenter.onProgress("tool_start");
    expect(presenter.state()).toBe("working");
    presenter.onProgress("tool_done");
    expect(presenter.state()).toBe("thinking");
    expect(presenter.isTurnInFlight()).toBe(true);
    presenter.onVoiceState("speaking");
    presenter.onProgress("tool_start");
    presenter.onProgress("tool_done");
    expect(presenter.state()).toBe("speaking");
    expect(a.emotions).toEqual([]);
  });

  it("语音状态不降级 working，播报中 emotion 事件不覆盖发声句", () => {
    const { presenter } = setup();
    const a = makeAdapter();
    attach(presenter, a);
    presenter.beginTurn();
    presenter.onProgress("tool_start");
    presenter.onVoiceState("thinking");
    presenter.onVoiceState("speaking");
    expect(presenter.state()).toBe("working");
    presenter.onProgress("tool_done");
    presenter.onVoiceState("speaking");
    presenter.onSentenceStart(0, "happy");
    presenter.onSentenceStart(0, "happy");
    presenter.setEmotion("sad");
    expect(presenter.currentEmotion()).toBe("happy");
    expect(presenter.state()).toBe("speaking");
  });

  it("播报中被打断进入聆听时回到 listening", () => {
    const { presenter } = setup();
    const a = makeAdapter();
    attach(presenter, a);
    presenter.beginTurn();
    presenter.onVoiceState("speaking");
    presenter.onSentenceStart(0, "happy");
    expect(presenter.state()).toBe("speaking");
    presenter.onVoiceState("listening");
    expect(presenter.state()).toBe("listening");
    presenter.onVoiceState("thinking");
    expect(presenter.state()).toBe("thinking");
  });

  it("同一句反复回退只应用一次表情", () => {
    const { presenter } = setup();
    const a = makeAdapter();
    attach(presenter, a);
    presenter.beginTurn();
    presenter.onSentenceStart(0, "shy");
    presenter.onSentenceStart(0, "shy");
    presenter.onSentenceStart(1, "happy");
    presenter.onSentenceStart(1, "happy");
    expect(a.emotions).toEqual(["shy", "happy"]);
  });

  it("回合结束且音频排空后按延迟归位默认表情", () => {
    const { presenter, t } = setup("normal");
    const a = makeAdapter();
    attach(presenter, a);
    presenter.beginTurn();
    presenter.onSentenceStart(0, "angry");
    presenter.onVoiceState("speaking");
    presenter.finish(true);
    expect(presenter.state()).toBe("speaking");
    expect(t.pending()).toBe(0);
    presenter.onVoiceState("idle");
    expect(presenter.state()).toBe("idle");
    expect(t.pending()).toBe(1);
    t.fireAll();
    expect(a.emotions).toEqual(["angry", "normal"]);
  });

  it("无 TTS 时 finish 直接回 idle 并排归位，beginTurn 取消定时器", () => {
    const { presenter, t } = setup("normal");
    const a = makeAdapter();
    attach(presenter, a);
    presenter.beginTurn();
    presenter.onSentenceStart(0, "wry");
    presenter.finish(true);
    expect(presenter.state()).toBe("idle");
    expect(t.pending()).toBe(1);
    presenter.beginTurn();
    expect(t.pending()).toBe(0);
    expect(presenter.currentEmotion()).toBe("wry");
  });

  it("错误立即回 idle 并恢复默认表情", () => {
    const { presenter, t } = setup("normal");
    const a = makeAdapter();
    attach(presenter, a);
    presenter.beginTurn();
    presenter.onSentenceStart(0, "sad");
    presenter.finish(false);
    expect(a.states).toContain("error");
    expect(presenter.state()).toBe("idle");
    expect(presenter.currentEmotion()).toBe("normal");
    expect(t.pending()).toBe(0);
  });

  it("reset 清理回合并让适配器重置默认表情", () => {
    const { presenter, t } = setup("happy");
    const a = makeAdapter();
    attach(presenter, a);
    presenter.beginTurn();
    presenter.onSentenceStart(0, "sad");
    presenter.finish(true);
    expect(t.pending()).toBe(1);
    presenter.reset();
    expect(presenter.state()).toBe("idle");
    expect(presenter.isTurnInFlight()).toBe(false);
    expect(presenter.currentEmotion()).toBe("happy");
    expect(a.resets).toEqual(["happy"]);
    expect(t.pending()).toBe(0);
  });

  it("切换适配器会 dispose 旧适配器并同步当前状态和表情", () => {
    const { presenter } = setup("normal");
    const a = makeAdapter();
    const b = makeAdapter();
    attach(presenter, a);
    presenter.beginTurn();
    presenter.onSentenceStart(0, "like");
    presenter.setAdapter(b.adapter);
    expect(a.counts().disposed).toBe(1);
    expect(b.states).toEqual(["thinking"]);
    expect(b.emotions).toEqual(["like"]);
    presenter.attention();
    presenter.clearCache();
    expect(b.counts().attention).toBe(1);
    expect(b.counts().cleared).toBe(1);
  });

  it("默认表情变更在空闲时立即应用", () => {
    const { presenter } = setup("normal");
    const a = makeAdapter();
    attach(presenter, a);
    presenter.setDefaultEmotion("happy");
    expect(presenter.currentEmotion()).toBe("happy");
    expect(a.emotions).toEqual(["happy"]);
  });
});
