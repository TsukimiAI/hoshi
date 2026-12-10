import type { IncomingMessage, ServerResponse } from "node:http";
import type { PetGlanceRequest, PetScreenPutRequest } from "@hoshi/shared";
import { isScreenTurn, matchGlanceInterval } from "./petScreen/content";
import { runPetGlance } from "./petScreen/glance";
import { mainModelSeesImages } from "./runtime";
import type { AgentRouteCtx } from "./serverHttp";
import { readBody, writeJson, writeSse } from "./serverHttp";
import { enterTrace, recordFeature, recordSpan } from "@hoshi/telemetry";

export async function handlePet(
  ctx: AgentRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  url: URL
): Promise<boolean> {
  if (method === "POST" && url.pathname === "/v1/pet/glance-join") {
    const body = await readBody<{ sessionId?: string; message?: string }>(req, res, 64 * 1024);
    if (!body) {
      return true;
    }
    const sessionId = body.sessionId?.trim() ?? "";
    const session = sessionId ? await ctx.repo.getSession(sessionId) : null;
    if (session && session.characterId !== ctx.getActiveCharacter().id) {
      writeJson(res, 403, { message: "这个会话属于其它角色，只读" });
      return true;
    }
    const settings = ctx.getSettings();
    const message = body.message ?? "";
    const intervalId =
      session &&
      matchGlanceInterval({
        enabled: settings.screen.enabled,
        kind: session.kind,
        sessionId,
        message,
        now: Date.now(),
        open: ctx.petSlot.openInterval()
      });
    // 问的是屏幕上的东西也要现抓一帧：屏幕上还没主动搭过话时，旧帧可能早就过期了。
    writeJson(res, 200, { join: Boolean(intervalId) || isScreenTurn(message) });
    return true;
  }

  if (method === "POST" && url.pathname === "/v1/pet/screen") {
    const body = await readBody<PetScreenPutRequest>(req, res, 8 * 1024 * 1024);
    if (!body) {
      return true;
    }
    const sessionId = body.sessionId?.trim() ?? "";
    const session = sessionId ? await ctx.repo.getSession(sessionId) : null;
    if (!session) {
      writeJson(res, 404, { message: "会话不存在" });
      return true;
    }
    if (session.kind !== "chat") {
      writeJson(res, 400, { message: "只有桌宠会话可以看桌面" });
      return true;
    }
    if (session.characterId !== ctx.getActiveCharacter().id) {
      writeJson(res, 403, { message: "这个会话属于其它角色，只读" });
      return true;
    }
    const settings = ctx.getSettings();
    if (!settings.screen.enabled) {
      ctx.petSlot.clearPixels();
      ctx.petSlot.clearInterval();
      writeJson(res, 400, { message: "看着桌面没有打开" });
      return true;
    }
    const stored = ctx.petSlot.put({
      sessionId,
      mime: body.mime ?? "",
      data: body.data ?? "",
      hash: body.hash ?? "",
      now: Date.now()
    });
    if (!stored.ok) {
      writeJson(res, 400, { message: stored.reason === "too-large" ? "图片太大" : "图片无法识别" });
      return true;
    }
    // 只存帧：识图在真正需要看的时候由 VisionService 现场做，不再每帧后台跑一次。
    // 同帧重传只续期，不刷日志：静态桌面下每次 tick 都会走到这里。
    if (stored.stored) {
      console.info(
        JSON.stringify({
          src: "hoshi.screen",
          sessionId,
          hash: (body.hash ?? "").trim().toLowerCase(),
          bytes: (body.data ?? "").replace(/\s+/g, "").length,
          stored: true
        })
      );
    }
    writeJson(res, 200, { ok: true, stored: stored.stored });
    return true;
  }

  if (method === "POST" && url.pathname === "/v1/pet/glance") {
    const body = await readBody<PetGlanceRequest>(req, res);
    if (!body) {
      return true;
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive"
    });
    const glanceAbort = new AbortController();
    const abortGlance = (): void => {
      if (!glanceAbort.signal.aborted) {
        glanceAbort.abort();
      }
    };
    req.once("aborted", abortGlance);
    req.once("close", () => {
      if (!res.writableEnded) {
        abortGlance();
      }
    });
    try {
      const sessionId = body.sessionId?.trim() ?? "";
      const session = sessionId ? await ctx.repo.getSession(sessionId) : null;
      if (!session) {
        writeSse(res, { event: "error", data: { message: "会话不存在" } });
      } else {
        const settings = ctx.getSettings();
        const persona = ctx.getPersona();
        const character = ctx.getActiveCharacter();
        if (session.characterId !== character.id) {
          writeSse(res, { event: "error", data: { message: "这个会话属于其它角色，只读" } });
        } else {
          const glanceNow = Date.now();
          const recentSpeeches = (await ctx.repo.listMessages(sessionId, 40))
            .filter((item) => item.role === "assistant" && item.intervalId)
            .map((item) => item.content);
          enterTrace(sessionId);
          const glanceStarted = Date.now();
          let glanceOk = true;
          const events = await runPetGlance({
            sessionId,
            sessionKind: session.kind,
            enabled: settings.screen.enabled,
            stillEnabled: () => ctx.getSettings().screen.enabled,
            canSeeImages: mainModelSeesImages(ctx.llm.snapshot().model),
            recentSpeeches,
            personaPrompt: persona.systemPrompt,
            userTitle: character.userTitle,
            charName: character.name,
            now: glanceNow,
            vision: ctx.vision,
            signal: glanceAbort.signal,
            slot: ctx.petSlot,
            completeChat: (messages) =>
              ctx.llm.completeChat(messages, [], {
                timeoutMs: 60_000,
                temperature: settings.model.temperature ?? undefined,
                purpose: "vision",
                sessionId,
                enableSearch: false
              }),
            appendMessage: (row) => ctx.repo.appendMessage(row)
          });
          for (const event of events) {
            if (event.event === "error") {
              glanceOk = false;
            }
            writeSse(res, event);
          }
          recordFeature("screen_glance", glanceOk);
          recordSpan({ name: "vision", startedAt: glanceStarted, ok: glanceOk });
        }
      }
    } catch (error) {
      recordFeature("screen_glance", false);
      const message = error instanceof Error ? error.message : "看桌面失败";
      writeSse(res, { event: "error", data: { message } });
    }
    res.end();
    return true;
  }

  return false;
}
