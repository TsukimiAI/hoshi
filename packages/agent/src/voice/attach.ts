import type { Server as HttpServer } from "node:http";
import {
  emotionFromEmotionLabel,
  applyWakeHint,
  WAKE_KEYWORD_PATTERN,
  type ActiveCharacterInfo,
  type ChatSettings,
  type HoshiSettings,
  type VoiceClientMessage,
  type VoiceScope,
  type VoiceServerMessage,
  type VoiceSettings
} from "@hoshi/shared";
import type { SessionContext } from "../sessionContext";
import { WebSocket, WebSocketServer } from "ws";
import { runSessionChat } from "../chatTurn";
import { enterTrace, recordFeature, recordSpan } from "@hoshi/telemetry";
import type { OpenAiCompatClient } from "../llm/openai";
import type { AgentRuntime } from "../runtime";
import type { MemoryRepo } from "../storage/memoryRepo";
import type { SessionRepo } from "../storage/sessionRepo";
import { hasDashscopeVoiceKey } from "./dashscopeCreds";
import { applyGsvWeights } from "./gptSovits";
import { openAsrSession, type AsrSession } from "./asrSession";
import { TtsSession } from "./ttsSession";
import { pickTtsEmotion } from "./ttsEmotion";
import { hasSpeechContent } from "../sentence";
import { wsAuthorized } from "../agentAuth";
import { decideAsrFinal, nextTurnFromFinally, playbackWatchdogMs, shouldAcceptPlaybackDone } from "./turn";

const IDLE_MS = 120_000;
const SCREEN_GRACE_MS = 400;
const SCREEN_GRACE_STEP_MS = 50;
/** 忙的时候听到的句子最多等这么久，太久就认为用户已经换话题。 */
const PENDING_FINAL_TTL_MS = 15_000;
const MAX_PENDING_FINALS = 3;

let voiceSessions = 0;

export function voiceSessionCount(): number {
  return voiceSessions;
}

export interface VoiceGatewayDeps {
  ready: Promise<void>;
  authToken: string;
  getLlm: () => OpenAiCompatClient;
  getRuntime: () => AgentRuntime;
  getChatSettings: () => ChatSettings;
  getVoiceSettings: () => VoiceSettings;
  getSettings: () => HoshiSettings;
  getActiveCharacter: () => ActiveCharacterInfo;
  repo: SessionRepo;
  memoryRepo: MemoryRepo;
  buildHistory: (sessionId: string) => Promise<SessionContext>;
  applyGlanceInterval?: (
    sessionId: string,
    message: string,
    kind: "chat" | "desk",
    ordinary: SessionContext
  ) => Promise<{ history: SessionContext["history"]; intervalId: string | null }>;
  takeScreen: (sessionId: string) => { mime: "image/jpeg"; data: string } | null;
  screenEnabled: () => boolean;
  acquireWeb: () => void;
  releaseWeb: () => void;
}

function logVoice(payload: Record<string, unknown>): void {
  console.error(JSON.stringify({ src: "hoshi.voice", ...payload }));
}

class VoiceSession {
  private sessionId = "";
  private sessionKind: "chat" | "desk" = "chat";
  private asr: AsrSession | null = null;
  private readonly tts: TtsSession;
  private live = false;
  private generation = 0;
  private scope: VoiceScope | null = null;
  private turnBusy = false;
  private ttsPlaying = false;
  private awaitingDrain = false;
  /** 忙的时候听到的整句；连说时按顺序留着，别只留最后一句。 */
  private pendingFinals: { text: string; at: number }[] = [];
  private pendingWakeKeyword = "";
  private wakeHintSeen = 0;
  /** 这一轮主动关掉了百炼识别，回到聆听时再开。Whisper 不关。 */
  private funAsrDown = false;
  private asrEpoch = 0;
  private asrOpening: Promise<void> | null = null;
  private asrOpeningSession: AsrSession | null = null;
  private asrGone: Promise<void> = Promise.resolve();
  private barged = false;
  private chatAbort: AbortController | null = null;
  private playbackTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private gsvWeightsReady = false;
  private asrFeed = true;
  private closed = false;
  private pcmBytes = 0;
  private lastRate = 22050;
  private helloDone: Promise<void> = Promise.resolve();
  private pcmQueue: Buffer[] = [];
  private asrListenAt: number | null = null;
  private ttsFirstAt: number | null = null;
  private readonly startedAt = Date.now();

