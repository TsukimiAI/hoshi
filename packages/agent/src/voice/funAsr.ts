import { randomUUID } from "node:crypto";
import type { LlmUsage } from "@hoshi/shared";
import WebSocket from "ws";
import { openDashscopeWs, parseDashscopeEvent, waitOpen } from "./dashscopeWs";

export class FunAsrClient {
  private ws: WebSocket | null = null;
  private taskId = "";
  private started = false;
  private stopping = false;
  private lastUsage: LlmUsage | undefined;
  private usageEmitted = false;
  private shutdown: Promise<void> | null = null;
  private finishStart: (() => void) | null = null;

  constructor(
    private readonly apiKey: string,
    private readonly httpBaseUrl: string,
    private readonly onPartial: (text: string) => void,
    private readonly onFinal: (text: string) => void,
    private readonly hotwords: string,
    private readonly vocabularyId: string,
    private readonly onUsage?: (usage: LlmUsage) => void,
    private readonly onFailed?: (error: Error) => void
  ) {}

  async start(): Promise<void> {
    if (this.stopping) {
      return;
    }
    this.lastUsage = undefined;
    this.usageEmitted = false;
    this.taskId = randomUUID();
    this.ws = openDashscopeWs(this.apiKey, this.httpBaseUrl);
    await waitOpen(this.ws);
    if (this.stopping) {
      await this.close();
      return;
    }
    const vocab = this.vocabularyId.trim();
    let retried = false;
    const started = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.stopping) {
          resolve();
          return;
        }
        reject(new Error("fun-asr task-started timeout"));
      }, 12000);
      this.finishStart = () => {
        clearTimeout(timer);
        resolve();
      };
      this.ws!.on("message", (raw, isBinary) => {
        if (isBinary) {
          return;
        }
        const parsed = parseDashscopeEvent(raw);
        if (!parsed) {
          return;
        }
        if (parsed.usage) {
          this.lastUsage = parsed.usage;
        }
        if (parsed.event === "task-finished") {
          this.emitUsageOnce();
        }
        if (parsed.event === "task-started") {
          this.started = true;
          clearTimeout(timer);
          resolve();
          return;
        }
        if (parsed.event === "result-generated" && parsed.sentenceText) {
          const text = parsed.sentenceText.trim();
          if (!text) {
            return;
          }
          if (parsed.sentenceEnd) {
            this.onFinal(text);
          } else {
            this.onPartial(text);
          }
        }
        if (parsed.event === "task-failed") {
          if (this.stopping) {
            return;
          }
          const failed = funAsrFailed(parsed.errorMessage);
          if (!this.started && vocab && !retried) {
            retried = true;
            this.taskId = randomUUID();
            this.sendRunTask("");
            return;
          }
          if (!this.started) {
            clearTimeout(timer);
            reject(new Error(failed));
            return;
          }
          this.onFailed?.(new Error(failed));
        }
      });
    });
    this.sendRunTask(vocab);
    try {
      await started;
    } catch (error) {
      // 建连/任务启动失败时远端任务还挂着，必须收掉，否则反复重试会累积连接。
      await this.close();
      throw error;
    }
  }

  private hotwordContext(): object {
    const words = this.hotwords
      .split(/[,，\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (words.length === 0) {
      return {};
    }
    return {
      context: [
        {
          role: "user",
          content: [{ type: "input_text", text: words.join("、") }]
        }
      ]
    };
  }

  private sendRunTask(vocabularyId: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    this.ws.send(
      JSON.stringify({
        header: {
          action: "run-task",
          task_id: this.taskId,
          streaming: "duplex"
        },
        payload: {
          task_group: "audio",
          task: "asr",
          function: "recognition",
          model: "fun-asr-realtime",
          parameters: {
            sample_rate: 16000,
            format: "pcm",
            heartbeat: true,
            max_sentence_silence: 1000,
            language_hints: ["zh"],
            ...(vocabularyId ? { vocabulary_id: vocabularyId } : {})
          },
          input: this.hotwordContext()
        }
      })
    );
  }

  sendPcm(pcm: Buffer): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.started) {
      return;
    }
    this.ws.send(pcm);
  }

  private emitUsageOnce(): void {
    if (this.usageEmitted || !this.lastUsage) {
      return;
    }
    this.usageEmitted = true;
    this.onUsage?.(this.lastUsage);
  }

  close(): Promise<void> {
    if (this.shutdown) {
      return this.shutdown;
    }
    this.stopping = true;
    this.finishStart?.();
    this.finishStart = null;
    this.emitUsageOnce();
    const ws = this.ws;
    this.ws = null;
    this.started = false;
    this.shutdown = new Promise((resolve) => {
      const timer = setTimeout(resolve, 400);
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      if (!ws || ws.readyState === WebSocket.CLOSED) {
        done();
        return;
      }
      ws.once("close", done);
      if (ws.readyState === WebSocket.OPEN && this.taskId) {
        try {
          ws.send(
            JSON.stringify({
              header: {
                action: "finish-task",
                task_id: this.taskId,
                streaming: "duplex"
              },
              payload: { input: {} }
            })
          );
        } catch {
          // ignore
        }
      }
      ws.close();
    });
    return this.shutdown;
  }
}

function funAsrFailed(errorMessage: string | undefined): string {
  const detail = errorMessage?.trim();
  return detail ? `fun-asr task-failed: ${detail}` : "fun-asr task-failed";
}
