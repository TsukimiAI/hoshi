import { Worker } from "node:worker_threads";
import { join } from "node:path";
import { modelDirForWorker, verifyWakeModels } from "../wakeModels";

const INIT_TIMEOUT_MS = 30_000;
const FRAME_TIMEOUT_MS = 5_000;
const IDLE_CLOSE_MS = 5 * 60_000;

type FrameMessage = { type?: string; speech?: boolean; message?: string };

/**
 * 只跑 silero VAD。失败一律降级成「VAD 不可用」，调用方退回 RMS/按住说话。
 */
export class VadService {
  private worker: Worker | null = null;
  private booting: Promise<Worker | null> | null = null;
  private pending: ((speech: boolean) => void) | null = null;
  private lastSpeech = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private unavailable = false;

  async accept(samples: Float32Array): Promise<{ speech: boolean }> {
    if (this.unavailable || samples.length === 0) {
      return { speech: this.lastSpeech };
    }
    const worker = await this.ensureWorker();
    if (!worker) {
      return { speech: this.lastSpeech };
    }
    if (this.pending) {
      // 上一帧还没算完：直接沿用上次结果，别让推理排队。
      return { speech: this.lastSpeech };
    }
    this.touch();
    const buffer = new Float32Array(samples);
    const speech = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending) {
          this.pending = null;
          resolve(this.lastSpeech);
        }
      }, FRAME_TIMEOUT_MS);
      this.pending = (value) => {
        clearTimeout(timer);
        resolve(value);
      };
      worker.postMessage({ type: "pcm", samples: buffer }, [buffer.buffer]);
    });
    this.lastSpeech = speech;
    return { speech };
  }

  reset(): void {
    this.lastSpeech = false;
    this.worker?.postMessage({ type: "reset" });
    this.touch();
  }

  async close(): Promise<void> {
    this.clearIdle();
    this.pending = null;
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      worker.removeAllListeners();
      await worker.terminate();
    }
  }

  private touch(): void {
    this.clearIdle();
    this.idleTimer = setTimeout(() => {
      void this.close();
    }, IDLE_CLOSE_MS);
    this.idleTimer.unref?.();
  }

  private clearIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private async ensureWorker(): Promise<Worker | null> {
    if (this.worker) {
      return this.worker;
    }
    if (this.booting) {
      return this.booting;
    }
    this.booting = this.boot().finally(() => {
      this.booting = null;
    });
    return this.booting;
  }

  private async boot(): Promise<Worker | null> {
    const models = await verifyWakeModels();
    if (!models.ready) {
      this.unavailable = true;
      return null;
    }
    const worker = new Worker(join(__dirname, "vadWorker.js"), {
      workerData: { modelDirectory: modelDirForWorker() }
    });
    const ready = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        cleanup();
        resolve(false);
      }, INIT_TIMEOUT_MS);
      const onMessage = (message: FrameMessage): void => {
        if (message.type === "ready") {
          cleanup();
          resolve(true);
        } else if (message.type === "error") {
          cleanup();
          resolve(false);
        }
      };
      const onError = (): void => {
        cleanup();
        resolve(false);
      };
      const cleanup = (): void => {
        clearTimeout(timer);
        worker.off("message", onMessage);
        worker.off("error", onError);
      };
      worker.on("message", onMessage);
      worker.on("error", onError);
    });
    if (!ready) {
      worker.removeAllListeners();
      await worker.terminate();
      this.unavailable = true;
      return null;
    }
    worker.on("message", (message: FrameMessage) => {
      if (message.type === "frame") {
        const resolve = this.pending;
        this.pending = null;
        resolve?.(message.speech === true);
        return;
      }
      if (message.type === "error") {
        this.unavailable = true;
      }
    });
    worker.on("error", () => {
      this.unavailable = true;
      const resolve = this.pending;
      this.pending = null;
      resolve?.(false);
    });
    worker.on("exit", () => {
      this.worker = null;
      this.pending = null;
    });
    this.worker = worker;
    this.touch();
    return worker;
  }
}