  constructor(
    private readonly ws: WebSocket,
    private readonly deps: VoiceGatewayDeps
  ) {
    this.tts = new TtsSession(
      () => deps.getVoiceSettings(),
      {
        audioBegin: (index, sampleRate) => {
          this.lastRate = sampleRate;
          this.sendAudio("audio_begin", index, sampleRate);
        },
        pcm: (pcm) => {
          if (this.ttsFirstAt == null && this.turnBusy) {
            this.ttsFirstAt = Date.now();
          }
          this.pcmBytes += pcm.length;
          if (!this.closed && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(pcm, { binary: true, compress: false });
          }
        },
        audioEnd: (index) => this.sendAudio("audio_end", index),
        audioSkip: (index) => this.sendAudio("audio_skip", index),
        error: (message) => {
          this.send({ type: "error", message, scope: this.scope ?? undefined });
        }
      }
    );
  }

  start(): void {
    voiceSessions += 1;
    this.ws.on("message", (raw, isBinary) => {
      if (this.closed) {
        return;
      }
      if (isBinary) {
        if (!this.asrFeed) {
          return;
        }
        const pcm = Buffer.from(raw as Buffer);
        if (this.asrListenAt == null && !this.turnBusy) {
          this.asrListenAt = Date.now();
        }
        if (this.asr) {
          this.asr.sendPcm(pcm);
        } else if (this.live) {
          // ASR 还在建连时先屯着，别把开口第一秒直接丢掉。
          this.pcmQueue.push(pcm);
          if (this.pcmQueue.length > 100) {
            this.pcmQueue.shift();
          }
        }
        return;
      }
      let msg: VoiceClientMessage;
      try {
        msg = JSON.parse(raw.toString()) as VoiceClientMessage;
      } catch {
        return;
      }
      this.onMessage(msg);
    });
    this.ws.on("close", () => this.dispose());
    this.ws.on("error", () => this.dispose());
  }

  private send(message: VoiceServerMessage): void {
    if (!this.closed && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  private sendAudio(
    type: "audio_begin" | "audio_end" | "audio_skip",
    index: number,
    sampleRate?: number
  ): void {
    const scope = this.scope;
    if (!scope) {
      return;
    }
    if (type === "audio_begin") {
      this.send({ type, scope, index, sampleRate: sampleRate ?? this.lastRate });
      return;
    }
    this.send({ type, scope, index });
  }

  private current(scope: VoiceScope): boolean {
    return !this.closed && this.scope !== null && this.scope.generation === scope.generation;
  }

  private bumpIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }
    this.idleTimer = setTimeout(() => {
      this.send({ type: "status", phase: "idle", scope: null });
      this.ws.close();
    }, IDLE_MS);
  }

  private clearPlaybackWait(): void {
    if (this.playbackTimer) {
      clearTimeout(this.playbackTimer);
      this.playbackTimer = null;
    }
  }

  private enterListening(): void {
    this.clearPlaybackWait();
    this.awaitingDrain = false;
    this.ttsPlaying = false;
    this.turnBusy = false;
    this.barged = false;
    this.asrFeed = true;
    if (this.asr?.kind === "fun-asr") {
      this.asr.resetRetries();
    }
    if (this.live && this.funAsrDown && !this.asr) {
      void this.ensureAsr();
    }
    if (this.live) {
      this.send({ type: "status", phase: "listening", scope: null });
    }
  }

  private finishPlayback(scope: VoiceScope): void {
    if (!this.current(scope)) {
      return;
    }
    this.enterListening();
    this.drainPendingFinal();
  }

  private awaitPlayback(scope: VoiceScope): void {
    this.awaitingDrain = true;
    this.asrFeed = false;
    this.bumpIdle();
    this.clearPlaybackWait();
    this.playbackTimer = setTimeout(() => {
      this.finishPlayback(scope);
    }, playbackWatchdogMs(this.pcmBytes, this.lastRate));
  }

  private newScope(): VoiceScope {
    this.generation += 1;
    return {
      sessionId: this.sessionId,
      turnId: `${this.generation.toString(36)}-${Date.now().toString(36)}`,
      generation: this.generation
    };
  }

