/**
 * sherpa-onnx-node 是预编译原生包，没有随包的类型声明，这里只声明用到的那部分。
 * 打包后 electron-builder 会把包连同同目录 dylib 一起解到 app.asar.unpacked，
 * 所以主进程与 worker 用同一个 `require("sherpa-onnx-node")` 即可。
 */
export interface SherpaStream {
  acceptWaveform(payload: { sampleRate: number; samples: Float32Array }): void;
}

export interface SherpaKeywordResult {
  start_time: number;
  keyword: string;
  tokens: string[];
  timestamps: number[];
}

export interface SherpaKeywordSpotter {
  createStream(): SherpaStream;
  isReady(stream: SherpaStream): boolean;
  decode(stream: SherpaStream): void;
  getResult(stream: SherpaStream): SherpaKeywordResult;
  reset(stream: SherpaStream): void;
}

export interface SherpaVad {
  acceptWaveform(samples: Float32Array): void;
  isEmpty(): boolean;
  isDetected(): boolean;
  pop(): void;
  clear(): void;
}

export interface SherpaModule {
  KeywordSpotter: new (config: unknown) => SherpaKeywordSpotter;
  Vad: new (config: unknown, bufferSizeInSeconds: number) => SherpaVad;
}

let cached: SherpaModule | null = null;

export function loadSherpa(): SherpaModule {
  if (!cached) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    cached = require("sherpa-onnx-node") as SherpaModule;
  }
  return cached;
}

export const WAKE_SAMPLE_RATE = 16000;
export const WAKE_WINDOW_SIZE = 512;
