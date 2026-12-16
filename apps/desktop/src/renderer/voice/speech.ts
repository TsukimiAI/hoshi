interface VoiceSpeechOptions {
  display: (
    text: string,
    emotion: Emotion,
    alive: () => boolean,
    first: boolean,
    index: number
  ) => Promise<void>;
  emotion: (emotion: Emotion) => void;
  state: (state: Live2dDriverState) => void;
  idle: () => void;
  error: (message: string) => void;
  drained: () => void;
  gapMs: () => number;
  /** 第 index 句真正开始出声。 */
  spoken?: (index: number) => void;
  /** 第 index 句播完。 */
  spokenEnd?: (index: number) => void;
  /** 第 index 句表情应用时机：音频真正开播，或无 TTS/失败时出字。 */
  sentenceEmotion?: (index: number, emotion: Emotion, gesture?: Live2dGesture) => void;
}

interface VoiceSentence {
  text: string;
  emotion: Emotion;
  gesture?: Live2dGesture;
  index: number;
  blocked: boolean;
}

interface VoiceTtsRecord {
  type?: string;
  run?: number;
  index?: number;
  text?: string;
  sampleRate?: number;
  message?: string;
}

/** 兜底：TTS 一直没出声也没报错时才放行文字，正常情况由第一段音频开闸。 */
const VOICE_GATE_FAILSAFE_MS = 20000;
const VOICE_TTS_TIMEOUT_MS = 60000;
/** 前瞻等待单句的上限：合成端卡住时也不能只显示一句。 */
const VOICE_LEAD_FAILSAFE_MS = 4000;

/** 句子出字 + 首字门控的调度器；音频走 VoiceAudioOutput，两种来源（/v1/tts 与 /v1/voice）共用。 */
class VoiceSpeech {
  private readonly opts: VoiceSpeechOptions;
  private readonly output: VoiceAudioOutput;
  private scope: { run: number; generation: number } | null = null;
  private runSeq = 0;
  private generationSeq = 0;
  private queue: VoiceSentence[] = [];
  private pumpToken = 0;
  private pumping = false;
  private gateOpen = false;
  private gateWaiters: Array<() => void> = [];
  private gateTimer: number | null = null;
  /** 一句前瞻：已开播的最大句号。 */
  private audioStartedIndex = -1;
  /** 合成链已结束且没有待播音频，此后不再按音频节流。 */
  private leadOpen = false;
  private leadWaiters: Array<() => void> = [];
  private ttsTimer: number | null = null;
  private shownAny = false;
  private audioStarted = false;
  private doneReceived = false;
  private ttsDone = true;
  private ttsFailed = false;
  private settled = true;
  private speakEnabled = false;
  private audioMuted = false;
  private nextIndex = 0;
  /** 回合内 index -> 该句表情与姿势，音频开播时按 index 取回。 */
  private sentenceEmotions = new Map<number, { emotion: Emotion; gesture?: Live2dGesture }>();
  private lastDisplayed: { index: number; emotion: Emotion; gesture?: Live2dGesture } | null = null;
  private suppressIdle = false;
  /** 上一轮落库的同伴情绪；PTT 路径拿不到实时状态，用它给 TTS 定语气。 */
  private companionEmotion: Emotion | null = null;

  private url = "";
  private ws: WebSocket | null = null;
  private outbox: string[] = [];
  private openRuns = new Set<number>();
  private pcmTarget: { run: number; index: number; sampleRate: number } | null = null;

  constructor(opts: VoiceSpeechOptions) {
    this.opts = opts;
    this.output = new VoiceAudioOutput({
      onStarted: (run) => this.onAudioStarted(run),
      onStopped: () => undefined,
      onDrained: (run) => this.onAudioDrained(run),
      onSentenceStart: (run, index) => this.onSentenceStart(run, index),
      onSentenceEnd: (run, index) => this.onSentenceEnd(run, index)
    });
  }

  configure(url: string): void {
    if (this.url === url) {
      return;
    }
    this.url = url;
    this.closeTts();
  }

  unlock(): void {
    this.output.unlock();
  }

