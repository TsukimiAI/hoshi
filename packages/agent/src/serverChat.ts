import type { IncomingMessage, ServerResponse } from "node:http";
import type { ChatRequestBody } from "@hoshi/shared";
import { isAbortTimeout, sanitizeChatImages } from "./llm/openai";
import { transcribeOnce } from "./voice/transcribe";
import { runSessionChat } from "./chatTurn";
import { freshPetScreen } from "./petScreen/slot";
import { buildSessionContext } from "./sessionContext";
import { CANVAS_USAGE_PROMPT, runWithCanvasTurn, updateCanvasTurn } from "./canvas/tool";
import { composeTurnHint } from "./retrieval/plan";
import { SessionRepo } from "./storage/sessionRepo";
import type { AgentRouteCtx } from "./serverHttp";
import { readBody, resolveChatDeskMode, writeJson, writeSse } from "./serverHttp";
import { enterTrace, recordSpan } from "@hoshi/telemetry";

const TRANSCRIBE_BODY_LIMIT = Math.floor(2.5 * 1024 * 1024);

export async function handleChat(
  ctx: AgentRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  url: URL
): Promise<void> {
  if (method === "POST" && url.pathname === "/v1/transcribe") {
    const body = await readBody<{ audioWavBase64?: string; sessionId?: string }>(req, res, TRANSCRIBE_BODY_LIMIT);
    if (!body) {
      return;
    }
    const audioWavBase64 = body.audioWavBase64?.trim() ?? "";
    if (!audioWavBase64) {
      writeJson(res, 400, { error: "audio_required" });
      return;
    }
    const started = Date.now();
    const sessionId = body.sessionId?.trim() || "transcribe";
    enterTrace(sessionId);
    try {
      const voice = ctx.getVoiceSettings();
      const text = await transcribeOnce({
        llm: ctx.llm,
        voice,
        sessionId: body.sessionId,
        audioWavBase64
      });
      console.error(
        JSON.stringify({
          src: "hoshi.asr",
          ok: true,
          empty: !text,
          ms: Date.now() - started
        })
      );
      recordSpan({ name: "asr", startedAt: started, ok: true });
      if (!res.headersSent) {
        writeJson(res, 200, { text });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "transcribe failed";
      const statusMatch = message.match(/ASR request failed: (\d+)/);
      console.error(
        JSON.stringify({
          src: "hoshi.asr",
          ok: false,
          empty: false,
          ms: Date.now() - started,
          ...(statusMatch ? { status: Number(statusMatch[1]) } : {})
        })
      );
      recordSpan({ name: "asr", startedAt: started, ok: false });
      if (!res.headersSent) {
        writeJson(res, 502, { error: "transcribe_failed", message });
      }
    }
    return;
  }

  if (method !== "POST" || url.pathname !== "/v1/chat") {
    writeJson(res, 404, { error: "not_found" });
    return;
  }

  const body = await readBody<ChatRequestBody>(req, res, 8 * 1024 * 1024);
  if (!body) {
    return;
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive"
  });
  const turnAbort = new AbortController();
  const abortTurn = (): void => {
    if (!turnAbort.signal.aborted) {
      turnAbort.abort();
    }
  };
  req.once("aborted", abortTurn);
  req.once("close", () => {
    if (!res.writableEnded) {
      abortTurn();
    }
  });
  let webAcquired = false;
  try {
    const sessionId = body.sessionId?.trim();
    if (!sessionId) {
      writeSse(res, { event: "error", data: { message: "sessionId is required" } });
      return;
    }
    const session = await ctx.repo.getSession(sessionId);
    if (!session) {
      writeSse(res, { event: "error", data: { message: "session not found" } });
      return;
    }
    const character = ctx.getActiveCharacter();
    if (session.characterId !== character.id) {
      writeSse(res, { event: "error", data: { message: "这个会话属于其它角色，只读" } });
      return;
    }

    ctx.knowledgeHost.takeCitations();
    const mode = resolveChatDeskMode({ sessionKind: session.kind, workspace: body.workspace });
    if (!mode.ok) {
      writeSse(res, { event: "error", data: { message: mode.message } });
      return;
    }
    const desk = mode.desk;
    const requestedImages = Array.isArray(body.images) ? body.images.length : 0;
    const images = sanitizeChatImages(body.images);
    if (requestedImages > 0 && images.length === 0) {
      writeSse(res, { event: "error", data: { message: "图片无法识别，请换 png、jpeg、webp 或 gif，且单张不要过大" } });
      return;
    }
    const hint = desk ? String(body.message ?? "") : "";
    ctx.canvasHost.setEnabled(desk, sessionId);
    // 引用计数：并发的另一个回合结束时不能把搜索一起关掉。
    ctx.webHost.acquire();
    webAcquired = true;
    ctx.canvasHost.setTurnHint(hint);
    const runTurn = async (): Promise<void> => {
      enterTrace(sessionId);
      const images = sanitizeChatImages(body.images);
      const chatSettings = ctx.getChatSettings();
      const { history, compactUsage, lookback, messageIds } = await buildSessionContext(
        ctx.repo,
        sessionId,
        chatSettings,
        ctx.llm
      );
      const turned = await ctx.turnWithInterval(sessionId, body.message ?? "", session.kind, {
        history,
        lookback,
        messageIds
      });
      let lookbackImages: Awaited<ReturnType<SessionRepo["readMessageImages"]>> = [];
      if (images.length === 0 && lookback) {
        lookbackImages = await ctx.repo.readMessageImages(lookback.messageId);
      }
      if (desk) {
        const prior = history
          .filter((item) => item.role === "user")
          .slice(-4)
          .map((item) => item.content)
          .join("\n");
        const composed = composeTurnHint(hint, prior);
        ctx.canvasHost.setTurnHint(composed);
        updateCanvasTurn({ hint: composed });
      }
      const settings = ctx.getSettings();
      const screenNow = Date.now();
      const turnScreen = desk
        ? null
        : freshPetScreen({
            enabled: settings.screen.enabled,
            kind: session.kind,
            sessionId,
            now: screenNow,
            slot: ctx.petSlot,
            ignoreTtl: Boolean(turned.intervalId)
          });
      for await (const event of runSessionChat({
        repo: ctx.repo,
        memoryRepo: ctx.memoryRepo,
        runtime: ctx.runtime,
        llm: ctx.llm,
        chatSettings,
        sessionId,
        message: body.message,
        history: turned.history,
        compactUsage,
        signal: turnAbort.signal,
        userTitle: character.userTitle,
        charName: character.name,
        canvasPrompt: desk ? `${CANVAS_USAGE_PROMPT}\n${ctx.canvasHost.inventoryPrompt() ?? ""}` : undefined,
        images,
        screen: turnScreen,
        intervalId: turned.intervalId,
        lookback:
          images.length === 0 && !turned.intervalId && lookback && lookbackImages.length > 0
            ? { historyIndex: lookback.historyIndex, images: lookbackImages }
            : undefined,
        workspace: desk ? "desk" : undefined,
        emitEvent: (event, payload) => ctx.plugins.emit(event, payload),
        commitCanvas: desk
          ? async ({ turnId, sessionId: sid, userMessageId, steps }) => {
              await ctx.canvasHost.flushPortraits(sid);
              ctx.canvasRepo.saveActivity({
                turnId,
                sessionId: sid,
                userMessageId,
                steps: steps ?? []
              });
              const published = ctx.canvasHost.publish();
              const document = {
                version: 1 as const,
                turnId,
                sessionId: sid,
                items: published.items,
                ...(published.validationError ? { validationError: published.validationError } : {})
              };
              ctx.canvasRepo.saveSnapshot({
                turnId,
                sessionId: sid,
                userMessageId,
                document
              });
              ctx.canvasHost.takeChanges();
              return published.validationError
                ? { items: published.items, validationError: published.validationError }
                : { items: published.items };
            }
          : undefined
      })) {
        if (turnAbort.signal.aborted) {
          break;
        }
        writeSse(res, event);
      }
      const citations = ctx.knowledgeHost.takeCitations();
      if (citations.length > 0) {
        writeSse(res, { event: "citation", data: { callId: "", citations } });
      }
    };
    if (desk) {
      await runWithCanvasTurn({ sessionId, hint }, runTurn);
    } else {
      await runTurn();
    }
  } catch (error) {
    const raw = error instanceof Error ? error.message : "Unknown error";
    const message = isAbortTimeout(error) || /模型请求超时|超时/.test(raw) ? "回答超时，请再试一次" : raw;
    writeSse(res, { event: "error", data: { message } });
  } finally {
    ctx.canvasHost.setEnabled(false);
    if (webAcquired) {
      ctx.webHost.release();
    }
    res.end();
  }
}
