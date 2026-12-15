const PTT_SAMPLE_RATE = 16000;
const PTT_MAX_SECONDS = 18;
const PTT_MIN_SECONDS = 0.4;
const PTT_SILENCE_RMS = 0.008;
/** 判打断只看持续能量，短促的键盘/碰麦不打断播报。 */
const LIVE_BARGE_RMS = 0.06;
const LIVE_BARGE_HOLD_MS = 500;
const LIVE_BARGE_TAIL_MS = 250;

type LiveBargeGate = { loudMs: number };

function createLiveBargeGate(): LiveBargeGate {
  return { loudMs: 0 };
}

function tickLiveBargeGate(
  gate: LiveBargeGate,
  rms: number,
  frameMs: number,
  holding: boolean
): { send: boolean; barge: boolean } {
  if (!holding) {
    gate.loudMs = 0;
    return { send: true, barge: false };
  }
  if (rms >= LIVE_BARGE_RMS) {
    gate.loudMs += frameMs;
    if (gate.loudMs >= LIVE_BARGE_HOLD_MS) {
      gate.loudMs = 0;
      return { send: false, barge: true };
    }
    return { send: false, barge: false };
  }
  gate.loudMs = 0;
  return { send: false, barge: false };
}

/**
 * 跨块保持相位：逐块独立线性重采样会在 48k→16k 的边界上抖动长度并产生不连续，
 * 实时语音里听感是持续的轻微爆音，ASR 也会被切碎。
 */
class StreamingResampler {
  private fromRate = 0;
  private toRate = 0;
  private step = 1;
  private integer = false;
  private buffer = new Float32Array(0);
  private pos = 0;

  configure(fromRate: number, toRate: number): void {
    if (!(fromRate > 0) || !(toRate > 0)) {
      return;
    }
    if (this.fromRate === fromRate && this.toRate === toRate) {
      return;
    }
    this.fromRate = fromRate;
    this.toRate = toRate;
    this.step = fromRate / toRate;
    this.integer = fromRate > toRate && fromRate % toRate === 0;
    this.buffer = new Float32Array(0);
    this.pos = 0;
  }

  push(input: Float32Array): Float32Array {
    if (input.length === 0 || !this.toRate) {
      return new Float32Array(0);
    }
    if (this.fromRate === this.toRate) {
      return input.slice();
    }
    const merged = new Float32Array(this.buffer.length + input.length);
    merged.set(this.buffer, 0);
    merged.set(input, this.buffer.length);

    if (this.integer) {
      const factor = Math.round(this.step);
      const outLen = Math.floor(merged.length / factor);
      const out = new Float32Array(outLen);
      for (let i = 0; i < outLen; i += 1) {
        let sum = 0;
        const base = i * factor;
        for (let k = 0; k < factor; k += 1) {
          sum += merged[base + k] ?? 0;
        }
        out[i] = sum / factor;
      }
      this.buffer = merged.slice(outLen * factor);
      return out;
    }

    const out: number[] = [];
    let pos = this.pos;
    while (pos + 1 < merged.length) {
      const i0 = Math.floor(pos);
      const f = pos - i0;
      out.push((merged[i0] ?? 0) * (1 - f) + (merged[i0 + 1] ?? 0) * f);
      pos += this.step;
    }
    const keepFrom = Math.floor(pos);
    this.buffer = merged.slice(keepFrom);
    this.pos = pos - keepFrom;
    return new Float32Array(out);
  }

  flush(): Float32Array {
    const rest = this.buffer;
    this.buffer = new Float32Array(0);
    this.pos = 0;
    return rest;
  }
}

/** 打断前约 600ms 的声音：ASR 门控期间不上行，barge 后补发，避免吃掉用户开口的第一个字。 */
class BargeBuffer {
  private readonly limit: number;
  private chunks: Float32Array[] = [];
  private size = 0;

  constructor(sampleRate: number, ms = 600) {
    this.limit = Math.max(1, Math.floor((sampleRate * ms) / 1000));
  }

  push(samples: Float32Array): void {
    if (samples.length === 0) {
      return;
    }
    this.chunks.push(samples);
    this.size += samples.length;
    while (this.size > this.limit && this.chunks.length > 1) {
      const dropped = this.chunks.shift();
      this.size -= dropped?.length ?? 0;
    }
  }

  drain(): Float32Array {
    const chunks = this.chunks;
    this.chunks = [];
    this.size = 0;
    const total = chunks.reduce((n, chunk) => n + chunk.length, 0);
    const out = new Float32Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  clear(): void {
    this.chunks = [];
    this.size = 0;
  }
}

function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || input.length === 0) {
    return input;
  }
  const outLen = Math.max(1, Math.round((input.length * toRate) / fromRate));
  const out = new Float32Array(outLen);
  if (outLen === 1) {
    out[0] = input[0] ?? 0;
    return out;
  }
  const ratio = (input.length - 1) / (outLen - 1);
  for (let i = 0; i < outLen; i += 1) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const f = x - i0;
    out[i] = (input[i0] ?? 0) * (1 - f) + (input[i1] ?? 0) * f;
  }
  return out;
}