  /**
   * mode=tts 时句子由 /v1/tts 合成；mode=remote 时音频由 /v1/voice 推进来。
   * remote 下 gate=true 时首句文字要等第一段音频真正开播再显示；tts 下文字直接上屏，音频随后跟上。
   */
  begin(mode: "tts" | "remote", gate: boolean): { run: number; generation: number } {
    this.cancelInternal();
    const scope = {
      run: this.runSeq + 1,
      generation: this.generationSeq + 1
    };
    this.runSeq = scope.run;
    this.generationSeq = scope.generation;
    this.scope = scope;
    this.speakEnabled = mode === "tts" && gate;
    this.audioMuted = false;
    this.queue = [];
    // 只有 remote（/v1/voice 推音频）才需要文字等音频开播；tts 首句直接上屏。
    this.gateOpen = !(mode === "remote" && gate);
    this.audioStartedIndex = -1;
    this.leadOpen = false;
    this.wakeLead();
    this.shownAny = false;
    this.audioStarted = false;
    this.doneReceived = false;
    this.ttsDone = !this.speakEnabled;
    this.ttsFailed = false;
    this.settled = false;
    this.nextIndex = 0;
    this.sentenceEmotions.clear();
    this.lastDisplayed = null;
    this.suppressIdle = false;
    this.opts.state("thinking");
    if (!this.gateOpen) {
      this.gateTimer = window.setTimeout(() => {
        this.gateTimer = null;
        if (this.scope === scope && !this.settled) {
          this.releaseGate();
        }
      }, VOICE_GATE_FAILSAFE_MS);
    }
    return scope;
  }

  say(text: string, emotion: Emotion, gesture?: Live2dGesture): void {
    const scope = this.scope;
    if (!scope || this.settled || !text) {
      return;
    }
    const index = this.nextIndex;
    this.nextIndex += 1;
    this.sentenceEmotions.set(index, gesture ? { emotion, gesture } : { emotion });
    const blocked = !this.shownAny && !this.gateOpen;
    this.queue.push({ text, emotion, ...(gesture ? { gesture } : {}), index, blocked });
    if (this.speakEnabled) {
      const ttsEmotion = this.companionEmotion ?? emotion;
      this.openRuns.add(scope.run);
      this.ttsSend({ type: "speak", run: scope.run, index, text, emotion: ttsEmotion });
    }
    this.ensurePump(scope);
  }

  setCompanionEmotion(emotion: Emotion | null): void {
    this.companionEmotion = emotion;
  }

  /** /v1/voice 推来的 PCM：由客户端按 audio_begin 的采样率逐块送进来。 */
  pushAudio(pcm: ArrayBuffer, sampleRate: number): void {
    const scope = this.scope;
    if (!scope || this.settled || this.audioMuted) {
      return;
    }
    this.output.play(scope.run, pcm, sampleRate);
  }

  end(): void {
    const scope = this.scope;
    if (!scope || this.settled) {
      return;
    }
    this.doneReceived = true;
    if (!this.speakEnabled) {
      this.ttsDone = true;
      this.output.finish(scope.run);
      // 远端这一轮完全没给音频时，文字不能一直关在闸门后。
      if (!this.audioStarted && !this.output.isActive(scope.run)) {
        this.releaseGate();
      }
      this.maybeSettle();
      return;
    }
    this.ttsSend({ type: "finish", run: scope.run });
    if (this.ttsTimer === null) {
      this.armTtsTimer(scope);
    }
    this.maybeSettle();
  }

  /** 每收到一段 PCM 就重新计时：慢后端只要还在出音就不算超时。 */
  private armTtsTimer(scope: { run: number }): void {
    this.clearTtsTimer();
    this.ttsTimer = window.setTimeout(() => {
      this.ttsTimer = null;
      if (this.scope !== scope || this.settled) {
        return;
      }
      this.ttsFailed = true;
      this.ttsDone = true;
      this.releaseGate();
      this.wakeLead();
      this.fallbackDisplayedEmotion();
      this.output.finish(scope.run);
      this.opts.error("语音合成超时");
      this.maybeSettle();
    }, VOICE_TTS_TIMEOUT_MS);
  }

  fail(message?: string): void {
    const scope = this.scope;
    if (!scope || this.settled) {
      return;
    }
    this.doneReceived = true;
    this.ttsDone = true;
    this.ttsFailed = true;
    this.releaseGate();
    this.wakeLead();
    this.clearTtsTimer();
    if (this.speakEnabled) {
      this.ttsInterrupt(scope.run);
    }
    this.output.stop(scope.run);
    if (message) {
      this.opts.error(message);
    }
    this.maybeSettle();
  }

