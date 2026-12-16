interface VoiceClientHooks {
  getSessionId: () => Promise<string>;
  display: (
    text: string,
    emotion: Emotion,
    alive: () => boolean,
    first: boolean,
    index: number
  ) => Promise<void>;
  /** 第 index 句开始出声。 */
  spoken?: (index: number) => void;
  /** 第 index 句播完。 */
  spokenEnd?: (index: number) => void;
  /** 第 index 句表情应用（音频开播或无 TTS 回退）。 */
  sentenceEmotion?: (index: number, emotion: Emotion, gesture?: Live2dGesture) => void;
  emotion: (emotion: Emotion) => void;
  state: (state: Live2dDriverState) => void;
  speechIdle: () => void;
  status: (text: string) => void;
  gapMs: () => number;
  speakEnabled: () => boolean;
  transcribe: (audioWavBase64: string, sessionId: string) => Promise<string>;
  submit: (text: string, speak: boolean) => Promise<void>;
  live: (active: boolean) => void;
  pttBusy: (busy: boolean) => void;
  /** 实时识别过程中的草稿，终稿提交前还可改。 */
  draftText?: (text: string) => void;
  finalText: (text: string) => void;
  /** VAD 判定说完后自动收尾 PTT。 */
  pttAutoStop?: () => void;
  /** 实时轮开轮前补拍一张截图（服务端取图前会短暂等它落地）。 */
  refreshScreen?: (text: string) => void;
}

interface VoiceScopeLite {
  sessionId: string;
  turnId: string;
  generation: number;
}