  private bargeIn(): void {
    const previous = this.scope;
    this.scope = null;
    this.generation += 1;
    this.barged = true;
    this.asrFeed = true;
    this.pendingFinals = [];
    this.pendingWakeKeyword = "";
    this.wakeHintSeen = 0;
    this.asrListenAt = null;
    this.clearPlaybackWait();
    this.ttsPlaying = false;
    this.awaitingDrain = false;
    this.chatAbort?.abort();
    this.chatAbort = null;
    this.tts.interrupt();
    this.bumpIdle();
    if (previous) {
      this.send({ type: "turn_done", scope: previous, reason: "barge" });
    }
    this.enterListening();
    logVoice({ phase: "barge", ms: Date.now() - this.startedAt });
  }

  private onFinal(finalText: string): void {
    if (this.closed) {
      return;
    }
    this.bumpIdle();
    const hinted = applyWakeHint(finalText, {
      keyword: this.pendingWakeKeyword,
      seen: this.wakeHintSeen
    });
    this.pendingWakeKeyword = hinted.keyword;
    this.wakeHintSeen = hinted.seen;
    if (hinted.drop || !hasSpeechContent(hinted.text)) {
      this.asrListenAt = null;
      return;
    }
    const text = hinted.text;
    const decision = decideAsrFinal({
      turnBusy: this.turnBusy,
      ttsPlaying: this.ttsPlaying,
      awaitingDrain: this.awaitingDrain,
      barged: this.barged
    });
    if (decision === "drop") {
      return;
    }
    if (decision === "queue") {
      this.queueFinal(text);
      this.drainPendingFinal();
      return;
    }
    this.startTurn(text);
  }

  /** 忙时听到的整句排队：同一句重复上报只留一条，最多留三条。 */
  private queueFinal(text: string): void {
    const last = this.pendingFinals[this.pendingFinals.length - 1];
    if (last?.text === text) {
      return;
    }
    this.pendingFinals.push({ text, at: Date.now() });
    while (this.pendingFinals.length > MAX_PENDING_FINALS) {
      this.pendingFinals.shift();
    }
  }

  private takePendingFinal(): string | null {
    while (this.pendingFinals.length > 0) {
      const head = this.pendingFinals.shift();
      if (head && Date.now() - head.at <= PENDING_FINAL_TTL_MS) {
        return head.text;
      }
    }
    return null;
  }

  /** 不忙了就把排队的句子接着说完。 */
  private drainPendingFinal(): void {
    if (this.closed || this.turnBusy || this.ttsPlaying || this.awaitingDrain) {
      return;
    }
    const text = this.takePendingFinal();
    if (text) {
      this.startTurn(text);
    }
  }

  private startTurn(text: string): void {
    const scope = this.newScope();
    this.scope = scope;
    this.turnBusy = true;
    this.barged = false;
    this.asrFeed = false;
    this.holdFunAsr();
    this.bumpIdle();
    void this.runTurn(text, scope)
      .catch((error: unknown) => {
        if (!this.closed && this.current(scope)) {
          this.send({
            type: "error",
            message: error instanceof Error ? error.message : "voice chat failed",
            scope
          });
        }
      })
      .finally(() => this.afterTurn(scope));
  }

