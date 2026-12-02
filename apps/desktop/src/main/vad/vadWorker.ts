import { parentPort, workerData } from "node:worker_threads";
import { join } from "node:path";
import { loadSherpa, WAKE_SAMPLE_RATE, WAKE_WINDOW_SIZE, type SherpaVad } from "../wake/sherpa";

interface WorkerInit {
  modelDirectory: string;
}

type Inbound = { type: "pcm"; samples: Float32Array } | { type: "reset" } | { type: "close" };

const port: NonNullable<typeof parentPort> = (() => {
  if (!parentPort) {
    throw new Error("vadWorker 必须在 worker_threads 中运行");
  }
  return parentPort;
})();

const init = workerData as WorkerInit;
let vad: SherpaVad | null = null;

function bootstrap(): void {
  const sherpa = loadSherpa();
  vad = new sherpa.Vad(
    {
      sampleRate: WAKE_SAMPLE_RATE,
      numThreads: 1,
      provider: "cpu",
      debug: 0,
      sileroVad: {
        model: join(init.modelDirectory, "silero_vad.onnx"),
        threshold: 0.5,
        minSilenceDuration: 0.05,
        minSpeechDuration: 0.1,
        windowSize: WAKE_WINDOW_SIZE,
        maxSpeechDuration: 120
      }
    },
    122
  );
  port.postMessage({ type: "ready" });
}

port.on("message", (message: Inbound) => {
  try {
    if (message.type === "pcm") {
      if (!vad) {
        return;
      }
      const samples = message.samples instanceof Float32Array ? message.samples : new Float32Array(0);
      if (samples.length === 0) {
        port.postMessage({ type: "frame", speech: false });
        return;
      }
      vad.acceptWaveform(samples);
      const speech = vad.isDetected();
      while (!vad.isEmpty()) {
        vad.pop();
      }
      port.postMessage({ type: "frame", speech });
      return;
    }
    if (message.type === "reset") {
      vad?.clear();
      return;
    }
    if (message.type === "close") {
      port.close();
    }
  } catch (error) {
    port.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
});

try {
  bootstrap();
} catch (error) {
  port.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) });
}
