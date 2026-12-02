import { describe, expect, it } from "vitest";
import "./vadGate";

const gate = (
  globalThis as unknown as {
    hoshiVadGate: {
      createBargeGate: () => { speechMs: number };
      tickBargeGate: (
        g: { speechMs: number },
        speech: boolean,
        frameMs: number,
        holdMs: number
      ) => { barge: boolean };
      createPttSilence: () => { heard: boolean; silenceMs: number };
      tickPttSilence: (
        s: { heard: boolean; silenceMs: number },
        speech: boolean,
        frameMs: number,
        silenceMs: number
      ) => { autoStop: boolean };
    };
  }
).hoshiVadGate;

describe("tickBargeGate", () => {
  it("连续语音满 500ms 才打断", () => {
    const state = gate.createBargeGate();
    expect(gate.tickBargeGate(state, true, 300, 500).barge).toBe(false);
    expect(gate.tickBargeGate(state, false, 100, 500).barge).toBe(false);
    expect(gate.tickBargeGate(state, true, 300, 500).barge).toBe(false);
    expect(gate.tickBargeGate(state, true, 300, 500).barge).toBe(true);
    expect(gate.tickBargeGate(state, true, 300, 500).barge).toBe(false);
  });
});

describe("tickPttSilence", () => {
  it("没出声不自动收尾", () => {
    const state = gate.createPttSilence();
    expect(gate.tickPttSilence(state, false, 600, 1200).autoStop).toBe(false);
    expect(gate.tickPttSilence(state, false, 600, 1200).autoStop).toBe(false);
  });

  it("出声后连续静音满 1200ms 收尾一次", () => {
    const state = gate.createPttSilence();
    expect(gate.tickPttSilence(state, true, 600, 1200).autoStop).toBe(false);
    expect(gate.tickPttSilence(state, false, 600, 1200).autoStop).toBe(false);
    expect(gate.tickPttSilence(state, false, 600, 1200).autoStop).toBe(true);
    expect(gate.tickPttSilence(state, false, 600, 1200).autoStop).toBe(false);
  });

  it("中途再出声会重置静音计时", () => {
    const state = gate.createPttSilence();
    gate.tickPttSilence(state, true, 600, 1200);
    expect(gate.tickPttSilence(state, false, 600, 1200).autoStop).toBe(false);
    expect(gate.tickPttSilence(state, true, 600, 1200).autoStop).toBe(false);
    expect(gate.tickPttSilence(state, false, 600, 1200).autoStop).toBe(false);
    expect(gate.tickPttSilence(state, false, 600, 1200).autoStop).toBe(true);
  });
});
