import type { VoiceSettings } from "@hoshi/shared";
import type { TtsSpeakOptions } from "./tts";
import { gsvRefForEmotion } from "./ttsEmotion";

const GSV_KEEP_RE =
  /[^\u4e00-\u9fff\u3400-\u4dbf0-9.%°\u3000-\u303f，。！？、；：…—·「」『』（）《》〈〉\s]/g;
const FULLWIDTH_DIGIT_RE = /[\uff10-\uff19]/g;

/**
 * 本地 GPT-SoVITS 用 zh 音素化时，拉丁字母会走到英文 g2p 分支（缺 nltk 资源），
 * 结果是整段合成不出音频。这里把字母和不受支持的符号剔掉，数字保留。
 */
export function normalizeGsvText(text: string): string {
  return text
    .replace(FULLWIDTH_DIGIT_RE, (c) => String.fromCharCode(c.charCodeAt(0) - 0xff10 + 48))
    .replace(GSV_KEEP_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function assertLocalGsvUrl(baseUrl: string): string {  let parsed: URL;
  try {
    parsed = new URL(baseUrl.trim());
  } catch {
    throw new Error("gsv url invalid");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("gsv url invalid");
  }
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error("gsv url must be localhost");
  }
  const path = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/, "");
  return `${parsed.protocol}//${parsed.host}${path}`;
}

async function postJson(url: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal
  });
}

/** GSV 的 /set_*_weights 只有 GET 版；POST 会 405。 */
async function setWeight(base: string, route: string, path: string): Promise<void> {
  const res = await fetch(`${base}${route}?weights_path=${encodeURIComponent(path)}`, {
    signal: AbortSignal.timeout(GSV_WEIGHT_TIMEOUT_MS)
  });
  if (!res.ok) {
    throw new Error(`${route} ${res.status}`);
  }
}

let appliedKey = "";
let applying: { key: string; task: Promise<void> } | null = null;

/** GSV 每次 /set_*_weights 都要重新加载几百 MB 权重（MPS 上二十秒级），同一份权重只设一次。 */
export function invalidateGsvWeights(): void {
  appliedKey = "";
  applying = null;
}

export async function applyGsvWeights(voice: VoiceSettings, force = false): Promise<void> {
  const base = assertLocalGsvUrl(voice.gsvBaseUrl);
  const gpt = voice.gsvGptWeights.trim();
  const sovits = voice.gsvSovitsWeights.trim();
  const key = [base, gpt, sovits].join("|");
  if (!force && key === appliedKey) {
    return;
  }
  // 并发的调用（预热 + 第一句）必须共用同一次加载，重复加载会让 GSV 长时间占着全局锁。
  if (applying && applying.key === key) {
    return applying.task;
  }
  const task = (async (): Promise<void> => {
    if (gpt) {
      await setWeight(base, "/set_gpt_weights", gpt);
    }
    if (sovits) {
      await setWeight(base, "/set_sovits_weights", sovits);
    }
    appliedKey = key;
  })();
  applying = { key, task };
  try {
    await task;
  } finally {
    if (applying?.task === task) {
      applying = null;
    }
  }
}

export function pcmFromWav(buf: Buffer): { rate: number; pcm: Buffer } | null {
  if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF") {
    return null;
  }
  let offset = 12;
  let rate = 0;
  let pcm: Buffer | null = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    if (id === "fmt " && size >= 16 && dataStart + 16 <= buf.length) {
      rate = buf.readUInt32LE(dataStart + 4);
    } else if (id === "data") {
      const end = size > 0 ? Math.min(buf.length, dataStart + size) : buf.length;
      pcm = buf.subarray(dataStart, end);
      break;
    }
    offset = dataStart + size + (size % 2);
  }
  if (!rate || !pcm) {
    return null;
  }
  return { rate, pcm };
}

function looksJson(res: Response, buf?: Buffer): boolean {
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (ct.includes("json")) {
    return true;
  }
  if (buf && buf.length > 0 && buf[0] === 0x7b) {
    return true;
  }
  return false;
}

type GsvAttempt = { streaming_mode: number; media_type: "raw" | "wav" };

