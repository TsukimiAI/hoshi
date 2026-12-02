export const PLAYBACK_EXTRA_MS = 3000;
export const BARGE_RESUME_MS = 8000;

export function playbackWatchdogMs(pcmBytes: number, sampleRate: number, extraMs = PLAYBACK_EXTRA_MS): number {
  const rate = Math.max(sampleRate, 1);
  const audioMs = Math.ceil((pcmBytes / 2 / rate) * 1000);
  return Math.max(800, audioMs + extraMs);
}

export function decideAsrFinal(input: {
  turnBusy: boolean;
  ttsPlaying: boolean;
  awaitingDrain: boolean;
  barged: boolean;
}): "start" | "queue" | "drop" {
  const blocked = input.turnBusy || input.ttsPlaying || input.awaitingDrain;
  if (!blocked) {
    return "start";
  }
  // 忙的时候听到的整句排队，等这一轮结束再说；只靠 barge 标记会丢掉中途插话。
  return "queue";
}

/** 只接受当前世代、且在等播放排空时上报的 playback_done。 */
export function shouldAcceptPlaybackDone(input: {
  awaitingDrain: boolean;
  scopeGeneration: number;
  msgGeneration: number;
}): boolean {
  return input.awaitingDrain && input.msgGeneration === input.scopeGeneration;
}

export function nextTurnFromFinally(input: {
  myEpoch: number;
  currentEpoch: number;
  pendingFinal: string | null;
  ttsPlaying: boolean;
  awaitingDrain: boolean;
}): { start: string | null; clearBusy: boolean; enterListening: boolean } {
  if (input.pendingFinal) {
    return { start: input.pendingFinal, clearBusy: false, enterListening: false };
  }
  if (input.myEpoch !== input.currentEpoch) {
    return { start: null, clearBusy: false, enterListening: false };
  }
  if (input.ttsPlaying || input.awaitingDrain) {
    return { start: null, clearBusy: false, enterListening: false };
  }
  return { start: null, clearBusy: true, enterListening: true };
}
