export const MOUTH_RMS_FLOOR = 0.012;
export const MOUTH_RMS_SPAN = 0.08;
export const MOUTH_WINDOW_MS = 50;

export interface MouthWindow {
  startMs: number;
  endMs: number;
  open: number;
}

export function mouthOpen(rms: number): number {
  if (!Number.isFinite(rms) || rms <= MOUTH_RMS_FLOOR) {
    return 0;
  }
  const open = (rms - MOUTH_RMS_FLOOR) / MOUTH_RMS_SPAN;
  if (open >= 1) {
    return 1;
  }
  return open;
}

export function mouthWindows(samples: Float32Array, sampleRate: number, startEpochMs: number): MouthWindow[] {
  if (!(sampleRate > 0) || samples.length === 0 || !Number.isFinite(startEpochMs)) {
    return [];
  }
  const windowSamples = Math.max(1, Math.round((sampleRate * MOUTH_WINDOW_MS) / 1000));
  const out: MouthWindow[] = [];
  for (let offset = 0; offset < samples.length; offset += windowSamples) {
    const end = Math.min(samples.length, offset + windowSamples);
    let sum = 0;
    for (let i = offset; i < end; i += 1) {
      const value = samples[i] ?? 0;
      sum += value * value;
    }
    const rms = Math.sqrt(sum / (end - offset));
    out.push({
      startMs: startEpochMs + (offset / sampleRate) * 1000,
      endMs: startEpochMs + (end / sampleRate) * 1000,
      open: mouthOpen(rms)
    });
  }
  return out;
}

export function mouthAt(windows: readonly MouthWindow[], nowMs: number): number {
  for (let i = 0; i < windows.length; i += 1) {
    const window = windows[i];
    if (!window) {
      continue;
    }
    if (nowMs < window.startMs) {
      return 0;
    }
    if (nowMs < window.endMs) {
      return window.open;
    }
  }
  return 0;
}