/**
 * 实测同一条句子（M 系列 + mps）：整段 14.6s，流式 mode 1 5.0s、mode 2 4.1s、mode 3 7.4s，
 * 且流式首块 PCM 几百毫秒就到（整段要等全部算完）。播放端本来就是按块排期，直接优先流式。
 */
const GSV_ATTEMPTS: readonly GsvAttempt[] = [
  { streaming_mode: 1, media_type: "raw" },
  { streaming_mode: 2, media_type: "raw" },
  { streaming_mode: 3, media_type: "raw" },
  { streaming_mode: 0, media_type: "wav" }
];

/** 语速保持原速；同请求内的其它参数只沿用服务端默认。 */
const GSV_SPEED_FACTOR = 1;
/** 只要还在出声音就不算卡住；静默超过这个时间才放弃（长句本身可能要几十秒）。 */
const GSV_IDLE_TIMEOUT_MS = 45_000;
/** 设置权重是本地调用，但要加载几百 MB 权重（MPS 上二十秒级）。 */
const GSV_WEIGHT_TIMEOUT_MS = 90_000;

export class GptSovitsEngine {
  private rate = 32000;
  private abort: AbortController | null = null;
  private cancelled = false;
  private modeIndex = 0;
  /** 连续几次拿不到音频；偶发一次不换模式，避免把流式永久降级成整段合成。 */
  private emptyStreak = 0;

  constructor(
    private readonly voice: VoiceSettings,
    private readonly onPcm: (pcm: Buffer) => void,
    private readonly onDone: () => void,
    private readonly onRate: (rate: number) => void
  ) {}

  sampleRate(): number {
    return this.rate;
  }

  async start(): Promise<void> {
    this.cancelled = false;
    this.onRate(this.rate);
  }

  private emitRate(rate: number): void {
    if (this.cancelled) {
      return;
    }
    if (rate > 0 && rate !== this.rate) {
      this.rate = rate;
      this.onRate(rate);
    }
  }

  private emitPcm(pcm: Buffer): void {
    if (this.cancelled) {
      return;
    }
    if (pcm.length >= 2) {
      this.onPcm(Buffer.from(pcm.subarray(0, pcm.length - (pcm.length % 2))));
    }
  }

  async speak(text: string, options?: TtsSpeakOptions): Promise<void> {
    const trimmed = normalizeGsvText(text);
    if (!trimmed || this.cancelled) {
      return;
    }
    const signal: AbortSignal | undefined = options?.signal;
    const ref = gsvRefForEmotion(this.voice, options?.emotion ?? null);
    const refPath = ref.path.trim();
    if (!refPath) {
      throw new Error("gsvRefAudioPath required");
    }
    this.abort?.abort();
    // 用局部 controller：cancel() 之后旧请求的看门狗绝不能再 abort 新请求。
    const controller = new AbortController();
    this.abort = controller;
    if (signal) {
      if (signal.aborted) {
        return;
      }
      signal.addEventListener("abort", () => controller.abort(), { once: true });
    }
    const linked = controller.signal;
    const base = assertLocalGsvUrl(this.voice.gsvBaseUrl);
    const url = `${base}/tts`;
    const common = {
      text: trimmed,
      text_lang: "zh",
      ref_audio_path: refPath,
      prompt_text: ref.promptText,
      prompt_lang: this.voice.gsvPromptLang || "zh",
      // 调用方本来就按句送进来，服务端再 cut5/bucket 切碎会让每段重复跑前端 + T2S。
      text_split_method: "cut0",
      batch_size: 1,
      split_bucket: false,
      parallel_infer: true,
      speed_factor: GSV_SPEED_FACTOR
    };
    let timedOut = false;
    let lastActivity = Date.now();
    const touch = (): void => {
      lastActivity = Date.now();
    };
    // 按"有没有新的音频"判定卡死：一句长文本本身就要几十秒，固定总时长会误杀。
    const timer = setInterval(() => {
      if (Date.now() - lastActivity <= GSV_IDLE_TIMEOUT_MS) {
        return;
      }
      timedOut = true;
      controller.abort();
    }, 1000);
    try {
      await this.request(url, common, linked, signal, () => timedOut, touch);
    } finally {
      clearInterval(timer);
      if (this.abort === controller) {
        this.abort = null;
      }
    }
  }

