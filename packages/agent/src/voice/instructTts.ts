import type { Emotion } from "@hoshi/shared";
import { pcmFromWav } from "./gptSovits";
import type { TtsEngine, TtsSpeakOptions } from "./tts";
import { ttsEmotionWord } from "./ttsEmotion";

export const INSTRUCT_TTS_MODEL_RE = /^qwen3-tts-instruct/i;

export function isInstructTtsModel(model: string): boolean {
  return INSTRUCT_TTS_MODEL_RE.test(model.trim());
}

/** 与 dashscopeWs 的 inferenceWsUrl 同源：intl 走国际站，其余走国内站。 */
export function instructTtsUrl(httpBaseUrl: string): string {
  const host = httpBaseUrl.includes("dashscope-intl")
    ? "https://dashscope-intl.aliyuncs.com"
    : "https://dashscope.aliyuncs.com";
  return `${host}/api/v1/services/aigc/multimodal-generation/generation`;
}

export interface InstructTtsDeps {
  apiKey: string;
  httpBaseUrl: string;
  model: string;
  voice: string;
  onPcm: (pcm: Buffer) => void;
  onDone: () => void;
  onRate: (rate: number) => void;
  fetchImpl?: typeof fetch;
}

export class InstructTtsEngine implements TtsEngine {
  private rate = 24000;
  private abort: AbortController | null = null;

  constructor(private readonly deps: InstructTtsDeps) {}

  sampleRate(): number {
    return this.rate;
  }

  async start(): Promise<void> {
    this.deps.onRate(this.rate);
  }

  async speak(text: string, options?: TtsSpeakOptions): Promise<void> {
    const body = text.trim();
    if (!body) {
      return;
    }
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    const signal: AbortSignal | undefined = options?.signal;
    if (signal) {
      if (signal.aborted) {
        return;
      }
      signal.addEventListener("abort", () => abort.abort(), { once: true });
    }
    const word = ttsEmotionWord(options?.emotion);
    const input: Record<string, unknown> = {
      text: body,
      voice: this.deps.voice,
      language_type: "Chinese"
    };
    if (word) {
      input.instructions = `用${word}的情绪自然表达。`;
      input.optimize_instructions = false;
    }
    const doFetch = this.deps.fetchImpl ?? fetch;
    const res = await doFetch(instructTtsUrl(this.deps.httpBaseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.deps.apiKey}`
      },
      body: JSON.stringify({ model: this.deps.model, input }),
      signal: abort.signal
    });
    if (!res.ok) {
      throw new Error(`instruct tts ${res.status}`);
    }
    const json = (await res.json()) as { output?: { audio?: { url?: string } } };
    const url = json.output?.audio?.url;
    if (!url) {
      throw new Error("instruct tts no audio");
    }
    if (abort.signal.aborted) {
      return;
    }
    // 音频在 OSS 签名直链上，不能再带 Authorization。
    const audio = await doFetch(url, { signal: abort.signal });
    if (!audio.ok) {
      throw new Error(`instruct tts audio ${audio.status}`);
    }
    const buf = Buffer.from(await audio.arrayBuffer());
    if (abort.signal.aborted) {
      return;
    }
    const wav = pcmFromWav(buf);
    if (!wav) {
      throw new Error("instruct tts wav");
    }
    this.rate = wav.rate;
    this.deps.onRate(wav.rate);
    this.deps.onPcm(wav.pcm);
  }

  async finish(): Promise<void> {
    this.deps.onDone();
  }

  cancel(): void {
    this.abort?.abort();
    this.abort = null;
  }
}