function concatChunks(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * 实时语音 + 按住说话的唯一入口。index.ts 不再自己管 WS、麦克风、打断标志。
 * 协议类型与 packages/shared/src/voice.ts 同步（渲染端是经典脚本，不能 import）。
 */
class VoiceClient {
  private readonly hooks: VoiceClientHooks;
  private readonly speech: VoiceSpeech;
  private baseUrl = "";
  private token = "";
  private ws: WebSocket | null = null;
  private live = false;
  private reconnects = 0;
  private scope: VoiceScopeLite | null = null;
  private lastGeneration = 0;
  private audioRate = 22050;
  private mic: MicCapture | null = null;
  private resampler = new StreamingResampler();
  private resamplerRate = 0;
  private bargeGate = createLiveBargeGate();
  private bargeBuffer: BargeBuffer | null = null;
  private holdMic = false;
  private dropTailUntil = 0;
  private vadBargeGate = hoshiVadGate.createBargeGate();
  private lastSpeech = false;
  private vadAvailable = true;
  private vadSeq = 0;
  private pttSilence = hoshiVadGate.createPttSilence();
  private silenceMs = 1200;
  private pendingWakeKeyword = "";
  private pendingPreRoll: Float32Array | null = null;

  private pttCapture: MicCapture | null = null;
  private pttChunks: Float32Array[] = [];
  private pttRecording = false;
  private pttTranscribing = false;
  /** 每次 PTT 的令牌：松手早于 getUserMedia 返回时用它作废尚未建立的采集。 */
  private pttSeq = 0;
  private pttCapturing = false;
  /** 终稿之后、回到聆听之前，不再把 partial 写进输入框。 */
  private draftOpen = true;

  constructor(hooks: VoiceClientHooks) {
    this.hooks = hooks;
    this.speech = new VoiceSpeech({
      display: hooks.display,
      emotion: hooks.emotion,
      state: hooks.state,
      idle: hooks.speechIdle,
      error: (message) => hooks.status(`语音: ${message}`),
      drained: () => this.onAudioDrained(),
      gapMs: hooks.gapMs,
      spoken: (index) => hooks.spoken?.(index),
      spokenEnd: (index) => hooks.spokenEnd?.(index),
      sentenceEmotion: (index, emotion, gesture) => hooks.sentenceEmotion?.(index, emotion, gesture)
    });
  }

  configure(baseUrl: string, token: string): void {
    this.baseUrl = baseUrl;
    this.token = token;
    this.speech.configure(this.wsUrl("/v1/tts"));
  }

  setSilenceMs(ms: number): void {
    if (Number.isFinite(ms) && ms > 0) {
      this.silenceMs = ms;
    }
  }

  unlock(): void {
    this.speech.unlock();
  }

  beginTurn(speak: boolean): { run: number; generation: number } {
    return this.speech.begin("tts", speak);
  }

  say(text: string, emotion: Emotion, gesture?: Live2dGesture): void {
    this.speech.say(text, emotion, gesture);
  }

  setCompanionEmotion(emotion: Emotion | null): void {
    this.speech.setCompanionEmotion(emotion);
  }

  endTurn(run?: number): void {
    if (run !== undefined && this.speech.activeRun() !== run) {
      return;
    }
    this.speech.end();
  }

  failTurn(run?: number, message?: string): void {
    if (run !== undefined && this.speech.activeRun() !== run) {
      return;
    }
    this.speech.fail(message);
  }

  cancelSpeech(): void {
    this.speech.cancel();
  }

  stopAudio(): void {
    this.speech.stopAudio();
  }

  idle(): boolean {
    return this.speech.idle();
  }

  activeRun(): number {
    return this.speech.activeRun();
  }

  busy(): boolean {
    return this.live || this.pttRecording || this.pttTranscribing || !this.speech.idle();
  }

  isLive(): boolean {
    return this.live;
  }

  async toggleLive(): Promise<void> {
    if (this.live) {
      await this.stopLive();
      return;
    }
    await this.startLive();
  }

  /** 切会话/删会话时必须先停实时，否则还绑着旧 sessionId。 */
  async reset(): Promise<void> {
    await this.stopLive();
    this.scope = null;
    this.closeSocket();
  }

  async startLive(hint?: { keyword: string; preRoll?: Float32Array[] }): Promise<void> {
    const sessionId = await this.hooks.getSessionId();
    this.live = true;
    this.draftOpen = true;
    this.reconnects = 0;
    this.holdMic = false;
    this.dropTailUntil = 0;
    this.bargeGate = createLiveBargeGate();
    this.vadBargeGate = hoshiVadGate.createBargeGate();
    this.lastSpeech = false;
    this.bargeBuffer = null;
    this.pendingWakeKeyword = hint?.keyword.trim() ?? "";
    this.pendingPreRoll = hint?.preRoll && hint.preRoll.length > 0 ? concatChunks(hint.preRoll) : null;
    this.hooks.live(true);
    this.hooks.status("实时: 连接中");
    try {
      await this.openSocket(sessionId);
      if (this.pendingWakeKeyword) {
        this.send({ type: "wake_hint", keyword: this.pendingWakeKeyword });
      }
      this.send({ type: "live_start" });
      await this.startMic();
      this.hooks.status("实时: 聆听中");
    } catch (error) {
      await this.stopLive();
      const name = error instanceof DOMException ? error.name : "";
      if (name === "NotAllowedError" || name === "NotFoundError" || name === "SecurityError") {
        this.hooks.status("请在系统设置中允许麦克风");
      } else {
        this.hooks.status("实时: 启动失败");
      }
    }
  }

  async stopLive(): Promise<void> {
    const wasLive = this.live;
    this.live = false;
    this.draftOpen = true;
    this.holdMic = false;
    this.dropTailUntil = 0;
    this.bargeBuffer = null;
    this.scope = null;
    this.pendingWakeKeyword = "";
    this.pendingPreRoll = null;
    this.vadSeq += 1;
    this.lastSpeech = false;
    this.hooks.live(false);
    this.speech.cancel();
    this.closeSocket();
    await this.stopMic();
    void this.resetVad();
    if (wasLive) {
      this.hooks.status("就绪");
    }
  }

  async startPtt(): Promise<void> {
    if (this.pttRecording || this.pttTranscribing || this.pttCapturing) {
      return;
    }
    const seq = this.pttSeq + 1;
    this.pttSeq = seq;
    this.pttCapturing = true;
    this.pttChunks = [];
    this.pttSilence = hoshiVadGate.createPttSilence();
    void this.resetVad();
    let capture: MicCapture | null = null;
    try {
      capture = await openMicCapture((input, rate) => {
        this.pttChunks.push(new Float32Array(input));
        this.feedPttVad(input, rate);
      });
    } finally {
      this.pttCapturing = false;
    }
    // 松手早于麦克风就绪：这一路采集已经作废，立刻关掉，否则麦克风永远开着。
    if (seq !== this.pttSeq) {
      await closeMicCapture(capture);
      return;
    }
    this.pttCapture = capture;
    this.pttRecording = true;
  }

  /** 正在采集或还在等 getUserMedia；收尾不能因为指针状态被跳过。 */
  pttActive(): boolean {
    return this.pttRecording || this.pttCapturing;
  }

  async finishPtt(): Promise<void> {
    if (this.pttTranscribing) {
      return;
    }
    // 让尚未完成的 startPtt 作废。
    this.pttSeq += 1;
    const capture = this.pttCapture;
    const chunks = this.pttChunks;
    this.pttCapture = null;
    this.pttChunks = [];
    this.pttRecording = false;
    void this.resetVad();
    if (!capture) {
      return;
    }
    await closeMicCapture(capture, (tail) => chunks.push(tail));
    const total = chunks.reduce((n, chunk) => n + chunk.length, 0);
    const merged = new Float32Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    const samples = resampleLinear(merged, capture.sampleRate, PTT_SAMPLE_RATE);
    const duration = samples.length / PTT_SAMPLE_RATE;
    if (duration < PTT_MIN_SECONDS || pcmRms(samples) < PTT_SILENCE_RMS) {
      this.hooks.status("未识别到语音");
      return;
    }
    this.pttTranscribing = true;
    this.hooks.pttBusy(true);
    this.hooks.status("识别中");
    this.hooks.state("thinking");
    let submitted = false;
    try {
      const sessionId = await this.hooks.getSessionId();
      const wav = encodePcm16MonoWav(floatToPcm16(samples), PTT_SAMPLE_RATE);
      const text = await this.hooks.transcribe(u8ToBase64(wav), sessionId);
      if (!text) {
        this.hooks.status("未识别到语音");
        return;
      }
      submitted = true;
      await this.hooks.submit(text, true);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        this.hooks.status("识别超时");
      } else {
        this.hooks.status(`错误: ${error instanceof Error ? error.message : "识别失败"}`);
      }
    } finally {
      this.pttTranscribing = false;
      this.hooks.pttBusy(false);
      if (!submitted) {
        this.hooks.state("idle");
      }
    }
  }

  private wsUrl(path: string): string {
    const base = `${this.baseUrl.replace(/^http/, "ws")}${path}`;
    const token = encodeURIComponent(this.token);
    return `${base}${path.includes("?") ? "&" : "?"}token=${token}`;
  }

  private send(message: object): void {
    const socket = this.ws;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }

  private sendPcm(samples: Float32Array): void {
    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }
    const pcm = floatToPcm16(samples);
    socket.send(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
  }

  private async openSocket(sessionId: string): Promise<void> {
    this.closeSocket();
    this.scope = null;
    this.lastGeneration = 0;
    const socket = new WebSocket(this.wsUrl("/v1/voice"));
    socket.binaryType = "arraybuffer";
    this.ws = socket;
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener(
        "open",
        () => {
          socket.send(JSON.stringify({ type: "hello", sessionId }));
          resolve();
        },
        { once: true }
      );
      socket.addEventListener("error", () => reject(new Error("voice ws failed")), {
        once: true
      });
    });
    socket.addEventListener("message", (event) => this.onPayload(event.data));
    socket.addEventListener("close", () => this.onSocketClose(socket));
  }

  private closeSocket(): void {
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

  private onSocketClose(socket: WebSocket): void {
    if (this.ws === socket) {
      this.ws = null;
    }
    if (!this.live) {
      return;
    }
    if (this.reconnects < 1) {
      this.reconnects += 1;
      void (async () => {
        try {
          const sessionId = await this.hooks.getSessionId();
          await this.openSocket(sessionId);
          this.send({ type: "live_start" });
        } catch {
          await this.stopLive();
          this.hooks.status("实时: 连接失败");
        }
      })();
      return;
    }
    void this.stopLive();
    this.hooks.status("实时: 已断开");
  }

  private async startMic(): Promise<void> {
    await this.stopMic();
    const capture = await openMicCapture((input, rate) => this.onMicFrame(input, rate));
    if (!this.live) {
      await closeMicCapture(capture);
      return;
    }
    this.mic = capture;
    this.resampler.configure(capture.sampleRate, PTT_SAMPLE_RATE);
    this.resamplerRate = capture.sampleRate;
    this.bargeBuffer = new BargeBuffer(PTT_SAMPLE_RATE);
  }

  private async stopMic(): Promise<void> {
    const capture = this.mic;
    this.mic = null;
    await closeMicCapture(capture);
  }

  private onMicFrame(input: Float32Array, rate: number): void {
    if (!this.live) {
      return;
    }
    if (this.resamplerRate !== rate) {
      this.resampler.configure(rate, PTT_SAMPLE_RATE);
      this.resamplerRate = rate;
    }
    const resampled = this.resampler.push(input);
    if (resampled.length === 0) {
      return;
    }
    this.feedVad(resampled);
    if (Date.now() < this.dropTailUntil) {
      return;
    }
    const frameMs = (resampled.length / PTT_SAMPLE_RATE) * 1000;
    if (!this.holdMic) {
      // 聆听阶段必须全帧上行：服务端靠静音判句尾。
      this.bargeBuffer?.clear();
      this.sendPcm(resampled);
      return;
    }
    const barge = this.vadAvailable
      ? hoshiVadGate.tickBargeGate(this.vadBargeGate, this.lastSpeech, frameMs, LIVE_BARGE_HOLD_MS).barge
      : tickLiveBargeGate(this.bargeGate, pcmRms(resampled), frameMs, true).barge;
    if (barge) {
      this.vadBargeGate = hoshiVadGate.createBargeGate();
      this.bargeGate = createLiveBargeGate();
      this.handleBarge(resampled);
      return;
    }
    this.bargeBuffer?.push(resampled);
  }

  private feedVad(samples: Float32Array): void {
    const hoshi = (window as Window & { hoshi?: HoshiApi }).hoshi;
    if (!this.vadAvailable || !hoshi?.vadFeed) {
      this.vadAvailable = false;
      return;
    }
    const seq = ++this.vadSeq;
    void hoshi
      .vadFeed(new Float32Array(samples))
      .then((result) => {
        if (seq !== this.vadSeq) {
          return;
        }
        this.lastSpeech = result.speech === true;
      })
      .catch(() => {
        this.vadAvailable = false;
      });
  }

  private feedPttVad(input: Float32Array, rate: number): void {
    const hoshi = (window as Window & { hoshi?: HoshiApi }).hoshi;
    if (!this.vadAvailable || !hoshi?.vadFeed) {
      return;
    }
    if (!this.pttRecording) {
      return;
    }
    const samples = resampleLinear(input, rate, PTT_SAMPLE_RATE);
    if (samples.length === 0) {
      return;
    }
    const frameMs = (samples.length / PTT_SAMPLE_RATE) * 1000;
    const seq = ++this.vadSeq;
    void hoshi
      .vadFeed(new Float32Array(samples))
      .then((result) => {
        if (seq !== this.vadSeq || !this.pttRecording) {
          return;
        }
        const tick = hoshiVadGate.tickPttSilence(
          this.pttSilence,
          result.speech === true,
          frameMs,
          this.silenceMs
        );
        if (tick.autoStop) {
          this.hooks.pttAutoStop?.();
        }
      })
      .catch(() => {
        this.vadAvailable = false;
      });
  }

  private async resetVad(): Promise<void> {
    const hoshi = (window as Window & { hoshi?: HoshiApi }).hoshi;
    this.vadSeq += 1;
    this.lastSpeech = false;
    try {
      await hoshi?.vadReset?.();
    } catch {
      this.vadAvailable = false;
    }
  }

  private flushPreRoll(): void {
    const preRoll = this.pendingPreRoll;
    this.pendingPreRoll = null;
    if (!preRoll || preRoll.length === 0) {
      return;
    }
    for (let offset = 0; offset < preRoll.length; offset += 3200) {
      this.sendPcm(preRoll.subarray(offset, Math.min(offset + 3200, preRoll.length)));
    }
  }

  private handleBarge(latest: Float32Array): void {
    this.holdMic = false;
    this.dropTailUntil = Date.now() + LIVE_BARGE_TAIL_MS;
    this.bargeGate = createLiveBargeGate();
    this.speech.cancel();
    this.hooks.state("listening");
    if (this.scope) {
      this.send({ type: "barge", scope: this.scope });
    }
    this.scope = null;
    // 门控期间被扣住的用户语音补发回去，别把打断后的开头吃掉。
    const buffer = this.bargeBuffer;
    this.bargeBuffer = new BargeBuffer(PTT_SAMPLE_RATE);
    if (!buffer) {
      return;
    }
    buffer.push(latest);
    const replay = buffer.drain();
    if (replay.length > 0) {
      this.sendPcm(replay);
    }
  }

  private onPayload(data: ArrayBuffer | Blob | string): void {
    if (typeof data !== "string") {
      if (data instanceof ArrayBuffer) {
        this.onAudio(data);
      } else if (typeof Blob !== "undefined" && data instanceof Blob) {
        void data.arrayBuffer().then((buf) => this.onAudio(buf));
      }
      return;
    }
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = String(rec.type ?? "");
    const incoming =
      typeof rec.scope === "object" && rec.scope ? (rec.scope as VoiceScopeLite) : null;
    if (incoming) {
      if (incoming.generation < this.lastGeneration) {
        return;
      }
      const same = this.scope !== null && incoming.generation === this.scope.generation;
      if (!same) {
        if (type === "final" && incoming.generation > this.lastGeneration) {
          this.scope = incoming;
          this.lastGeneration = incoming.generation;
        } else if (!(type === "partial" && this.scope === null)) {
          return;
        }
      }
    }
    if (type === "ready") {
      this.hooks.status(
        rec.asr === "whisper" ? "实时: 聆听中（本机）" : "实时: 聆听中（云端流式）"
      );
      this.flushPreRoll();
      return;
    }
    if (type === "status") {
      this.onStatus(String(rec.phase ?? ""));
      return;
    }
    if (type === "partial") {
      const text = String(rec.text ?? "").trim();
      if (text) {
        this.hooks.status(`实时: ${text}`);
        if (this.draftOpen) {
          this.hooks.draftText?.(text);
        }
      }
      return;
    }
    if (type === "final") {
      const text = String(rec.text ?? "").trim();
      if (text) {
        this.draftOpen = false;
        this.hooks.finalText(text);
        // 服务端这就要取屏幕了，补拍要立刻发出去，别等它空手。
        this.hooks.refreshScreen?.(text);
      }
      return;
    }
    if (type === "sentence") {
      this.speech.say(
        String(rec.text ?? ""),
        rec.emotion as Emotion,
        typeof rec.gesture === "string" ? (rec.gesture as Live2dGesture) : undefined
      );
      return;
    }
    if (type === "emotion") {
      this.hooks.emotion(rec.emotion as Emotion);
      return;
    }
    if (type === "audio_begin") {
      const rate = Number(rec.sampleRate);
      if (Number.isFinite(rate) && rate > 0) {
        this.audioRate = rate;
      }
      return;
    }
    if (type === "audio_end" || type === "audio_skip") {
      return;
    }
    if (type === "turn_done") {
      this.speech.end();
      return;
    }
    if (type === "error") {
      const message = String(rec.message ?? "错误");
      if (rec.source === "asr") {
        this.hooks.status(`实时: ${message}`);
        return;
      }
      this.hooks.status(`实时: ${message}`);
      if (rec.fatal === "live") {
        // 实时没能启动：退出实时并关麦，别让 busy() 永远为真。
        this.hooks.state("idle");
        this.holdMic = false;
        void this.stopLive();
        return;
      }
      if (rec.scope) {
        // 只是这一轮的合成/对话出错：保留文字，服务端还会继续推句子。
        this.speech.markTtsFailed(message);
        return;
      }
      this.hooks.state("idle");
      this.holdMic = false;
      this.speech.fail();
    }
  }

  private onStatus(phase: string): void {
    if (phase === "idle") {
      void this.stopLive();
      return;
    }
    if (phase === "listening") {
      this.draftOpen = true;
      this.holdMic = false;
      this.dropTailUntil = 0;
      this.lastSpeech = false;
      this.vadBargeGate = hoshiVadGate.createBargeGate();
      this.hooks.state("listening");
      return;
    }
    if (phase === "thinking") {
      this.holdMic = true;
      this.bargeGate = createLiveBargeGate();
      this.hooks.state("thinking");
      this.speech.begin("remote", this.hooks.speakEnabled());
      return;
    }
    if (phase === "speaking") {
      this.hooks.state("speaking");
    }
  }

  private onAudio(pcm: ArrayBuffer): void {
    this.speech.pushAudio(pcm.slice(0), this.audioRate);
  }

  private onAudioDrained(): void {
    if (!this.live || !this.scope) {
      return;
    }
    this.send({ type: "playback_done", scope: this.scope, reason: "drained" });
  }
}