  private async runTurn(text: string, scope: VoiceScope): Promise<void> {
    if (!hasSpeechContent(text)) {
      return;
    }
    this.chatAbort?.abort();
    this.chatAbort = new AbortController();
    const signal = this.chatAbort.signal;
    enterTrace(this.sessionId);
    if (this.asrListenAt != null) {
      recordSpan({ name: "asr", startedAt: this.asrListenAt, ok: true });
      this.asrListenAt = null;
    }
    const voiceStarted = Date.now();
    this.ttsFirstAt = null;
    this.pcmBytes = 0;
    this.awaitingDrain = false;
    this.send({ type: "final", text, scope });
    this.send({ type: "status", phase: "thinking", scope });
    const llm = this.deps.getLlm();
    const character = this.deps.getActiveCharacter();
    const owner = await this.deps.repo.getSession(this.sessionId);
    if (!owner || owner.characterId !== character.id) {
      this.send({ type: "error", message: "当前角色已切换，语音会话结束", scope });
      this.ws.close();
      return;
    }
    const ordinary = await this.deps.buildHistory(this.sessionId);
    const turned = this.deps.applyGlanceInterval
      ? await this.deps.applyGlanceInterval(this.sessionId, text, this.sessionKind, ordinary)
      : { history: ordinary.history, intervalId: null as string | null };
    const { history, intervalId } = turned;
    if (signal.aborted || !this.current(scope)) {
      return;
    }
    const voice = this.deps.getVoiceSettings();
    const speakOn = voice.ttsEnabled !== false;
    this.ttsPlaying = speakOn;
    // 同伴情绪以落库的上一轮判断为准；读失败不影响播报。
    const emotionState = await this.deps.repo.getEmotionState(this.sessionId).catch(() => null);
    const companionEmotion = emotionFromEmotionLabel(emotionState?.companion?.label);
    let spoken = false;
    const screen = this.sessionKind === "chat" ? await this.takeScreenWithGrace(scope) : null;
    if (signal.aborted || !this.current(scope)) {
      return;
    }
    this.deps.acquireWeb();
    try {
      for await (const event of runSessionChat({
        repo: this.deps.repo,
        memoryRepo: this.deps.memoryRepo,
        runtime: this.deps.getRuntime(),
        llm,
        chatSettings: this.deps.getChatSettings(),
        sessionId: this.sessionId,
        message: text,
        history,
        compactUsage: ordinary.compactUsage,
        signal,
        userTitle: character.userTitle,
        charName: character.name,
        screen: this.sessionKind === "chat" ? screen : null,
        intervalId
      })) {
        if (signal.aborted || !this.current(scope)) {
          break;
        }
        this.bumpIdle();
        if (event.event === "sentence") {
          this.send({
            type: "sentence",
            text: event.data.text,
            emotion: event.data.emotion,
            index: event.data.index,
            ...(event.data.gesture ? { gesture: event.data.gesture } : {}),
            scope
          });
          if (speakOn) {
            if (!spoken) {
              spoken = true;
              this.send({ type: "status", phase: "speaking", scope });
            }
            await this.tts.speak(
              event.data.index,
              event.data.text,
              pickTtsEmotion(companionEmotion, event.data.emotion ?? null)
            );
          }
          continue;
        }
        if (event.event === "emotion") {
          this.send({ type: "emotion", emotion: event.data.emotion, scope });
          continue;
        }
        if (event.event === "error") {
          this.send({ type: "error", message: event.data.message, scope });
        }
      }
      if (signal.aborted || !this.current(scope)) {
        return;
      }
      if (speakOn) {
        await this.tts.finish();
      }
    } catch (error) {
      if (!signal.aborted && this.current(scope)) {
        const message = error instanceof Error ? error.message : "voice chat failed";
        this.send({ type: "error", message, scope });
        logVoice({ phase: "chat", ok: false, ms: Date.now() - this.startedAt });
      }
      recordFeature("voice_session", false);
      this.send({ type: "turn_done", scope, reason: "error" });
      if (this.current(scope)) {
        this.ttsPlaying = false;
        this.enterListening();
      }
      return;
    } finally {
      this.deps.releaseWeb();
    }
    if (signal.aborted || !this.current(scope)) {
      return;
    }
    logVoice({ phase: "turn", ok: true, ms: Date.now() - this.startedAt, generation: scope.generation });
    recordFeature("voice_session", true);
    if (speakOn) {
      recordSpan({
        name: "tts",
        startedAt: voiceStarted,
        ok: true,
        ttsFirstMs: this.ttsFirstAt == null ? Date.now() - voiceStarted : this.ttsFirstAt - voiceStarted,
        ttsTotalMs: Date.now() - voiceStarted
      });
    }
    this.send({ type: "turn_done", scope, reason: "done" });
    this.ttsPlaying = false;
    if (speakOn && this.pcmBytes > 0) {
      this.awaitPlayback(scope);
      return;
    }
    this.enterListening();
  }

