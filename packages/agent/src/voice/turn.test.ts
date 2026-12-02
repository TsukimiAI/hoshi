import { describe, expect, it } from "vitest";
import {
  decideAsrFinal,
  nextTurnFromFinally,
  playbackWatchdogMs,
  shouldAcceptPlaybackDone
} from "./turn";

describe("playbackWatchdogMs", () => {
  it("按 PCM 时长加余量，不截成 12 秒", () => {
    const ms = playbackWatchdogMs(22050 * 2 * 20, 22050, 3000);
    expect(ms).toBe(23000);
  });

  it("最短 800ms", () => {
    expect(playbackWatchdogMs(0, 22050, 0)).toBe(800);
  });
});

describe("decideAsrFinal", () => {
  it("空闲时开新轮", () => {
    expect(
      decideAsrFinal({ turnBusy: false, ttsPlaying: false, awaitingDrain: false, barged: false })
    ).toBe("start");
  });

  it("生成或播放中听到的整句排队，等这一轮结束", () => {
    expect(
      decideAsrFinal({ turnBusy: true, ttsPlaying: false, awaitingDrain: false, barged: false })
    ).toBe("queue");
    expect(
      decideAsrFinal({ turnBusy: false, ttsPlaying: true, awaitingDrain: false, barged: false })
    ).toBe("queue");
    expect(
      decideAsrFinal({ turnBusy: false, ttsPlaying: false, awaitingDrain: true, barged: false })
    ).toBe("queue");
  });

  it("打断后同样只排队", () => {
    expect(
      decideAsrFinal({ turnBusy: true, ttsPlaying: true, awaitingDrain: false, barged: true })
    ).toBe("queue");
  });
});

describe("shouldAcceptPlaybackDone", () => {
  it("只接受当前世代的自然播完", () => {
    expect(shouldAcceptPlaybackDone({ awaitingDrain: true, scopeGeneration: 3, msgGeneration: 3 })).toBe(
      true
    );
    expect(shouldAcceptPlaybackDone({ awaitingDrain: true, scopeGeneration: 3, msgGeneration: 2 })).toBe(
      false
    );
    expect(shouldAcceptPlaybackDone({ awaitingDrain: false, scopeGeneration: 3, msgGeneration: 3 })).toBe(
      false
    );
  });
});

describe("nextTurnFromFinally", () => {
  it("有排队文本时只开这一句", () => {
    expect(
      nextTurnFromFinally({
        myEpoch: 1,
        currentEpoch: 2,
        pendingFinal: "下一句",
        ttsPlaying: false,
        awaitingDrain: false
      })
    ).toEqual({ start: "下一句", clearBusy: false, enterListening: false });
  });

  it("旧世代 finally 不能再开一轮或回聆听", () => {
    expect(
      nextTurnFromFinally({
        myEpoch: 1,
        currentEpoch: 2,
        pendingFinal: null,
        ttsPlaying: false,
        awaitingDrain: false
      })
    ).toEqual({ start: null, clearBusy: false, enterListening: false });
  });

  it("本轮结束且不在播放时回聆听", () => {
    expect(
      nextTurnFromFinally({
        myEpoch: 4,
        currentEpoch: 4,
        pendingFinal: null,
        ttsPlaying: false,
        awaitingDrain: false
      })
    ).toEqual({ start: null, clearBusy: true, enterListening: true });
  });

  it("仍在等播完时不回聆听", () => {
    expect(
      nextTurnFromFinally({
        myEpoch: 4,
        currentEpoch: 4,
        pendingFinal: null,
        ttsPlaying: false,
        awaitingDrain: true
      })
    ).toEqual({ start: null, clearBusy: false, enterListening: false });
  });
});
