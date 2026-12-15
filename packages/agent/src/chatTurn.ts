import { randomUUID } from "node:crypto";
import type {
  AgentEvent,
  CanvasItem,
  CanvasTurnActivityStep,
  ChatRequestBody,
  ChatSettings,
  Emotion,
  LlmUsage
} from "@hoshi/shared";
import { addUsage, imageOnlyUserText, renderUserTitle } from "@hoshi/shared";
import { canExtractMemory, extractLongTermOps } from "./memory/extract";
import { planMemoryWrites } from "./memory/apply";
import { selectAckedMemoryIds, type MemoryInjectLine } from "./memory/inject";
import { logMemoryTurn, summarizeWrites } from "./memory/log";
import type { OpenAiCompatClient } from "./llm/openai";
import { sanitizeChatImages } from "./llm/openai";
import type { EmotionStateSnapshot } from "./emotionState";
import type { AgentRuntime } from "./runtime";
import type { MemoryRepo } from "./storage/memoryRepo";
import type { SessionRepo } from "./storage/sessionRepo";
import type { ChatImagePayload } from "./chatImages";
import { screenForTurn, type PetTurnScreen } from "./petScreen/content";
import { captureTrace, enterTrace, recordFeature, recordReplay, recordScene, recordSpan, shareScenes } from "@hoshi/telemetry";

let extractQueue: Promise<void> = Promise.resolve();

export function whenMemoryExtractIdle(): Promise<void> {
  return extractQueue;
}

const SENTENCE_END_RE = /[。！？!?…～~]$/;

/** 句子事件之间可能没有句末标点（情绪标记在句尾时），落库前补一个，别让历史粘成一段。 */
function appendSpoken(acc: string, text: string): string {
  if (!acc || SENTENCE_END_RE.test(acc) || /^[，、。！？!?…～~]/.test(text)) {
    return acc + text;
  }
  return `${acc}。${text}`;
}

