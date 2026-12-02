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
  close: () => void;
}

class FunAsrSession implements AsrSession {
  readonly kind: VoiceAsrKind = "fun-asr";
  private client: FunAsrClient | null = null;
  private closed = false;
  private pending: Buffer[] = [];
  private restarted = false;

  constructor(
    private readonly getVoice: () => VoiceSettings,
    private readonly hooks: AsrSessionHooks
  ) {}

  async open(): Promise<void> {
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
        if (this.closed) {
          return;
        }
        if (this.restarted) {
          this.hooks.error(error.message);
          return;
        }
        this.restarted = true;
        void this.reopen();
      }
    );
    this.client = client;
    try {
      await client.start();
    } catch (error) {
      client.close();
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

  private async reopen(): Promise<void> {
    try {
      this.client?.close();
      this.client = null;
      await this.open();
    } catch (error) {
      this.hooks.error(error instanceof Error ? error.message : "fun-asr restart failed");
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

  close(): void {
    this.closed = true;
    this.pending = [];
    this.client?.close();
    this.client = null;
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

  close(): void {
    this.client?.close();
    this.client = null;
  }
}

/** 实时语音按配置开一路流式 ASR；whisper 是本机一次性转写，fun-asr 是云端双向流。 */
export async function openAsrSession(
  getVoice: () => VoiceSettings,
  hooks: AsrSessionHooks
): Promise<AsrSession> {
  const voice = getVoice();
  if (voice.asrBackend === "whisper") {
    const session = new WhisperAsrSession(voice, hooks);
    await session.open();
    return session;
  }
  const session = new FunAsrSession(getVoice, hooks);
  await session.open();
  return session;
}
