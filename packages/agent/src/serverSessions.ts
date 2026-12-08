import type { IncomingMessage, ServerResponse } from "node:http";
import type { SessionKind, SessionListResponse, SessionMessagesResponse, UsageSummaryResponse } from "@hoshi/shared";
import type { AgentRouteCtx } from "./serverHttp";
import { readBody, writeJson } from "./serverHttp";
import { stripParenText } from "./voice/ttsText";

export async function handleSessions(
  ctx: AgentRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  url: URL
): Promise<boolean> {
  if (method === "GET" && url.pathname === "/v1/sessions") {
    const kind: SessionKind = url.searchParams.get("kind") === "desk" ? "desk" : "chat";
    const scope = url.searchParams.get("scope") === "all" ? "all" : "character";
    const limit = Number.parseInt(url.searchParams.get("limit") ?? "", 10) || 30;
    const offset = Math.max(0, Number.parseInt(url.searchParams.get("offset") ?? "", 10) || 0);
    const sessions = await ctx.repo.listSessions(limit, kind, {
      characterId: scope === "all" ? null : ctx.getActiveCharacter().id,
      offset
    });
    const data: SessionListResponse = { sessions };
    writeJson(res, 200, data);
    return true;
  }

  if (method === "GET" && url.pathname === "/v1/usage") {
    const data: UsageSummaryResponse = await ctx.repo.getUsageSummary();
    writeJson(res, 200, data);
    return true;
  }

  if (method === "POST" && url.pathname === "/v1/sessions") {
    const body = await readBody<{ title?: string; kind?: SessionKind }>(req, res);
    if (!body) {
      return true;
    }
    const session = await ctx.repo.createSession(
      body.title,
      body.kind === "desk" ? "desk" : "chat",
      ctx.getActiveCharacter().id
    );
    writeJson(res, 200, session);
    return true;
  }

  const deleteMatch = url.pathname.match(/^\/v1\/sessions\/([0-9a-fA-F-]+)$/);
  if (method === "DELETE" && deleteMatch) {
    const sessionId = deleteMatch[1];
    const session = await ctx.repo.getSession(sessionId);
    if (!session) {
      writeJson(res, 404, { error: "session_not_found" });
      return true;
    }
    if (session.characterId !== ctx.getActiveCharacter().id) {
      writeJson(res, 403, { error: "session_readonly" });
      return true;
    }
    const deleted = await ctx.repo.deleteSession(sessionId);
    if (!deleted) {
      writeJson(res, 404, { error: "session_not_found" });
      return true;
    }
    ctx.canvasRepo.deleteBySession(sessionId);
    ctx.petSlot.clearIfSession(sessionId);
    writeJson(res, 200, { ok: true });
    return true;
  }

  const imageMatch = url.pathname.match(
    /^\/v1\/sessions\/([0-9a-fA-F-]+)\/messages\/([0-9a-fA-F-]+)\/images$/
  );
  if (method === "GET" && imageMatch) {
    const sessionId = imageMatch[1];
    const messageId = imageMatch[2];
    const session = await ctx.repo.getSession(sessionId);
    if (!session) {
      writeJson(res, 404, { error: "session_not_found" });
      return true;
    }
    const owned = await ctx.repo.messageInSession(sessionId, messageId);
    if (!owned) {
      writeJson(res, 404, { error: "message_not_found" });
      return true;
    }
    writeJson(res, 200, { images: await ctx.repo.readMessageImages(messageId) });
    return true;
  }

  const sessionMatch = url.pathname.match(/^\/v1\/sessions\/([0-9a-fA-F-]+)\/messages$/);
  if (method === "GET" && sessionMatch) {
    const sessionId = sessionMatch[1];
    const session = await ctx.repo.getSession(sessionId);
    if (!session) {
      writeJson(res, 404, { error: "session_not_found" });
      return true;
    }
    const messages = await ctx.repo.listAllMessages(sessionId);
    // 历史回放要和实时气泡一致：关掉「显示括号描写」时，桌宠会话的旧消息也按同一规则去掉括号内容。
    const showParenText = ctx.getSettings().presentation.showParenText !== false;
    const visibleMessages =
      !showParenText && session.kind === "chat"
        ? messages.map((message) =>
            message.role === "assistant"
              ? { ...message, content: stripParenText(message.content, "auto", false) }
              : message
          )
        : messages;
    const data: SessionMessagesResponse = {
      session,
      messages: visibleMessages,
      readonly: session.characterId !== ctx.getActiveCharacter().id
    };
    writeJson(res, 200, data);
    return true;
  }

  return false;
}
