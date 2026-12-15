interface VoiceAudioHooks {
  onStarted: (run: number) => void;
  onStopped: (run: number) => void;
  onDrained: (run: number) => void;
  /** 第 index 句真正开始出声。 */
  onSentenceStart: (run: number, index: number) => void;
  /** 第 index 句的音频播完。 */
  onSentenceEnd: (run: number, index: number) => void;
}

const VOICE_SILENT_WAV =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA=";

/**
 * GSV 每句开头常有一两百毫秒静音/气口，首字要落在真正出声的采样点上。
 * 用 10ms 窗口的能量判（语音波形每几毫秒就过零，按"连续样本"判永远不成立）。
 */
const ONSET_WINDOW_SEC = 0.01;
const ONSET_RMS = 0.01;
const ONSET_KEEP_SEC = 0.005;

function voiceOnset(samples: Float32Array, sampleRate: number): number {
  const win = Math.max(16, Math.floor(sampleRate * ONSET_WINDOW_SEC));
  const keep = Math.floor(sampleRate * ONSET_KEEP_SEC);
  for (let start = 0; start + win <= samples.length; start += win) {
    let sum = 0;
    for (let i = start; i < start + win; i += 1) {
      const v = samples[i] ?? 0;
      sum += v * v;
    }
    if (Math.sqrt(sum / win) >= ONSET_RMS) {
      return Math.max(0, start - keep);
    }
  }
  return -1;
}

function pcm16ToFloat(pcm: ArrayBuffer): Float32Array {
  const sampleCount = Math.floor(pcm.byteLength / 2);
  const pcm16 = new Int16Array(pcm, 0, sampleCount);
  const floats = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    floats[i] = (pcm16[i] ?? 0) / 32768;
  }
  return floats;
}

/** 唯一 PCM 输出：实时与 /v1/tts 两条来源都排到这里，Live2D 口型也只在这里喂。 */
class VoiceAudioOutput {
  private readonly hooks: VoiceAudioHooks;
  private ctx: AudioContext | null = null;
  private run = -1;
  private runRate = 22050;
  private scheduleAt = 0;
  private sources: AudioBufferSourceNode[] = [];
  private started = false;
  private onsetArmed = false;
  private finishRequested = false;
  private ended = false;
  private startTimer: number | null = null;
  private finishTimer: number | null = null;
  private pinged = false;
  /** 本轮第一句的句号，首字链路会把它的开播也一并报出去。 */
  private firstIndex = -1;
  /** 已经报过开播的最大句号；-1 表示当前没有句子在播。 */
  private announcedIndex = -1;
  /** 已排期（还在等开播）的最大句号。 */
  private scheduledSentence = -1;
  /** 已安排开播的最大句号，避免同一句的多个块重复排定时器。 */
  private armedSentence = -1;
  private sentenceTimers: number[] = [];
  private pendingByIndex = new Map<number, number>();

  constructor(hooks: VoiceAudioHooks) {
    this.hooks = hooks;
  }

  unlock(): AudioContext | null {
    const Ctor =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) {
      return null;
    }
    if (!this.ctx || this.ctx.state === "closed") {
      try {
        this.ctx = new Ctor({ sinkId: "" } as AudioContextOptions);
      } catch {
        this.ctx = new Ctor();
      }
      this.pinged = false;
      const withSink = this.ctx as AudioContext & {
        setSinkId?: (id: string) => Promise<void>;
      };
      if (typeof withSink.setSinkId === "function") {
        void withSink.setSinkId("");
      }
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    // 每个 PCM 块都新建 Audio 去解锁会把主线程拖慢，只在新建 AudioContext 时做一次。
    if (!this.pinged) {
      this.pinged = true;
      const ping = new Audio(VOICE_SILENT_WAV);
      ping.volume = 0.01;
      void ping.play().catch(() => undefined);
    }
    return this.ctx;
  }

  setRate(rate: number): void {
    if (rate > 0) {
      this.runRate = rate;
    }
  }

