import type { LlmUsage, VoiceAsrKind, VoiceSettings } from "@hoshi/shared";
import { FunAsrClient } from "./funAsr";
import { resolveDashscopeCreds } from "./dashscopeCreds";
import { WhisperAsrClient } from "./whisper";

export interface AsrSessionHooks {
  partial: (text: string) => void;
  final: (text: string) => void;
  error: (message: string) => void;
  usage?: (usage: LlmUsage) => void;
}

export interface AsrSession {
  kind: VoiceAsrKind;
  sendPcm: (pcm: Buffer) => void;
  close: () => Promise<void>;
  /** 回到聆听时清掉连续失败计数，下一轮还能再开。 */
  resetRetries: () => void;
}

const FUN_ASR_REOPEN_LIMIT = 3;

class FunAsrSession implements AsrSession {
  readonly kind: VoiceAsrKind = "fun-asr";
  private client: FunAsrClient | null = null;
  private closed = false;
  private pending: Buffer[] = [];
  private attempts = 0;

  constructor(
    private readonly getVoice: () => VoiceSettings,
    private readonly hooks: AsrSessionHooks
  ) {}

  async open(): Promise<void> {
    if (this.closed) {
      return;
    }
    const voice = this.getVoice();
    const ds = resolveDashscopeCreds(voice);
    const client = new FunAsrClient(
      ds.apiKey,
      ds.baseUrl,
      (text) => this.hooks.partial(text),
      (text) => this.hooks.final(text),
      voice.hotwords,
      voice.hotwordVocabularyId,
      (usage) => this.hooks.usage?.(usage),
      (error) => {
        if (this.closed || this.client !== client) {
          return;
        }
        this.failOrRetry(error.message);
      }
    );
    this.client = client;
    try {
      await client.start();
    } catch (error) {
      await client.close();
      if (this.client === client) {
        this.client = null;
      }
      throw error;
    }
    if (this.closed) {
      client.close();
      return;
    }
    const pending = this.pending;
    this.pending = [];
    for (const pcm of pending) {
      client.sendPcm(pcm);
    }
  }

  resetRetries(): void {
    this.attempts = 0;
  }

  /** 同一轮聆听里连续失败有上限，避免空连接失败后反复重开。 */
  private failOrRetry(message: string): void {
    if (this.closed) {
      return;
    }
    if (this.attempts >= FUN_ASR_REOPEN_LIMIT) {
      this.hooks.error(message);
      return;
    }
    this.attempts += 1;
    void this.reopen();
  }

  private async reopen(): Promise<void> {
    if (this.closed) {
      return;
    }
    const old = this.client;
    this.client = null;
    await old?.close();
    if (this.closed) {
      return;
    }
    try {
      await this.open();
    } catch (error) {
      this.failOrRetry(error instanceof Error ? error.message : "fun-asr restart failed");
    }
  }

  sendPcm(pcm: Buffer): void {
    if (this.closed) {
      return;
    }
    if (!this.client) {
      this.pending.push(pcm);
      if (this.pending.length > 100) {
        this.pending.shift();
      }
      return;
    }
    this.client.sendPcm(pcm);
  }

  close(): Promise<void> {
    this.closed = true;
    this.pending = [];
    const client = this.client;
    this.client = null;
    return client ? client.close() : Promise.resolve();
  }
}

class WhisperAsrSession implements AsrSession {
  readonly kind: VoiceAsrKind = "whisper";
  private client: WhisperAsrClient | null = null;

  constructor(
    private readonly voice: VoiceSettings,
    private readonly hooks: AsrSessionHooks
  ) {}

  async open(): Promise<void> {
    const client = new WhisperAsrClient(
      this.voice,
      (text) => this.hooks.partial(text),
      (text) => this.hooks.final(text)
    );
    await client.start();
    this.client = client;
  }

  sendPcm(pcm: Buffer): void {
    this.client?.sendPcm(pcm);
  }

  close(): Promise<void> {
    this.client?.close();
    this.client = null;
    return Promise.resolve();
  }

  resetRetries(): void {}
}

/** 实时语音按配置开一路流式 ASR；whisper 是本机一次性转写，fun-asr 是云端双向流。 */
export async function openAsrSession(
  getVoice: () => VoiceSettings,
  hooks: AsrSessionHooks,
  onCreated?: (session: AsrSession) => void
): Promise<AsrSession> {
  const voice = getVoice();
  if (voice.asrBackend === "whisper") {
    const session = new WhisperAsrSession(voice, hooks);
    onCreated?.(session);
    await session.open();
    return session;
  }
  const session = new FunAsrSession(getVoice, hooks);
  onCreated?.(session);
  await session.open();
  return session;
}