  private async request(
    url: string,
    common: object,
    linked: AbortSignal,
    signal: AbortSignal | undefined,
    timedOut: () => boolean,
    touch: () => void
  ): Promise<void> {
    const attempts: readonly GsvAttempt[] = GSV_ATTEMPTS.slice(this.modeIndex);
    let lastError: Error | null = null;
    for (const attempt of attempts) {
      if (this.cancelled || signal?.aborted) {
        return;
      }
      const index = GSV_ATTEMPTS.indexOf(attempt);
      const counter = { bytes: 0 };
      try {
        const res = await postJson(url, { ...common, ...attempt }, linked);
        touch();
        if (!res.ok || !res.body) {
          lastError = new Error(`gsv tts ${res.status}`);
          continue;
        }
        if (attempt.media_type === "wav" && attempt.streaming_mode === 0) {
          const buf = Buffer.from(await res.arrayBuffer());
          touch();
          if (looksJson(res, buf)) {
            lastError = new Error("gsv tts json");
            this.skipMode(index, true);
            continue;
          }
          const wav = pcmFromWav(buf);
          if (wav) {
            this.emitRate(wav.rate);
            this.emitPcm(wav.pcm);
            counter.bytes = wav.pcm.length;
          } else {
            this.emitPcm(buf);
            counter.bytes = buf.length;
          }
        } else {
          await this.readStream(res, linked, touch, counter);
        }
        // 200 却一个音频字节都没有：不能当成功，否则这句只有文字没有声音。
        if (counter.bytes <= 0) {
          lastError = new Error("gsv tts empty");
          this.skipMode(index, false);
          continue;
        }
        this.modeIndex = index;
        this.emptyStreak = 0;
        return;
      } catch (error) {
        if (this.cancelled || signal?.aborted) {
          return;
        }
        if (timedOut()) {
          throw new Error("gsv tts timeout");
        }
        lastError = error instanceof Error ? error : new Error("gsv tts failed");
      }
    }
    if (lastError) {
      throw lastError;
    }
  }

  /**
   * 某种模式拿不到音频：json 说明这条请求注定失败，直接换下一种；
   * 空响应常常只是服务端刚好在忙，连续两次才降级，免得把流式永久关掉。
   */
  private skipMode(index: number, hard: boolean): void {
    this.emptyStreak = hard ? 0 : this.emptyStreak + 1;
    if (hard || this.emptyStreak >= 2) {
      this.modeIndex = Math.min(index + 1, GSV_ATTEMPTS.length - 1);
    }
  }

  private async readStream(
    res: Response,
    signal: AbortSignal,
    touch: () => void,
    counter: { bytes: number }
  ): Promise<void> {
    const reader = res.body!.getReader();
    let leftover = Buffer.alloc(0);
    let sawHeader = false;
    for (;;) {
      if (signal.aborted) {
        await reader.cancel();
        return;
      }
      const next = await reader.read();
      touch();
      if (next.done) {
        break;
      }
      leftover = Buffer.concat([leftover, Buffer.from(next.value)]);
      if (!sawHeader) {
        if (leftover.length === 0) {
          continue;
        }
        if (looksJson(res, leftover)) {
          throw new Error("gsv tts json");
        }
        if (leftover.toString("ascii", 0, 4) === "RIFF") {
          if (leftover.length < 44) {
            continue;
          }
          const wav = pcmFromWav(leftover);
          if (!wav) {
            throw new Error("gsv wav");
          }
          this.emitRate(wav.rate);
          leftover = Buffer.from(wav.pcm);
        }
        sawHeader = true;
      }
      const even = leftover.length - (leftover.length % 2);
      if (even > 0) {
        this.emitPcm(leftover.subarray(0, even));
        counter.bytes += even;
        leftover = Buffer.from(leftover.subarray(even));
      }
    }
    if (leftover.length >= 2) {
      this.emitPcm(leftover);
      counter.bytes += leftover.length;
    }
  }

  async finish(): Promise<void> {
    this.onDone();
  }

  cancel(): void {
    this.cancelled = true;
    const controller = this.abort;
    this.abort = null;
    controller?.abort();
  }
}