  play(run: number, pcm: ArrayBuffer, sampleRate: number, index = -1): void {
    if (!(sampleRate > 0) || pcm.byteLength < 2) {
      return;
    }
    const ctx = this.unlock();
    if (!ctx) {
      return;
    }
    if (this.run !== run) {
      this.reset(this.run);
      this.run = run;
      this.runRate = sampleRate;
      this.scheduleAt = ctx.currentTime;
      this.started = false;
      this.onsetArmed = false;
      this.finishRequested = false;
      this.ended = false;
      this.firstIndex = -1;
      this.announcedIndex = -1;
      this.scheduledSentence = -1;
      this.armedSentence = -1;
      this.pendingByIndex.clear();
    }
    this.ended = false;
    if (index >= 0) {
      if (this.firstIndex < 0) {
        this.firstIndex = index;
      }
      this.scheduledSentence = Math.max(this.scheduledSentence, index);
    }
    const floats = pcm16ToFloat(pcm);
    if (floats.length === 0) {
      return;
    }
    // 还没放出文字时逐块找首字：找到就把这块的前导静音裁掉，文字排到真正出声的时刻。
    // 整块都是静音时照常整块播放（不能丢音频），只是暂不触发出字。
    let data = floats;
    let onsetInBlock = -1;
    if (!this.started) {
      const found = voiceOnset(floats, sampleRate);
      if (found >= 0) {
        onsetInBlock = found / sampleRate;
        data = floats.subarray(found);
      }
    }
    if (data.length <= 0) {
      return;
    }
    const buffer = ctx.createBuffer(1, data.length, sampleRate);
    buffer.getChannelData(0).set(data);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    const startAt = Math.max(ctx.currentTime, this.scheduleAt);
    src.start(startAt);
    this.scheduleAt = startAt + buffer.duration;
    this.sources.push(src);
    if (index >= 0) {
      this.pendingByIndex.set(index, (this.pendingByIndex.get(index) ?? 0) + 1);
      // 首句交给首字链路报开播（那边要裁掉前导静音），后面的句子一律按排期时刻报。
      // 不能等 started：合成快时后续句子的块会在首字触发前就到齐。
      if (this.firstIndex >= 0 && index > this.firstIndex) {
        this.armSentenceStart(run, index, (startAt - ctx.currentTime) * 1000 + this.outputDelayMs());
      }
    }
    src.onended = () => {
      this.sources = this.sources.filter((item) => item !== src);
      if (index >= 0) {
        this.endPending(run, index);
      }
      this.drain();
    };
    const onsetIn = Math.max(0, startAt - ctx.currentTime);
    petAvatarFeedPcm(data, sampleRate, Date.now() + onsetIn * 1000);
    if (!this.started) {
      if (onsetInBlock >= 0) {
        if (!this.onsetArmed) {
          this.onsetArmed = true;
          // 排期是"渲染线程取到"的时刻，真正从扬声器出来还差设备输出延迟。
          this.armStarted(run, (onsetIn + onsetInBlock) * 1000 + this.outputDelayMs(), true);
        }
      } else if (this.startTimer === null) {
        // 整块都是静音：先按块尾兜底，后续块找到首字会改成精确时刻。
        this.armStarted(run, (onsetIn + buffer.duration) * 1000 + 800, false);
      }
    }
  }

  private outputDelayMs(): number {
    const ctx = this.ctx;
    if (!ctx) {
      return 0;
    }
    const out = Number.isFinite(ctx.outputLatency) ? ctx.outputLatency : 0;
    return Math.min(250, Math.max(0, out * 1000));
  }

  private armStarted(run: number, delayMs: number, precise: boolean): void {
    if (!precise && this.startTimer !== null) {
      return;
    }
    if (this.startTimer !== null) {
      window.clearTimeout(this.startTimer);
      this.startTimer = null;
    }
    const delay = Math.max(0, delayMs);
    if (delay < 10) {
      this.fireStarted(run);
      return;
    }
    this.startTimer = window.setTimeout(() => {
      this.startTimer = null;
      this.fireStarted(run);
    }, delay);
  }

  private fireStarted(run: number): void {
    if (this.started || this.run !== run || this.ended) {
      return;
    }
    this.started = true;
    if (this.startTimer !== null) {
      window.clearTimeout(this.startTimer);
      this.startTimer = null;
    }
    if (this.firstIndex >= 0) {
      this.announceSentence(run, this.firstIndex);
    }
    this.hooks.onStarted(run);
  }

  /** 已排期到但还没开播的最大句号；speech 用它判断文字还能不能继续等同轮音频。 */
  scheduledIndex(): number {
    return this.run >= 0 && !this.ended ? this.scheduledSentence : -1;
  }

