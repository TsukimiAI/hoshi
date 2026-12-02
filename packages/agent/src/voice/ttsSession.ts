import type { Emotion, VoiceSettings } from "@hoshi/shared";
import { resolveDashscopeCreds } from "./dashscopeCreds";
import { applyGsvWeights, invalidateGsvWeights, normalizeGsvText } from "./gptSovits";
import { createTtsEngine, type TtsEngine } from "./tts";
import { sanitizeTtsText } from "./ttsText";

export interface TtsSessionHooks {
  audioBegin: (index: number, sampleRate: number) => void;
  pcm: (pcm: Buffer) => void;
  audioEnd: (index: number) => void;
  audioSkip: (index: number) => void;
  error: (message: string) => void;
}

function engineKey(voice: VoiceSettings): string {
  if (voice.ttsBackend === "gpt-sovits") {
    return [
      "gsv",
      voice.gsvBaseUrl,
      voice.gsvRefAudioPath,
      voice.gsvEmotionRefEnabled === false ? "" : voice.gsvEmotionRefAudio,
      voice.gsvGptWeights,
      voice.gsvSovitsWeights,
      voice.gsvPromptText,
      voice.gsvPromptLang
    ].join("|");
  }
  return [
    "dashscope",
    voice.dashscopeBaseUrl,
    voice.dashscopeApiKey,
    voice.ttsModel,
    voice.ttsVoice
  ].join("|");
}

/** GSV 首包延迟随文本变长，长句既容易撞空闲超时也会让首字等太久，切成小段。 */
function splitForGsv(text: string, maxChars = 90): string[] {
  if (text.length <= maxChars) {
    return [text];
  }
  const out: string[] = [];
  let rest = text;
  while (rest.length > maxChars) {
    let cut = -1;
    for (let i = maxChars; i > maxChars / 2; i -= 1) {
      if (/[。！？；!?;\n]/.test(rest[i - 1] ?? "")) {
        cut = i;
        break;
      }
    }
    if (cut < 0) {
      cut = maxChars;
    }
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest.trim()) {
    out.push(rest);
  }
  return out;
}

let activeSessions = 0;
let warmedKey = "";
let warming = false;
/** 预热失败（多半是 GSV 还没启动）时的有限重试计数，避免一启动就永久放弃。 */
let warmRetries = 0;

/** 有活跃的语音连接时不去抢 GSV 的全局锁。 */
export function activeTtsSessions(): number {
  return activeSessions;
}

/**
 * GSV 冷启动要 20 秒以上（参考音频要走 hubert/bert 填 prompt_cache），
 * 预热一次之后同一参考音频的句子只要几秒。只在没人用语音时后台做一次。
 */
export async function warmTts(voice: VoiceSettings): Promise<void> {
  if (voice.ttsEnabled === false || voice.ttsBackend !== "gpt-sovits") {
    return;
  }
  const key = engineKey(voice);
  if (!key.trim() || key === warmedKey || warming) {
    return;
  }
  warming = true;
  try {
    // 权重先设好；这里是并发的公共任务，正句请求也会复用同一次加载。
    await applyGsvWeights(voice);
    if (activeSessions > 0) {
      return;
    }
    const engine = createTtsEngine(
      voice,
      resolveDashscopeCreds(voice),
      () => undefined,
      () => undefined,
      () => undefined
    );
    let interrupted = false;
    // 一旦有人开始用语音，立刻让出 GSV 的全局锁。
    const watch = setInterval(() => {
      if (activeSessions > 0) {
        interrupted = true;
        engine.cancel();
      }
    }, 250);
    try {
      await engine.start();
      // 只要让服务端把参考音频的 prompt 处理一遍，文本越短越好。
      await engine.speak("嗯", undefined);
      await engine.finish();
      if (!interrupted) {
        warmedKey = key;
        warmRetries = 0;
      }
    } catch (error) {
      if (interrupted) {
        return;
      }
      throw error;
    } finally {
      clearInterval(watch);
      engine.cancel();
    }
  } catch (error) {
    console.warn(
      JSON.stringify({
        src: "hoshi.voice",
        phase: "gsv_warm",
        ok: false,
        message: error instanceof Error ? error.message : "warm failed"
      })
    );
    // Hoshi 启动时 GSV 常常还没起来：有限次退避重试，避免整场会话都少一次预热。
    if (warmRetries < 3 && activeSessions === 0 && !warmedKey) {
      warmRetries += 1;
      setTimeout(() => {
        void warmTts(voice);
      }, 20_000 * warmRetries).unref?.();
    }
  } finally {
    warming = false;
  }
}

/**
 * 只有 GSV 明确不可用（没起来/5xx）才值得清权重缓存：清掉后下一次说话要重新
 * /set_*_weights，MPS 上二十秒级，偶发的一句超时不该付这个代价。
 */
function gsvWeightsLost(message: string): boolean {
  return /ECONNREFUSED|ECONNRESET|EPIPE|ENOTFOUND|fetch failed|gsv tts 5\d\d/i.test(message);
}