  /**
   * 实时轮的截图由客户端收到 final 后补拍上传，和这一轮取图是并发的。
   * 槽里没有可用帧时短暂等一下，别把刚拍好的画面浪费成「这一轮看不到屏幕」。
   */
  private async takeScreenWithGrace(scope: VoiceScope): Promise<{ mime: "image/jpeg"; data: string } | null> {
    const first = this.deps.takeScreen(this.sessionId);
    if (first || !this.deps.screenEnabled()) {
      return first;
    }
    for (let waited = 0; waited < SCREEN_GRACE_MS; waited += SCREEN_GRACE_STEP_MS) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, SCREEN_GRACE_STEP_MS);
      });
      if (!this.current(scope)) {
        return null;
      }
      const retry = this.deps.takeScreen(this.sessionId);
      if (retry) {
        return retry;
      }
    }
    return null;
  }

  private afterTurn(scope: VoiceScope): void {
    if (this.closed || !this.current(scope)) {
      return;
    }
    const next = nextTurnFromFinally({
      myEpoch: scope.generation,
      currentEpoch: this.scope?.generation ?? this.generation,
      pendingFinal: null,
      ttsPlaying: this.ttsPlaying,
      awaitingDrain: this.awaitingDrain
    });
    if (next.clearBusy) {
      this.turnBusy = false;
    }
    if (next.enterListening) {
      this.enterListening();
    }
    this.drainPendingFinal();
  }

  private onMessage(msg: VoiceClientMessage): void {
    if (msg.type === "stop") {
      this.dispose();
      this.ws.close();
      return;
    }
    if (msg.type === "barge") {
      this.bargeIn();
      return;
    }
    if (msg.type === "wake_hint") {
      const keyword = msg.keyword.trim();
      this.pendingWakeKeyword = WAKE_KEYWORD_PATTERN.test(keyword) ? keyword : "";
      this.wakeHintSeen = 0;
      return;
    }
    if (msg.type === "playback_done") {
      const scope = this.scope;
      if (
        scope &&
        shouldAcceptPlaybackDone({
          awaitingDrain: this.awaitingDrain,
          scopeGeneration: scope.generation,
          msgGeneration: msg.scope.generation
        })
      ) {
        this.finishPlayback(scope);
      }
      return;
    }
    if (msg.type === "hello") {
      this.helloDone = this.onHello(msg.sessionId);
      return;
    }
    if (msg.type === "live_start") {
      void this.onLiveStart();
      return;
    }
    if (msg.type === "live_stop") {
      this.live = false;
      this.funAsrDown = false;
      this.asrEpoch += 1;
      this.dropAsr();
      this.pcmQueue = [];
      this.asrFeed = false;
    }
  }

  private async onHello(sessionId: string): Promise<void> {
    const id = sessionId.trim();
    if (!id || this.sessionId) {
      return;
    }
    try {
      await this.deps.ready;
      const session = await this.deps.repo.getSession(id);
      if (!session) {
        this.send({ type: "error", message: "session not found" });
        this.ws.close();
        return;
      }
      if (session.characterId !== this.deps.getActiveCharacter().id) {
        this.send({ type: "error", message: "这个会话属于其它角色，只读" });
        this.ws.close();
        return;
      }
      this.sessionId = id;
      this.sessionKind = session.kind;
      this.bumpIdle();
      logVoice({ phase: "hello", ms: Date.now() - this.startedAt });
    } catch (error) {
      this.send({
        type: "error",
        message: error instanceof Error ? error.message : "voice hello failed"
      });
      this.ws.close();
    }
  }

  private async onLiveStart(): Promise<void> {
    await this.helloDone;
    if (this.closed || this.live) {
      return;
    }
    if (!this.sessionId) {
      this.send({ type: "error", message: "请先绑定会话" });
      return;
    }
    const voice = this.deps.getVoiceSettings();
    if (voice.asrBackend !== "whisper" && !hasDashscopeVoiceKey(voice)) {
      this.send({
        type: "error",
        message: "请填写百炼语音 Key，或在设置中改用本机 Whisper",
        fatal: "live"
      });
      return;
    }
    this.live = true;
    try {
      if (voice.ttsBackend === "gpt-sovits" && !this.gsvWeightsReady) {
        this.gsvWeightsReady = true;
        try {
          await applyGsvWeights(voice);
        } catch (error) {
          const message = error instanceof Error ? error.message : "gsv weights failed";
          this.send({ type: "error", message });
          logVoice({ phase: "gsv_weights", ok: false, message });
        }
      }
      await this.connectAsr();
      const asr = this.asr;
      if (!asr) {
        return;
      }
      this.send({ type: "ready", asr: asr.kind });
      this.enterListening();
      this.bumpIdle();
      logVoice({ phase: "live_start", asr: asr.kind, ms: Date.now() - this.startedAt });
    } catch (error) {
      this.live = false;
      this.send({
        type: "error",
        message: error instanceof Error ? error.message : "voice start failed",
        fatal: "live"
      });
    }
  }

  private dispose(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    voiceSessions = Math.max(0, voiceSessions - 1);
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.clearPlaybackWait();
    this.chatAbort?.abort();
    this.asr?.close();
    this.asr = null;
    this.tts.close();
    this.scope = null;
    this.pendingWakeKeyword = "";
    this.wakeHintSeen = 0;
    logVoice({ phase: "close", ms: Date.now() - this.startedAt });
  }

  /** 不喂音频时关掉百炼，避免空连接被判失败。自己关掉的 task-failed 由会话的 closed 丢掉。 */
  private holdFunAsr(): void {
    if (this.asr?.kind === "whisper" || this.asrOpeningSession?.kind === "whisper") {
      return;
    }
    if (!this.asr && !this.asrOpening && !this.funAsrDown && !this.asrOpeningSession) {
      return;
    }
    this.asrEpoch += 1;
    this.funAsrDown = true;
    this.dropAsr();
  }

  private dropAsr(): void {
    const closing: AsrSession[] = [];
    if (this.asr) {
      closing.push(this.asr);
      this.asr = null;
    }
    if (this.asrOpeningSession && !closing.includes(this.asrOpeningSession)) {
      closing.push(this.asrOpeningSession);
      this.asrOpeningSession = null;
    }
    if (closing.length === 0) {
      return;
    }
    this.asrGone = Promise.all(closing.map((session) => session.close())).then(() => undefined);
  }

  private waitAsrSlot(): Promise<void> {
    return Promise.race([
      this.asrGone,
      new Promise<void>((resolve) => {
        setTimeout(resolve, 400);
      })
    ]);
  }

  private ensureAsr(): Promise<void> {
    if (this.asr || !this.live || this.closed) {
      return Promise.resolve();
    }
    if (this.asrOpening) {
      return this.asrOpening;
    }
    this.asrOpening = this.connectAsr()
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "fun-asr restart failed";
        logVoice({ phase: "asr_failed", message });
        this.funAsrDown = true;
        this.send({ type: "error", message, source: "asr" });
      })
      .finally(() => {
        this.asrOpening = null;
      });
    return this.asrOpening;
  }

  private async connectAsr(): Promise<void> {
    const epoch = this.asrEpoch;
    await this.waitAsrSlot();
    if (this.closed || !this.live || epoch !== this.asrEpoch) {
      return;
    }
    const opened: { session: AsrSession | null } = { session: null };
    try {
      const asr = await openAsrSession(
        () => this.deps.getVoiceSettings(),
        {
          partial: (text) => {
            const scope = this.scope;
            if (this.closed || !text) {
              return;
            }
            this.send({
              type: "partial",
              text,
              scope: scope ?? {
                sessionId: this.sessionId,
                turnId: "",
                generation: this.generation
              }
            });
          },
          final: (text) => this.onFinal(text),
          error: (message) => {
            logVoice({ phase: "asr_failed", message });
            if (this.asr) {
              this.dropAsr();
            }
            this.funAsrDown = true;
            this.send({ type: "error", message, source: "asr" });
          },
          usage: (usage) => {
            this.deps.getLlm().noteUsage("asr", usage, this.sessionId, "fun-asr-realtime");
          }
        },
        (session) => {
          opened.session = session;
          this.asrOpeningSession = session;
        }
      );
      if (this.asrOpeningSession === asr) {
        this.asrOpeningSession = null;
      }
      if (this.closed || !this.live || epoch !== this.asrEpoch) {
        this.asrGone = asr.close();
        if (!this.closed && this.live) {
          this.funAsrDown = true;
        }
        return;
      }
      this.asr = asr;
      this.funAsrDown = false;
      const queued = this.pcmQueue;
      this.pcmQueue = [];
      for (const pcm of queued) {
        asr.sendPcm(pcm);
      }
    } catch (error) {
      const created = opened.session;
      if (created && this.asrOpeningSession === created) {
        this.asrOpeningSession = null;
      }
      if (created) {
        this.asrGone = created.close();
      }
      if (this.closed || !this.live || epoch !== this.asrEpoch) {
        return;
      }
      throw error;
    }
  }
}

export function attachVoiceGateway(server: HttpServer, deps: VoiceGatewayDeps): void {
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/v1/voice") {
      return;
    }
    if (!wsAuthorized(url, deps.authToken)) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const session = new VoiceSession(ws, deps);
      session.start();
    });
  });
}
