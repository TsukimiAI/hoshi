// 打断与 PTT 静音判定的纯逻辑。渲染端是经典脚本，模块通过全局对象暴露给 client.js 与单测。
// 只做状态累计，不读时钟、不碰 DOM。
interface BargeGate {
  speechMs: number;
}

interface PttSilence {
  heard: boolean;
  silenceMs: number;
}

function createBargeGate(): BargeGate {
  return { speechMs: 0 };
}

/**
 * VAD 版打断门控：只在 holdMic（服务端思考/播报）期间累计连续语音，
 * 满 holdMs 才允许打断一次，避免咳嗽/敲键盘直接掐掉播报。
 */
function tickBargeGate(gate: BargeGate, speech: boolean, frameMs: number, holdMs: number): { barge: boolean } {
  if (!speech) {
    gate.speechMs = 0;
    return { barge: false };
  }
  gate.speechMs += frameMs;
  if (gate.speechMs < holdMs) {
    return { barge: false };
  }
  gate.speechMs = 0;
  return { barge: true };
}

function createPttSilence(): PttSilence {
  return { heard: false, silenceMs: 0 };
}

/**
 * PTT 静音自停：必须先听到过语音，再连续静音 silenceMs 才收尾。
 * 纯静音（按错按钮）不触发，保持现有「按住说话」手感。
 */
function tickPttSilence(
  state: PttSilence,
  speech: boolean,
  frameMs: number,
  silenceMs: number
): { autoStop: boolean } {
  if (speech) {
    state.heard = true;
    state.silenceMs = 0;
    return { autoStop: false };
  }
  if (!state.heard) {
    return { autoStop: false };
  }
  state.silenceMs += frameMs;
  if (state.silenceMs < silenceMs) {
    return { autoStop: false };
  }
  state.silenceMs = 0;
  state.heard = false;
  return { autoStop: true };
}

(globalThis as unknown as {
  hoshiVadGate: {
    createBargeGate: typeof createBargeGate;
    tickBargeGate: typeof tickBargeGate;
    createPttSilence: typeof createPttSilence;
    tickPttSilence: typeof tickPttSilence;
  };
}).hoshiVadGate = { createBargeGate, tickBargeGate, createPttSilence, tickPttSilence };
