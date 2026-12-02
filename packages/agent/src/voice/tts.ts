import { resolveCosyVoicePair, type Emotion, type VoiceSettings } from "@hoshi/shared";
import { CosyVoiceClient } from "./cosyVoice";
import { GptSovitsEngine } from "./gptSovits";
import { InstructTtsEngine, isInstructTtsModel } from "./instructTts";

export interface TtsSpeakOptions {
  emotion?: Emotion | null;
  signal?: AbortSignal;
}

export interface TtsEngine {
  sampleRate(): number;
  start(): Promise<void>;
  speak(text: string, options?: TtsSpeakOptions): Promise<void>;
  finish(): Promise<void>;
  cancel(): void;
}

class DashscopeTtsEngine implements TtsEngine {
  private readonly client: CosyVoiceClient;

  constructor(
    apiKey: string,
    httpBaseUrl: string,
    model: string,
    voice: string,
    onPcm: (pcm: Buffer) => void,
    onDone: () => void
  ) {
    this.client = new CosyVoiceClient(apiKey, httpBaseUrl, model, voice, onPcm, onDone);
  }

  sampleRate(): number {
    return this.client.sampleRate();
  }

  start(): Promise<void> {
    return this.client.start();
  }

  async speak(text: string, options?: TtsSpeakOptions): Promise<void> {
    const signal = options?.signal;
    if (signal?.aborted) {
      this.client.cancel();
      return;
    }
    const onAbort = (): void => {
      this.client.cancel();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      this.client.speak(text);
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  finish(): Promise<void> {
    return this.client.finish();
  }

  cancel(): void {
    this.client.cancel();
  }
}

export function createTtsEngine(
  voice: VoiceSettings,
  llm: { apiKey: string; baseUrl: string },
  onPcm: (pcm: Buffer) => void,
  onDone: () => void,
  onRate: (rate: number) => void
): TtsEngine {
  if (voice.ttsBackend === "gpt-sovits") {
    return new GptSovitsEngine(voice, onPcm, onDone, onRate);
  }
  if (!llm.apiKey.trim()) {
    throw new Error("请填写百炼语音 Key");
  }
  if (isInstructTtsModel(voice.ttsModel)) {
    return new InstructTtsEngine({
      apiKey: llm.apiKey,
      httpBaseUrl: llm.baseUrl,
      model: voice.ttsModel,
      voice: voice.ttsVoice,
      onPcm,
      onDone,
      onRate
    });
  }
  const pair = resolveCosyVoicePair(voice.ttsModel, voice.ttsVoice);
  return new DashscopeTtsEngine(
    llm.apiKey,
    llm.baseUrl,
    pair.model,
    pair.voice,
    onPcm,
    onDone
  );
}
