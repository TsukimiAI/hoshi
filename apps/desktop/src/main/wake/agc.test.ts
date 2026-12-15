import { describe, expect, it } from "vitest";
import { WakeAgc } from "./agc";

function rms(samples: Float32Array): number {
  let sum = 0;
  for (const x of samples) {
    sum += x * x;
  }
  return Math.sqrt(sum / samples.length);
}

function concat(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((n, chunk) => n + chunk.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

describe("WakeAgc", () => {
  it("把偏小的音量拉到约 0.11，静音保持原样", () => {
    const agc = new WakeAgc();
    const heard: Float32Array[] = [];
    for (let n = 0; n < 12; n += 1) {
      const frame = new Float32Array(1600);
      for (let i = 0; i < frame.length; i += 1) {
        frame[i] = Math.sin((2 * Math.PI * 200 * (n * 1600 + i)) / 16000) * 0.02;
      }
      heard.push(...agc.push(frame));
    }
    const level = rms(concat(heard));
    expect(level).toBeGreaterThan(0.08);
    expect(level).toBeLessThan(0.14);

    const quiet = new WakeAgc();
    const silence: Float32Array[] = [];
    for (let n = 0; n < 12; n += 1) {
      silence.push(...quiet.push(new Float32Array(1600)));
    }
    expect(rms(concat(silence))).toBe(0);
  });
});