/** 引擎报错多半是 GSV 被重启过，延迟重热一次；warmTts 自己会在有人用语音时让路。 */
function scheduleRewarm(getVoice: () => VoiceSettings): void {
  warmedKey = "";
  warmRetries = 0;
  setTimeout(() => {
    void warmTts(getVoice());
  }, 60_000).unref?.();
}

/**
 * 一条语音连接上的 TTS 生命周期。同一引擎 key 内复用引擎，
 * interrupt 只取消当前任务，finish 之后下一轮必须重新 start。
 */
export class TtsSession {
  private engine: TtsEngine | null = null;
  private key = "";
  /** 已成功写过权重的引擎 key，避免每次打断重建引擎都再等一次 /set_*_weights。 */
  private weightsKey = "";
  private gen = 0;
  private needsStart = false;
  private index = 0;
  private began = false;
  private closed = false;

  constructor(
    private readonly getVoice: () => VoiceSettings,
    private readonly hooks: TtsSessionHooks
  ) {
    activeSessions += 1;
  }

  sampleRate(): number {
    return this.engine?.sampleRate() ?? 22050;
  }

  private async ensure(): Promise<TtsEngine> {
    const voice = this.getVoice();
    const key = engineKey(voice);
    if (this.engine && key !== this.key) {
      this.engine.cancel();
      this.engine = null;
      this.weightsKey = "";
    }
    if (this.engine) {
      return this.engine;
    }
    if (voice.ttsBackend === "gpt-sovits" && this.weightsKey !== key) {
      try {
        await applyGsvWeights(voice);
        this.weightsKey = key;
      } catch (error) {
        // 权重设置失败不该让整句没有声音：服务端可能已经加载过。
        console.warn(
          JSON.stringify({
            src: "hoshi.voice",
            phase: "gsv_weights",
            ok: false,
            message: error instanceof Error ? error.message : "set weights failed"
          })
        );
      }
    }
    const created = createTtsEngine(
      voice,
      resolveDashscopeCreds(voice),
      (pcm) => {
        if (this.closed || this.engine !== created) {
          return;
        }
        if (!this.began) {
          this.began = true;
          this.hooks.audioBegin(this.index, created.sampleRate());
        }
        this.hooks.pcm(pcm);
      },
      () => undefined,
      () => undefined
    );
    await created.start();
    if (this.closed) {
      created.cancel();
      throw new Error("tts session closed");
    }
    this.engine = created;
    this.key = key;
    this.needsStart = false;
    return created;
  }
  async speak(index: number, text: string, emotion?: Emotion | null): Promise<void> {
    const voice = this.getVoice();
    const gsv = voice.ttsBackend === "gpt-sovits";
    const sanitized = sanitizeTtsText(text, voice.parenSpeech);
    const payload = gsv ? normalizeGsvText(sanitized) : sanitized;
    if (voice.ttsEnabled === false || !payload.trim()) {
      this.hooks.audioSkip(index);
      return;
    }
    const myGen = this.gen;
    try {
      const engine = await this.ensure();
      if (myGen !== this.gen) {
        return;
      }
      if (this.needsStart) {
        this.needsStart = false;
        await engine.start();
        if (myGen !== this.gen) {
          return;
        }
      }
      this.index = index;
      this.began = false;
      if (gsv) {
        for (const part of splitForGsv(payload)) {
          if (myGen !== this.gen) {
            return;
          }
          await engine.speak(part, { emotion });
        }
        if (myGen === this.gen && !this.began) {
          this.hooks.audioSkip(index);
        }
      } else {
        await engine.speak(payload, { emotion });
      }
    } catch (error) {
      if (myGen !== this.gen || this.closed) {
        return;
      }
      this.engine?.cancel();
      this.engine = null;
      this.weightsKey = "";
      this.needsStart = true;
      const message = error instanceof Error ? error.message : "tts failed";
      if (gsvWeightsLost(message)) {
        invalidateGsvWeights();
        scheduleRewarm(this.getVoice);
      }
      this.hooks.error(message);
    }
  }

  async finish(): Promise<void> {
    const engine = this.engine;
    if (!engine) {
      return;
    }
    const myGen = this.gen;
    try {
      await engine.finish();
    } catch {
      // 结束失败不影响已经发出的音频
    }
    if (myGen !== this.gen || this.closed) {
      return;
    }
    this.needsStart = true;
    if (this.began) {
      this.began = false;
      this.hooks.audioEnd(this.index);
    }
  }

  interrupt(): void {
    this.gen += 1;
    this.began = false;
    this.needsStart = true;
    // 置空引擎：迟到的 PCM 会被 pcm 钩子里的实例校验挡掉，不会串进下一句。
    this.engine?.cancel();
    this.engine = null;
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    activeSessions = Math.max(0, activeSessions - 1);
    this.gen += 1;
    this.engine?.cancel();
    this.engine = null;
  }
}
