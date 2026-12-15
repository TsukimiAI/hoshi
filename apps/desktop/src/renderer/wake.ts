// 常开唤醒采集：只在语音空闲时开流，凑 100ms 一帧送主进程 KWS，命中后把末尾约 1.2s 交给实时。
const WAKE_FRAME_SAMPLES = 1600;
const WAKE_PRE_ROLL_SAMPLES = 19200;
const WAKE_RATE = 16000;
const START_DEBOUNCE_MS = 300;

interface WakeSettingsLite {
  enabled: boolean;
  defaultKeyword: string;
  sensitivity: "sensitive" | "standard" | "strict";
  silenceMs: number;
}

interface WakeRunnerHooks {
  onWake: (keyword: string, preRoll: Float32Array[]) => void;
  onStatus: (text: string) => void;
}

class WakeRunner {
  private settings: WakeSettingsLite | null = null;
  private readonly hooks: WakeRunnerHooks;
  private capture: MicCapture | null = null;
  private resampler = new StreamingResampler();
  private resamplerRate = 0;
  private pending = new Float32Array(0);
  private preRoll: Float32Array[] = [];
  private preRollSize = 0;
  private inflight = false;
  private starting = false;
  private wanted = false;
  private debounce: number | null = null;

  constructor(hooks: WakeRunnerHooks) {
    this.hooks = hooks;
    const hoshi = (window as Window & { hoshi?: HoshiApi }).hoshi;
    hoshi?.onWakeEvent((event) => {
      if (event.type === "error") {
        this.hooks.onStatus(`唤醒: ${event.message}`);
        void this.stop();
        return;
      }
      void this.handleKeyword(event.keyword);
    });
  }

  configure(settings: WakeSettingsLite): void {
    this.settings = settings;
    if (!settings.enabled && this.wanted) {
      void this.stop();
    }
  }

  /** 语音空闲时才允许开流；其他状态由调用方直接 stop。 */
  async start(): Promise<void> {
    if (!this.settings?.enabled || this.capture || this.starting) {
      this.wanted = true;
      return;
    }
    this.wanted = true;
    if (this.debounce !== null) {
      window.clearTimeout(this.debounce);
    }
    await new Promise<void>((resolve) => {
      this.debounce = window.setTimeout(() => {
        this.debounce = null;
        resolve();
      }, START_DEBOUNCE_MS);
    });
    if (!this.wanted || !this.settings?.enabled || this.capture) {
      return;
    }
    await this.open();
  }

  async stop(): Promise<void> {
    this.wanted = false;
    if (this.debounce !== null) {
      window.clearTimeout(this.debounce);
      this.debounce = null;
    }
    const capture = this.capture;
    this.capture = null;
    if (!capture) {
      return;
    }
    await closeMicCapture(capture);
    this.pending = new Float32Array(0);
    this.preRoll = [];
    this.preRollSize = 0;
    this.inflight = false;
    const hoshi = (window as Window & { hoshi?: HoshiApi }).hoshi;
    await hoshi?.wakeStop();
  }

  isRunning(): boolean {
    return this.capture !== null;
  }

  private async open(): Promise<void> {
    const settings = this.settings;
    const hoshi = (window as Window & { hoshi?: HoshiApi }).hoshi;
    if (!settings || !hoshi) {
      return;
    }
    this.starting = true;
    try {
      const started = await hoshi.wakeStart({
        keyword: settings.defaultKeyword,
        sensitivity: settings.sensitivity
      });
      if (!started.ready) {
        this.wanted = false;
        this.hooks.onStatus(`唤醒: ${started.error ?? "不可用"}`);
        return;
      }
      const capture = await openMicCapture((input, rate) => this.onFrame(input, rate), { raw: true });
      if (!this.wanted) {
        await closeMicCapture(capture);
        await hoshi.wakeStop();
        return;
      }
      this.capture = capture;
      this.resampler.configure(capture.sampleRate, WAKE_RATE);
      this.resamplerRate = capture.sampleRate;
    } catch {
      this.wanted = false;
    } finally {
      this.starting = false;
    }
  }

  private onFrame(input: Float32Array, rate: number): void {
    if (!this.capture) {
      return;
    }
    if (this.resamplerRate !== rate) {
      this.resampler.configure(rate, WAKE_RATE);
      this.resamplerRate = rate;
    }
    const resampled = this.resampler.push(input);
    if (resampled.length === 0) {
      return;
    }
    this.pushPreRoll(resampled);
    const merged = new Float32Array(this.pending.length + resampled.length);
    merged.set(this.pending, 0);
    merged.set(resampled, this.pending.length);
    let offset = 0;
    while (merged.length - offset >= WAKE_FRAME_SAMPLES) {
      this.feed(merged.subarray(offset, offset + WAKE_FRAME_SAMPLES));
      offset += WAKE_FRAME_SAMPLES;
    }
    this.pending = merged.slice(offset);
  }

  private pushPreRoll(samples: Float32Array): void {
    this.preRoll.push(new Float32Array(samples));
    this.preRollSize += samples.length;
    while (this.preRollSize > WAKE_PRE_ROLL_SAMPLES && this.preRoll.length > 1) {
      const dropped = this.preRoll.shift();
      this.preRollSize -= dropped?.length ?? 0;
    }
  }

  private feed(frame: Float32Array): void {
    const hoshi = (window as Window & { hoshi?: HoshiApi }).hoshi;
    if (!hoshi || this.inflight) {
      return;
    }
    this.inflight = true;
    void hoshi.wakeFeed(new Float32Array(frame)).finally(() => {
      this.inflight = false;
    });
  }

  private async handleKeyword(keyword: string): Promise<void> {
    const preRoll = this.preRoll.map((chunk) => new Float32Array(chunk));
    await this.stop();
    this.hooks.onWake(keyword, preRoll);
  }
}

(globalThis as unknown as { hoshiWake: { WakeRunner: typeof WakeRunner } }).hoshiWake = { WakeRunner };
