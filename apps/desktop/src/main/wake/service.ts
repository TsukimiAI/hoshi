import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { WakeSensitivity, WakeSettings } from "@hoshi/shared";
import { recordFeature } from "@hoshi/telemetry";
import { WakeDetector } from "./detector";
import { keywordTokens } from "./keywords";
import { modelDirForWorker, verifyWakeModels } from "../wakeModels";

/** 全局唤醒设置 + 当前角色解析出的生效唤醒词。 */
export type WakeStartOptions = WakeSettings & { keyword: string };

export type WakeEvent = { type: "keyword"; keyword: string } | { type: "error"; message: string };

const THRESHOLD: Record<WakeSensitivity, number> = {
  sensitive: 0.18,
  standard: 0.25,
  strict: 0.4
};

export class WakeService {
  private detector: WakeDetector | null = null;
  private signature = "";
  private onEvent: ((event: WakeEvent) => void) | null = null;
  private starting: Promise<{ ready: boolean; error?: string }> | null = null;

  async start(settings: WakeStartOptions, onEvent: (event: WakeEvent) => void): Promise<{ ready: boolean; error?: string }> {
    this.onEvent = onEvent;
    if (this.starting) {
      return this.starting;
    }
    this.starting = this.open(settings).finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async open(settings: WakeStartOptions): Promise<{ ready: boolean; error?: string }> {
    const models = await verifyWakeModels();
    if (!models.ready) {
      return { ready: false, error: "唤醒模型未下载" };
    }
    const modelDirectory = modelDirForWorker();
    const tokensText = await readFile(join(modelDirectory, "tokens.txt"), "utf8");
    let keywordLine: string;
    try {
      keywordLine = keywordTokens(settings.keyword, tokensText);
    } catch (error) {
      return { ready: false, error: error instanceof Error ? error.message : "唤醒词不可用" };
    }
    const signature = `${keywordLine}|${settings.sensitivity}`;
    if (this.detector && this.signature === signature) {
      return { ready: true };
    }
    await this.stop();
    const detector = new WakeDetector({
      onKeyword: (keyword) => {
        recordFeature("wake", true);
        this.onEvent?.({ type: "keyword", keyword });
      },
      onError: (message) => {
        this.onEvent?.({ type: "error", message });
      }
    });
    try {
      await detector.start({
        modelDirectory,
        keywordLine,
        threshold: THRESHOLD[settings.sensitivity] ?? THRESHOLD.standard
      });
    } catch (error) {
      await detector.close();
      return { ready: false, error: error instanceof Error ? error.message : "唤醒引擎启动失败" };
    }
    this.detector = detector;
    this.signature = signature;
    return { ready: true };
  }

  feed(samples: Float32Array): void {
    this.detector?.feed(samples);
  }

  async stop(): Promise<void> {
    const detector = this.detector;
    this.detector = null;
    this.signature = "";
    if (detector) {
      await detector.close();
    }
  }

  running(): boolean {
    return this.detector !== null;
  }
}