function floatToPcm16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

function pcmRms(samples: Float32Array): number {
  if (samples.length === 0) {
    return 0;
  }
  const windowSize = 3200;
  let max = 0;
  for (let start = 0; start < samples.length; start += windowSize) {
    const end = Math.min(start + windowSize, samples.length);
    let sum = 0;
    for (let i = start; i < end; i += 1) {
      const v = samples[i] ?? 0;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / (end - start));
    if (rms > max) {
      max = rms;
    }
  }
  return max;
}

function encodePcm16MonoWav(pcm: Int16Array, sampleRate: number): Uint8Array {
  const dataSize = pcm.byteLength;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);
  const bytes = new Uint8Array(buffer);
  bytes.set(new Uint8Array(pcm.buffer, pcm.byteOffset, dataSize), 44);
  return bytes;
}

function u8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x2000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

const HOSHI_CAP_WORKLET = `
class HoshiCap extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(2048);
    this._n = 0;
    this.port.onmessage = (e) => {
      if (e.data === "flush") {
        this.flush();
      }
    };
  }
  flush() {
    if (this._n > 0) {
      this.port.postMessage(this._buf.slice(0, this._n));
      this._n = 0;
    }
    this.port.postMessage("hoshi:flushed");
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) {
      return true;
    }
    let i = 0;
    while (i < ch.length) {
      const take = Math.min(ch.length - i, this._buf.length - this._n);
      this._buf.set(ch.subarray(i, i + take), this._n);
      this._n += take;
      i += take;
      if (this._n >= this._buf.length) {
        this.flush();
      }
    }
    return true;
  }
}
registerProcessor("hoshi-cap", HoshiCap);
`;

type MicCapture = {
  stream: MediaStream;
  context: AudioContext;
  source: MediaStreamAudioSourceNode;
  mute: GainNode;
  worklet: AudioWorkletNode | null;
  processor: ScriptProcessorNode | null;
  sampleRate: number;
};

/**
 * 直接要 16k，省掉一层重采样。部分设备/虚拟声卡会忽略 sampleRate，
 * 所以真实采样率一律以 context.sampleRate 为准，由调用方决定要不要降。
 */
function createMicContext(): AudioContext {
  try {
    return new AudioContext({ sampleRate: PTT_SAMPLE_RATE });
  } catch {
    return new AudioContext();
  }
}

/** 回调带上采样率，调用方不会在第一帧还不知道真实采样率时按 48k 处理。 */
async function openMicCapture(
  onFrame: (input: Float32Array, sampleRate: number) => void,
  options?: { raw?: boolean }
): Promise<MicCapture> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: options?.raw
      ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }
      : { echoCancellation: true, noiseSuppression: true, channelCount: 1 }
  });
  const context = createMicContext();
  if (context.state === "suspended") {
    await context.resume();
  }
  const source = context.createMediaStreamSource(stream);
  const mute = context.createGain();
  mute.gain.value = 0;
  const rate = context.sampleRate;
  let worklet: AudioWorkletNode | null = null;
  let processor: ScriptProcessorNode | null = null;
  try {
    const blob = new Blob([HOSHI_CAP_WORKLET], { type: "application/javascript" });
    const url = URL.createObjectURL(blob);
    await context.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    worklet = new AudioWorkletNode(context, "hoshi-cap");
    worklet.port.onmessage = (event) => {
      if (typeof event.data === "string") {
        return;
      }
      const data = event.data as Float32Array;
      onFrame(new Float32Array(data), rate);
    };
    source.connect(worklet);
    worklet.connect(mute);
  } catch {
    processor = context.createScriptProcessor(4096, 1, 1);
    processor.onaudioprocess = (event) => {
      onFrame(new Float32Array(event.inputBuffer.getChannelData(0)), rate);
    };
    source.connect(processor);
    processor.connect(mute);
  }
  mute.connect(context.destination);
  return { stream, context, source, mute, worklet, processor, sampleRate: rate };
}

async function closeMicCapture(
  cap: MicCapture | null,
  onTail?: (tail: Float32Array) => void
): Promise<void> {
  if (!cap) {
    return;
  }
  if (cap.processor) {
    cap.processor.onaudioprocess = null;
    cap.processor.disconnect();
  }
  if (cap.worklet) {
    const port = cap.worklet.port;
    try {
      // 等 worklet 把缓冲里的尾音吐出来：最后一个字的收尾往往就在这 128ms 里。
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 100);
        port.onmessage = (event) => {
          if (typeof event.data === "string") {
            if (event.data === "hoshi:flushed") {
              clearTimeout(timer);
              resolve();
            }
            return;
          }
          onTail?.(new Float32Array(event.data as Float32Array));
        };
        port.postMessage("flush");
      });
    } catch {
      // ignore
    }
    port.onmessage = null;
    cap.worklet.disconnect();
  }
  cap.source.disconnect();
  cap.mute.disconnect();
  for (const track of cap.stream.getTracks()) {
    track.stop();
  }
  try {
    await cap.context.close();
  } catch {
    // 已关闭
  }
}