  /**
   * 只有 TTS 出问题：关掉这一轮的合成，文字照常显示。
   * 不能复用 fail()，那会把 doneReceived 也置真，后面推来的句子全被丢掉。
   */
  markTtsFailed(message?: string): void {
    const scope = this.scope;
    if (!scope || this.settled) {
      return;
    }
    this.speakEnabled = false;
    this.openRuns.clear();
    this.fallbackDisplayedEmotion();
    this.onTtsError(scope.run, message ?? "语音合成失败");
  }

  cancel(): void {
    this.cancelInternal();
  }

  stopAudio(): void {
    const scope = this.scope;
    if (!scope || this.settled) {
      return;
    }
    this.speakEnabled = false;
    this.audioMuted = true;
    this.ttsDone = true;
    this.releaseGate();
    this.wakeLead();
    this.clearTtsTimer();
    this.ttsInterrupt(scope.run);
    this.output.stop(scope.run);
    this.suppressIdle = true;
    this.maybeSettle();
    this.suppressIdle = false;
  }

  idle(): boolean {
    return this.settled;
  }

  activeRun(): number {
    return this.scope?.run ?? 0;
  }

  started(): boolean {
    return this.audioStarted;
  }

  private cancelInternal(): void {
    this.pumpToken += 1;
    this.pumping = false;
    this.queue = [];
    this.sentenceEmotions.clear();
    this.lastDisplayed = null;
    this.clearTimers();
    this.releaseGate();
    this.audioStartedIndex = -1;
    this.leadOpen = false;
    this.wakeLead();
    const scope = this.scope;
    if (scope) {
      if (this.speakEnabled) {
        this.ttsInterrupt(scope.run);
      }
      this.output.stop(scope.run);
    }
    this.scope = null;
    this.settled = true;
  }

  private ensurePump(scope: { run: number }): void {
    if (this.pumping || this.settled || this.scope !== scope) {
      return;
    }
    void this.pumpLoop(scope);
  }

  private async pumpLoop(scope: { run: number }): Promise<void> {
    this.pumping = true;
    const token = this.pumpToken + 1;
    this.pumpToken = token;
    try {
      while (this.pumpToken === token && this.scope === scope && !this.settled) {
        const task = this.queue[0];
        if (!task) {
          break;
        }
        if (task.blocked && !this.gateOpen) {
          await this.waitGate();
          continue;
        }
        if (!this.canShow(task.index)) {
          await this.waitLead(task.index);
          continue;
        }
        this.queue.shift();
        const first = !this.shownAny;
        this.shownAny = true;
        this.lastDisplayed = { index: task.index, emotion: task.emotion, ...(task.gesture ? { gesture: task.gesture } : {}) };
        if (!this.speakEnabled || this.ttsFailed || this.leadOpen) {
          this.opts.sentenceEmotion?.(task.index, task.emotion, task.gesture);
        }
        await this.opts.display(
          task.text,
          task.emotion,
          () => this.pumpToken === token && this.scope === scope && !this.settled,
          first,
          task.index
        );
        if (this.pumpToken !== token || this.scope !== scope || this.settled) {
          return;
        }
        const gap = this.opts.gapMs();
        if (this.queue.length > 0 && gap > 0) {
          await waitMs(gap);
        }
      }
    } finally {
      if (this.pumpToken === token) {
        this.pumping = false;
        this.maybeSettle();
      }
    }
  }