  private armSentenceStart(run: number, index: number, delayMs: number): void {
    if (index <= this.announcedIndex || index <= this.armedSentence) {
      return;
    }
    this.armedSentence = index;
    const delay = Math.max(0, delayMs);
    if (delay < 10) {
      this.announceSentence(run, index);
      return;
    }
    const timer = window.setTimeout(() => {
      this.sentenceTimers = this.sentenceTimers.filter((item) => item !== timer);
      this.announceSentence(run, index);
    }, delay);
    this.sentenceTimers.push(timer);
  }

  private announceSentence(run: number, index: number): void {
    if (this.run !== run || this.ended || index <= this.announcedIndex) {
      return;
    }
    this.announcedIndex = index;
    this.hooks.onSentenceStart(run, index);
  }

  private endPending(run: number, index: number): void {
    const left = (this.pendingByIndex.get(index) ?? 1) - 1;
    if (left > 0) {
      this.pendingByIndex.set(index, left);
      return;
    }
    this.pendingByIndex.delete(index);
    if (this.announcedIndex !== index) {
      return;
    }
    this.announcedIndex = -1;
    this.hooks.onSentenceEnd(run, index);
  }

  private flushSentence(): void {
    const run = this.run;
    const index = this.announcedIndex;
    this.announcedIndex = -1;
    if (run >= 0 && index >= 0) {
      this.hooks.onSentenceEnd(run, index);
    }
  }

  finish(run: number): void {
    if (this.run !== run) {
      return;
    }
    this.finishRequested = true;
    this.drain();
  }

  stop(run?: number): void {
    if (this.run < 0) {
      return;
    }
    if (typeof run === "number" && run !== this.run) {
      return;
    }
    this.reset(this.run);
  }

  isActive(run?: number): boolean {
    if (this.run < 0 || this.ended) {
      return false;
    }
    if (typeof run === "number" && run !== this.run) {
      return false;
    }
    const pendingAt = this.ctx ? this.scheduleAt - this.ctx.currentTime : 0;
    return this.sources.length > 0 || pendingAt > 0.01;
  }

  rate(): number {
    return this.runRate;
  }

  private drain(): void {
    if (!this.finishRequested || this.ended) {
      return;
    }
    const ctx = this.ctx;
    const remainMs = ctx ? Math.max(0, (this.scheduleAt - ctx.currentTime) * 1000) : 0;
    if (this.sources.length === 0 && remainMs <= 10) {
      this.complete();
      return;
    }
    if (this.finishTimer !== null) {
      return;
    }
    this.finishTimer = window.setTimeout(() => {
      this.finishTimer = null;
      this.drain();
    }, Math.max(40, remainMs + 60));
  }

  private complete(): void {
    const run = this.run;
    this.clearTimers();
    this.sources = [];
    this.flushSentence();
    this.pendingByIndex.clear();
    this.ended = true;
    this.finishRequested = false;
    this.started = false;
    this.onsetArmed = false;
    this.run = -1;
    this.scheduleAt = 0;
    this.firstIndex = -1;
    this.scheduledSentence = -1;
    this.armedSentence = -1;
    petAvatarMouthStop();
    if (run >= 0) {
      this.hooks.onDrained(run);
    }
  }

  private reset(run: number): void {
    const stopped = run >= 0;
    this.clearTimers();
    for (const src of this.sources) {
      try {
        src.stop();
      } catch {
        // 已经播完
      }
    }
    this.sources = [];
    this.flushSentence();
    this.pendingByIndex.clear();
    this.run = -1;
    this.scheduleAt = 0;
    this.started = false;
    this.onsetArmed = false;
    this.finishRequested = false;
    this.ended = false;
    this.firstIndex = -1;
    this.scheduledSentence = -1;
    this.armedSentence = -1;
    petAvatarMouthStop();
    if (stopped) {
      this.hooks.onStopped(run);
    }
  }

  private clearTimers(): void {
    if (this.startTimer !== null) {
      window.clearTimeout(this.startTimer);
      this.startTimer = null;
    }
    if (this.finishTimer !== null) {
      window.clearTimeout(this.finishTimer);
      this.finishTimer = null;
    }
    for (const timer of this.sentenceTimers) {
      window.clearTimeout(timer);
    }
    this.sentenceTimers = [];
  }
}
