import { parentPort, workerData } from "node:worker_threads";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WakeAgc } from "./agc";
import { loadSherpa, WAKE_SAMPLE_RATE, WAKE_WINDOW_SIZE, type SherpaKeywordSpotter, type SherpaStream, type SherpaVad } from "./sherpa";

interface WorkerInit {
  modelDirectory: string;
  keywordLine: string;
  threshold: number;
}

interface PcmMessage {
  type: "pcm";
  samples: Float32Array;
}

type Inbound = PcmMessage;

const HIT_DEBOUNCE_MS = 2000;

const port: NonNullable<typeof parentPort> = (() => {
  if (!parentPort) {
    throw new Error("detectorWorker 必须在 worker_threads 中运行");
  }
  return parentPort;
})();

const init = workerData as WorkerInit;
let spotter: SherpaKeywordSpotter | null = null;
let stream: SherpaStream | null = null;
let vad: SherpaVad | null = null;
let lastHitAt = 0;
const agc = new WakeAgc();

function post(message: Record<string, unknown>): void {
  port.postMessage(message);
}

function runVad(samples: Float32Array): boolean {
  if (!vad) {
    return false;
  }
  vad.acceptWaveform(samples);
  const speech = vad.isDetected();
  while (!vad.isEmpty()) {
    vad.pop();
  }
  return speech;
}

function runKws(samples: Float32Array): string | null {
  if (!spotter || !stream) {
    return null;
  }
  stream.acceptWaveform({ sampleRate: WAKE_SAMPLE_RATE, samples });
  let hit: string | null = null;
  while (spotter.isReady(stream)) {
    spotter.decode(stream);
    const result = spotter.getResult(stream);
    const keyword = String(result?.keyword ?? "").replace(/^@/, "").trim();
    if (keyword) {
      hit = keyword;
    }
  }
  if (!hit) {
    return null;
  }
  spotter.reset(stream);
  const now = Date.now();
  if (now - lastHitAt < HIT_DEBOUNCE_MS) {
    return null;
  }
  lastHitAt = now;
  return hit;
}

function bootstrap(): void {
  const sherpa = loadSherpa();
  const modelDirectory = init.modelDirectory;
  const keywordLine = init.keywordLine.endsWith("\n") ? init.keywordLine : `${init.keywordLine}\n`;
  spotter = new sherpa.KeywordSpotter({
    featConfig: { sampleRate: WAKE_SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: join(modelDirectory, "encoder.onnx"),
        decoder: join(modelDirectory, "decoder.onnx"),
        joiner: join(modelDirectory, "joiner.onnx")
      },
      tokens: join(modelDirectory, "tokens.txt"),
      numThreads: 1,
      provider: "cpu",
      debug: 0
    },
    keywordsBuf: keywordLine,
    keywordsBufSize: Buffer.byteLength(keywordLine),
    keywordsThreshold: init.threshold,
    keywordsScore: 1,
    numTrailingBlanks: 1,
    maxActivePaths: 4
  });
  stream = spotter.createStream();
  vad = new sherpa.Vad(
    {
      sampleRate: WAKE_SAMPLE_RATE,
      numThreads: 1,
      provider: "cpu",
      debug: 0,
      sileroVad: {
        model: join(modelDirectory, "silero_vad.onnx"),
        threshold: 0.5,
        minSilenceDuration: 0.05,
        minSpeechDuration: 0.1,
        windowSize: WAKE_WINDOW_SIZE,
        maxSpeechDuration: 120
      }
    },
    122
  );
  post({ type: "ready" });
}

port.on("message", (message: Inbound) => {
  try {
    if (message.type === "pcm") {
      const samples = message.samples instanceof Float32Array ? message.samples : new Float32Array(0);
      if (samples.length === 0) {
        return;
      }
      const speech = runVad(samples);
      let keyword: string | null = null;
      for (const boosted of agc.push(samples)) {
        keyword = runKws(boosted) ?? keyword;
      }
      post(keyword ? { type: "frame", speech, keyword } : { type: "frame", speech });
      return;
    }
  } catch (error) {
    post({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
});

try {
  readFileSync(join(init.modelDirectory, "tokens.txt"));
  bootstrap();
} catch (error) {
  post({ type: "error", message: error instanceof Error ? error.message : String(error) });
}