  private waitGate(): Promise<void> {
    if (this.gateOpen) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.gateWaiters.push(resolve);
    });
  }

  private releaseGate(): void {
    if (this.gateTimer !== null) {
      window.clearTimeout(this.gateTimer);
      this.gateTimer = null;
    }
    this.gateOpen = true;
    const waiters = this.gateWaiters;
    this.gateWaiters = [];
    for (const wake of waiters) {
      wake();
    }
  }

  /** 只卡展示不卡合成：文字最多领先语音一句。 */
  private canShow(index: number): boolean {
    if (!this.speakEnabled || this.ttsFailed || this.leadOpen) {
      return true;
    }
    return index <= this.audioStartedIndex + 1;
  }

  private waitLead(index: number): Promise<void> {
    if (this.canShow(index)) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        if (this.audioStartedIndex < index - 1) {
          this.audioStartedIndex = index - 1;
        }
        this.wakeLead();
      }, VOICE_LEAD_FAILSAFE_MS);
      this.leadWaiters.push(() => {
        window.clearTimeout(timer);
        resolve();
      });
    });
  }

  private wakeLead(): void {
    const waiters = this.leadWaiters;
    this.leadWaiters = [];
    for (const wake of waiters) {
      wake();
    }
  }

  private onSentenceStart(run: number, index: number): void {
    const scope = this.scope;
    if (!scope || scope.run !== run || this.settled || index < 0) {
      return;
    }
    if (index > this.audioStartedIndex) {
      this.audioStartedIndex = index;
      this.wakeLead();
    }
    const stored = this.sentenceEmotions.get(index);
    if (stored) {
      this.opts.sentenceEmotion?.(index, stored.emotion, stored.gesture);
    }
    this.opts.spoken?.(index);
  }

  /** 音频路径失效时回退到已上屏句子的表情，控制器按 index 去重。 */
  private fallbackDisplayedEmotion(): void {
    const last = this.lastDisplayed;
    if (last) {
      this.opts.sentenceEmotion?.(last.index, last.emotion, last.gesture);
    }
  }

  private onSentenceEnd(run: number, index: number): void {
    const scope = this.scope;
    if (!scope || scope.run !== run) {
      return;
    }
    this.opts.spokenEnd?.(index);
  }

  private onAudioStarted(run: number): void {
    const scope = this.scope;
    if (!scope || scope.run !== run || this.settled) {
      return;
    }
    if (!this.audioStarted) {
      this.audioStarted = true;
      this.opts.state("speaking");
    }
    this.releaseGate();
  }

  private onAudioDrained(run: number): void {
    const scope = this.scope;
    if (!scope || scope.run !== run) {
      return;
    }
    // 播完都没等来 onStarted 的极端情况也别把文字卡死。
    if (!this.audioStarted) {
      this.releaseGate();
    }
    // 音频已经全部播完，剩下的句子没必要再等。
    this.leadOpen = true;
    this.wakeLead();
    this.fallbackDisplayedEmotion();
    this.opts.drained();
    this.maybeSettle();
  }

  private maybeSettle(): void {
    const scope = this.scope;
    if (!scope || this.settled) {
      return;
    }
    if (!this.doneReceived || (!this.ttsDone && !this.ttsFailed)) {
      return;
    }
    if (this.pumping || this.queue.length > 0) {
      return;
    }
    if (this.output.isActive(scope.run)) {
      return;
    }
    this.settled = true;
    this.scope = null;
    this.clearTimers();
    if (this.suppressIdle) {
      return;
    }
    this.opts.state("idle");
    this.opts.idle();
  }

  private clearTtsTimer(): void {
    if (this.ttsTimer !== null) {
      window.clearTimeout(this.ttsTimer);
      this.ttsTimer = null;
    }
  }

  private clearTimers(): void {
    if (this.gateTimer !== null) {
      window.clearTimeout(this.gateTimer);
      this.gateTimer = null;
    }
    this.clearTtsTimer();
  }

  private ttsSend(message: object): void {
    const text = JSON.stringify(message);
    const socket = this.ws;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(text);
      return;
    }
    this.outbox.push(text);
    this.ensureTts();
  }

  private ensureTts(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (!this.url) {
      this.failOpen("语音服务未配置");
      return;
    }
    const socket = new WebSocket(this.url);
    socket.binaryType = "arraybuffer";
    this.ws = socket;
    socket.addEventListener("open", () => {
      if (this.ws !== socket) {
        return;
      }
      const pending = this.outbox;
      this.outbox = [];
      for (const text of pending) {
        socket.send(text);
      }
    });
    socket.addEventListener("message", (event) => {
      if (this.ws === socket) {
        this.onTtsMessage(event.data);
      }
    });
    socket.addEventListener("close", () => {
      if (this.ws === socket) {
        this.ws = null;
      }
      this.pcmTarget = null;
      this.failOpen("语音连接已断开");
    });
    socket.addEventListener("error", () => {
      // close 会跟随触发，错误统一在那里收尾
    });
  }

  private closeTts(): void {
    this.outbox = [];
    this.openRuns.clear();
    this.pcmTarget = null;
    const socket = this.ws;
    this.ws = null;
    if (socket) {
      try {
        socket.close();
      } catch {
        // 已断开
      }
    }
  }

  private ttsInterrupt(run: number): void {
    this.openRuns.delete(run);
    if (this.pcmTarget?.run === run) {
      this.pcmTarget = null;
    }
    this.ttsSend({ type: "interrupt", run });
  }

  private onTtsMessage(data: ArrayBuffer | Blob | string): void {
    if (typeof data !== "string") {
      if (data instanceof ArrayBuffer) {
        this.emitPcm(data);
      } else if (typeof Blob !== "undefined" && data instanceof Blob) {
        void data.arrayBuffer().then((buf) => this.emitPcm(buf));
      }
      return;
    }
    let rec: VoiceTtsRecord;
    try {
      rec = JSON.parse(data) as VoiceTtsRecord;
    } catch {
      return;
    }
    if (rec.type === "pcm_begin" && typeof rec.run === "number" && typeof rec.sampleRate === "number") {
      this.pcmTarget = {
        run: rec.run,
        index: typeof rec.index === "number" ? rec.index : 0,
        sampleRate: rec.sampleRate
      };
      return;
    }
    if (rec.type === "speak_start" && typeof rec.run === "number") {
      return;
    }
    if (rec.type === "sentence_skip" && typeof rec.run === "number") {
      this.onSentenceSkip(rec.run, typeof rec.index === "number" ? rec.index : 0);
      return;
    }
    if (rec.type === "tts_done" && typeof rec.run === "number") {
      this.openRuns.delete(rec.run);
      this.pcmTarget = null;
      this.onTtsDone(rec.run);
      return;
    }
    if (rec.type === "error") {
      const message = typeof rec.message === "string" ? rec.message : "语音合成失败";
      if (typeof rec.run === "number") {
        this.openRuns.delete(rec.run);
        this.onTtsError(rec.run, message);
      } else {
        this.failOpen(message);
      }
    }
  }

  private emitPcm(pcm: ArrayBuffer): void {
    const target = this.pcmTarget;
    if (!target || pcm.byteLength < 2) {
      return;
    }
    const scope = this.scope;
    if (!scope || scope.run !== target.run || this.settled || this.audioMuted) {
      return;
    }
    this.output.play(target.run, pcm, target.sampleRate, target.index);
    if (!this.ttsDone) {
      this.armTtsTimer(scope);
    }
  }

  private onSentenceSkip(run: number, index: number): void {
    const scope = this.scope;
    if (!scope || scope.run !== run) {
      return;
    }
    // 被跳过的句子永远不会出声，前瞻必须跟着越过它。
    if (index > this.audioStartedIndex) {
      this.audioStartedIndex = index;
      this.wakeLead();
    }
    if (this.gateOpen) {
      return;
    }
    const first = this.queue.find((task) => task.blocked);
    if (first && first.index === index) {
      this.releaseGate();
    }
  }

  private onTtsDone(run: number): void {
    const scope = this.scope;
    if (!scope || scope.run !== run) {
      return;
    }
    this.ttsDone = true;
    this.clearTtsTimer();
    this.output.finish(run);
    // 整轮都没有音频（后端跳过/静默）时，文字不能一直关在闸门后面。
    if (!this.audioStarted) {
      this.releaseGate();
      this.fallbackDisplayedEmotion();
    }
    // 还有已排期、没开播的句子就继续等；都播过了才解除前瞻。
    if (this.output.scheduledIndex() <= this.audioStartedIndex) {
      this.leadOpen = true;
      this.wakeLead();
    }
    this.maybeSettle();
  }

  private onTtsError(run: number, message: string): void {
    const scope = this.scope;
    if (!scope || scope.run !== run || this.settled) {
      return;
    }
    this.ttsDone = true;
    this.ttsFailed = true;
    this.clearTtsTimer();
    this.releaseGate();
    this.wakeLead();
    this.fallbackDisplayedEmotion();
    this.output.finish(run);
    this.opts.error(message);
    this.maybeSettle();
  }

  private failOpen(message: string): void {
    if (this.openRuns.size === 0) {
      return;
    }
    const runs = Array.from(this.openRuns);
    this.openRuns.clear();
    this.outbox = [];
    for (const run of runs) {
      this.onTtsError(run, message);
    }
  }
}
