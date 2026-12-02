import { Worker } from "node:worker_threads";
import { join } from "node:path";

const INIT_TIMEOUT_MS = 30_000;
const FRAME_TIMEOUT_MS = 5_000;

export interface WakeDetectorInit {
  modelDirectory: string;
  keywordLine: string;
  threshold: number;
}

export interface WakeDetectorHooks {
  onKeyword: (keyword: string) => void;
  onError: (message: string) => void;
}

/**
 * worker 包装：一帧一 inflight，忙时直接丢帧（KWS 只关心最新声音，堆积只会拖慢）。
 */
export class WakeDetector {
  private worker: Worker | null = null;
  private inflight = false;
  private frameTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(private readonly hooks: WakeDetectorHooks) {}

  static workerPath(): string {
    return join(__dirname, "detectorWorker.js");
  }

  start(init: WakeDetectorInit): Promise<void> {
    if (this.worker) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const worker = new Worker(WakeDetector.workerPath(), { workerData: init });
      this.worker = worker;
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("唤醒引擎初始化超时"));
      }, INIT_TIMEOUT_MS);
      const onReady = (message: { type?: string; message?: string }): void => {
        if (message.type === "ready") {
          cleanup();
          resolve();
          return;
        }
        if (message.type === "error") {
          cleanup();
          reject(new Error(String(message.message ?? "唤醒引擎初始化失败")));
        }
      };
      const onError = (error: Error): void => {
        cleanup();
        reject(error);
      };
      const cleanup = (): void => {
        clearTimeout(timer);
        worker.off("message", onReady);
        worker.off("error", onError);
        worker.on("error", (error: Error) => this.fail(error));
        worker.on("message", (message: { type?: string; speech?: boolean; keyword?: string; message?: string }) =>
          this.onMessage(message)
        );
        worker.on("exit", () => this.fail(new Error("唤醒引擎已退出")));
      };
      worker.on("message", onReady);
      worker.on("error", onError);
    });
  }

  feed(samples: Float32Array): void {
    const worker = this.worker;
    if (!worker || this.closed || this.inflight || samples.length === 0) {
      return;
    }
    this.inflight = true;
    const buffer = new Float32Array(samples);
    worker.postMessage({ type: "pcm", samples: buffer }, [buffer.buffer]);
    this.frameTimer = setTimeout(() => {
      this.inflight = false;
    }, FRAME_TIMEOUT_MS);
  }

  async close(): Promise<void> {
    this.closed = true;
    const worker = this.worker;
    this.worker = null;
    this.inflight = false;
    if (this.frameTimer) {
      clearTimeout(this.frameTimer);
      this.frameTimer = null;
    }
    if (!worker) {
      return;
    }
    worker.removeAllListeners();
    await worker.terminate();
  }

  private onMessage(message: { type?: string; speech?: boolean; keyword?: string; message?: string }): void {
    if (message.type === "frame") {
      this.inflight = false;
      if (this.frameTimer) {
        clearTimeout(this.frameTimer);
        this.frameTimer = null;
      }
      const keyword = typeof message.keyword === "string" ? message.keyword : "";
      if (keyword && !this.closed) {
        this.hooks.onKeyword(keyword);
      }
      return;
    }
    if (message.type === "error") {
      this.fail(new Error(String(message.message ?? "唤醒引擎错误")));
    }
  }

  private fail(error: Error): void {
    if (this.closed) {
      return;
    }
    this.hooks.onError(error.message);
  }
}