export async function* runSessionChat(input: {
  repo: SessionRepo;
  memoryRepo: MemoryRepo;
  runtime: AgentRuntime;
  llm: OpenAiCompatClient;
  chatSettings: ChatSettings;
  sessionId: string;
  traceSessionId?: string;
  message: string;
  history: ChatRequestBody["history"];
  compactUsage?: LlmUsage;
  signal?: AbortSignal;
  canvasPrompt?: string;
  images?: ChatRequestBody["images"];
  screen?: PetTurnScreen | null;
  intervalId?: string | null;
  lookback?: { historyIndex: number; images: ChatImagePayload[] };
  workspace?: ChatRequestBody["workspace"];
  emitEvent?: (event: import("@hoshi/shared").PluginEventName, payload: unknown) => void;
  /** 当前角色称呼与名字；只用于注入渲染，不改变落库文本。 */
  userTitle?: string;
  charName?: string;
  commitCanvas?: (input: {
    turnId: string;
    sessionId: string;
    userMessageId: string;
    steps: CanvasTurnActivityStep[];
  }) =>
    | { items: CanvasItem[]; validationError?: string }
    | Promise<{ items: CanvasItem[]; validationError?: string }>;
}): AsyncGenerator<AgentEvent> {
  const { repo, memoryRepo, runtime, llm, chatSettings, sessionId, history, compactUsage, signal } =
    input;
  const images = sanitizeChatImages(input.images);
  const message =
    (input.message ?? "").trim() || (images.length > 0 ? imageOnlyUserText(images.length) : "");
  const turnId = randomUUID();
  const chatStarted = Date.now();
  enterTrace(input.traceSessionId ?? sessionId);
  let turnOk = true;
  let firstSentenceAt: number | null = null;
  const runtimeBody: ChatRequestBody = {
    message,
    history,
    sessionId,
    images,
    workspace: input.workspace
  };
  const intervalId = input.intervalId?.trim() || null;
  const userMessageId = await repo.appendMessage({
    sessionId,
    role: "user",
    content: message,
    ...(intervalId ? { intervalId } : {})
  });
  if (userMessageId && images.length > 0) {
    try {
      await repo.saveMessageImages(sessionId, userMessageId, images);
    } catch {
      await repo.deleteMessage(userMessageId);
      yield { event: "error", data: { message: "图片没有保存下来" } };
      recordSpan({ name: "turn", startedAt: chatStarted, ok: false });
      return;
    }
  }
  await repo.titleFromFirstUserMessage(sessionId, message);
  if (userMessageId) {
    yield { event: "turn", data: { turnId, sessionId, userMessageId } };
    input.emitEvent?.("chat.user_message", {
      sessionId,
      kind: input.workspace === "desk" ? "desk" : "chat",
      text: message
    });
  }

  const activitySteps: CanvasTurnActivityStep[] = [];
  const screen = screenForTurn(message, input.screen, Boolean(intervalId)) ?? undefined;

  let assistantFull = "";
  let lastEmotion: Emotion | null = null;
  let chatUsage: LlmUsage | undefined;
  const extractPending = canExtractMemory(chatSettings.memoryAutoWrite, message);

  /** 中断或中途失败时，把已经推给用户的句子落库，别让下一轮上下文和所见不一致。 */
  const persistPartial = async (): Promise<void> => {
    if (input.workspace === "desk") {
      await repo.appendMessage({
        sessionId,
        role: "assistant",
        content: assistantFull.trim() ? assistantFull : "已停止",
        emotion: lastEmotion,
        ...(intervalId ? { intervalId } : {})
      });
    } else if (userMessageId && !assistantFull.trim()) {
      await repo.deleteMessage(userMessageId);
    } else if (assistantFull.trim()) {
      await repo.appendMessage({
        sessionId,
        role: "assistant",
        content: assistantFull,
        emotion: lastEmotion,
        ...(intervalId ? { intervalId } : {})
      });
    }
  };

  const finishIfAborted = async (): Promise<boolean> => {
    if (!signal?.aborted) {
      return false;
    }
    await persistPartial();
    return true;
  };

  if (await finishIfAborted()) {
    return;
  }

  if (extractPending) {
    const extractTrace = captureTrace();
    const runExtract = async (): Promise<void> => {
      const extractStarted = Date.now();
      try {
        const ops = await extractLongTermOps({
          userText: message,
          existing: (await memoryRepo.neighborsForExtract(message)).map((item) => ({
            id: item.id,
            text: item.text,
            kind: item.kind,
            topic: item.topic,
            scope: item.scope
          })),
          completeChat: async (messages) => {
            const result = await llm.completeChat(messages, [], {
              enableSearch: false,
              timeoutMs: 20000,
              purpose: "extract",
              sessionId,
              temperature: 0
            });
            return result.content;
          }
        });
        const latest = await memoryRepo.listActive();
        const similar = await memoryRepo.similarForTexts(ops.map((op) => op.text));
        const writes = planMemoryWrites(ops, latest, similar);
        for (const write of writes) {
          if (write.type === "insert") {
            await memoryRepo.insert(
              write.text,
              sessionId,
              write.kind,
              write.topic,
              null,
              undefined,
              write.scope
            );
          } else if (write.type === "update") {
            await memoryRepo.updateText(write.id, write.text, {
              topic: write.topic,
              acked: false
            });
          } else {
            await memoryRepo.supersede(write.id);
          }
        }
        const writtenItems = writes.flatMap((write) => {
          if (write.type === "supersede") return [];
          const kind =
            write.type === "insert"
              ? write.kind
              : latest.find((item) => item.id === write.id)?.kind ?? "fact";
          return [{ text: write.text, kind }];
        });
        if (writtenItems.length > 0) {
          input.emitEvent?.("memory.written", { sessionId, items: writtenItems });
        }
        logMemoryTurn({
          phase: "extract",
          sessionId,
          turnId,
          write: summarizeWrites(writes),
          n: writes.length,
          ms: Date.now() - extractStarted
        });
        recordSpan({
          name: "memory_extract",
          startedAt: extractStarted,
          ok: true,
          n: writes.length,
          bound: extractTrace
        });
      } catch {
        logMemoryTurn({
          phase: "extract",
          sessionId,
          turnId,
          write: "error",
          n: 0,
          ms: Date.now() - extractStarted
        });
        recordSpan({ name: "memory_extract", startedAt: extractStarted, ok: false, bound: extractTrace });
      }
    };
    const queued = extractQueue.then(runExtract);
    extractQueue = queued.then(
      () => undefined,
      () => undefined
    );
  }

  if (await finishIfAborted()) {
    recordSpan({ name: "turn", startedAt: chatStarted, ok: false });
    return;
  }

  const retrieveStarted = Date.now();
  const [unacked, injectItems, emotionState] = await Promise.all([
    memoryRepo.listUnacked(2),
    memoryRepo.retrieveForInject(message),
    Promise.resolve()
      .then(() => repo.getEmotionState(sessionId))
      .catch((): EmotionStateSnapshot | null => null)
  ]);
  recordSpan({ name: "memory_retrieve", startedAt: retrieveStarted, ok: true, n: injectItems.length });
  if (shareScenes() && injectItems.length > 0) {
    recordReplay({
      kind: "retrieval",
      source: "memory",
      text: injectItems.map((item) => item.text).join("\n")
    });
  }
  const injectTexts = injectItems.map((item) => item.text);
  const userTitle = input.userTitle?.trim() || "老师";
  const renderedMemories: MemoryInjectLine[] = injectItems.map((item) => ({
    text: item.meta?.source === "knowledge" ? item.text : renderUserTitle(item.text, userTitle),
    meta: item.meta
  }));
  try {
    for await (const event of runtime.chat(runtimeBody, {
      longTermMemories: intervalId ? [] : renderedMemories,
      memoryAckTexts: unacked.map((item) => item.text),
      emotionState,
      canvasPrompt: input.canvasPrompt,
      signal,
      sessionId,
      lookback: images.length > 0 ? undefined : input.lookback,
      screen,
      glanceInterval: Boolean(intervalId)
    })) {
      if (signal?.aborted) {
        break;
      }
      if (event.event === "sentence") {
        if (firstSentenceAt == null) {
          firstSentenceAt = Date.now();
          recordSpan({ name: "first_sentence", startedAt: chatStarted, ok: true });
        }
        assistantFull = appendSpoken(assistantFull, event.data.text);
        lastEmotion = event.data.emotion;
      }
      if (event.event === "progress") {
        const data = event.data;
        if (data.phase === "think") {
          activitySteps.push({ kind: "think" });
        } else if (data.phase === "think_done") {
          const thinking = [...activitySteps]
            .reverse()
            .find((step) => step.kind === "think" && step.elapsedMs == null);
          if (thinking) {
            thinking.elapsedMs = data.elapsedMs;
            if (data.detail) thinking.detail = data.detail;
          }
        } else if (data.phase === "tool_start" && data.name) {
          activitySteps.push({ kind: "tool", name: data.name, detail: data.detail });
        } else if (data.phase === "tool_done" && data.name) {
          const pending = [...activitySteps]
            .reverse()
            .find((step) => step.kind === "tool" && step.name === data.name && step.elapsedMs == null);
          if (pending) {
            pending.elapsedMs = data.elapsedMs;
            if (data.detail) pending.detail = data.detail;
            if (data.ok === false) pending.ok = false;
          }
        }
      }
      if (event.event === "done") {
        if (input.commitCanvas && userMessageId) {
          const canvasStarted = Date.now();
          const committed = await input.commitCanvas({
            turnId,
            sessionId,
            userMessageId,
            steps: activitySteps
          });
          recordSpan({ name: "canvas", startedAt: canvasStarted, ok: !committed.validationError });
          recordFeature("canvas_write", !committed.validationError);
          yield {
            event: "canvas",
            data: {
              turnId,
              sessionId,
              items: committed.items,
              validationError: committed.validationError
            }
          };
        }
        const usage = addUsage(compactUsage, event.data.usage);
        chatUsage = usage;
        if (event.data.emotionAssessment) {
          try {
            await repo.saveEmotionState(sessionId, event.data.emotionAssessment);
          } catch {
            // 情绪状态写失败不影响这一轮
          }
        }
        yield usage ? { event: "done", data: { ...event.data, usage } } : event;
        continue;
      }
      yield event;
    }
  } catch (error) {
    turnOk = false;
    if (!signal?.aborted) {
      await persistPartial();
      recordSpan({ name: "turn", startedAt: chatStarted, ok: false });
      throw error;
    }
  }
  if (await finishIfAborted()) {
    recordSpan({ name: "turn", startedAt: chatStarted, ok: false });
    return;
  }
  const ackedIds =
    assistantFull.trim() && unacked.length > 0 ? selectAckedMemoryIds(assistantFull, unacked) : [];
  if (ackedIds.length > 0) {
    await memoryRepo.markAcked(ackedIds);
  }
  logMemoryTurn({
    phase: "chat",
    sessionId,
    turnId,
    inject: injectTexts.length,
    ack: ackedIds.length,
    extract: extractPending ? "pending" : "skip",
    ms: Date.now() - chatStarted
  });
  recordSpan({ name: "turn", startedAt: chatStarted, ok: turnOk && !signal?.aborted });
  recordScene({
    user: message,
    reply: assistantFull,
    purpose: input.workspace === "desk" ? "desk" : "chat",
    ok: turnOk && Boolean(assistantFull.trim())
  });
  if (!assistantFull.trim()) {
    return;
  }
  await repo.appendMessage({
    sessionId,
    role: "assistant",
    content: assistantFull,
    emotion: lastEmotion,
    ...(intervalId ? { intervalId } : {})
  });
  input.emitEvent?.("chat.assistant_reply", {
    sessionId,
    kind: input.workspace === "desk" ? "desk" : "chat",
    text: assistantFull
  });
}
