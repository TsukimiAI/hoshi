/** 这套 int8 KWS 几乎不看相对频谱，整体响度掉一半就完全不触发。训练语料大约在 RMS 0.11。 */
const TARGET_RMS = 0.11;
const NOISE_FLOOR = 0.004;
const MAX_GAIN = 16;
/** 先看 500ms 再送出，整词用同一个增益，避免逐帧拉齐把音节抹平。 */
const LOOKAHEAD_SAMPLES = 8000;

export class WakeAgc {
  private pending: Float32Array[] = [];
  private pendingSamples = 0;

  push(frame: Float32Array): Float32Array[] {
    if (frame.length === 0) {
      return [];
    }
    this.pending.push(new Float32Array(frame));
    this.pendingSamples += frame.length;
    const out: Float32Array[] = [];
    while (this.pending.length > 0) {
      const oldest = this.pending[0];
      if (!oldest || this.pendingSamples < LOOKAHEAD_SAMPLES + oldest.length) {
        break;
      }
      const rms = this.leadingRms(LOOKAHEAD_SAMPLES);
      const gain = rms < NOISE_FLOOR ? 1 : Math.min(MAX_GAIN, TARGET_RMS / rms);
      out.push(scale(oldest, gain));
      this.pending.shift();
      this.pendingSamples -= oldest.length;
    }
    return out;
  }

  private leadingRms(samples: number): number {
    let sum = 0;
    let left = samples;
    for (const chunk of this.pending) {
      const take = Math.min(chunk.length, left);
      for (let i = 0; i < take; i += 1) {
        const x = chunk[i] ?? 0;
        sum += x * x;
      }
      left -= take;
      if (left <= 0) {
        break;
      }
    }
    const used = samples - left;
    return used > 0 ? Math.sqrt(sum / used) : 0;
  }
}

function scale(frame: Float32Array, gain: number): Float32Array {
  if (gain === 1) {
    return new Float32Array(frame);
  }
  const out = new Float32Array(frame.length);
  for (let i = 0; i < frame.length; i += 1) {
    const x = (frame[i] ?? 0) * gain;
    out[i] = x > 1 ? 1 : x < -1 ? -1 : x;
  }
  return out;
}
