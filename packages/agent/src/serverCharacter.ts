import type { IncomingMessage, ServerResponse } from "node:http";
import type { AgentRouteCtx } from "./serverHttp";
import { readBody, writeJson } from "./serverHttp";
import { buildPersonaPolishMessages, cleanPersonaPolish, PERSONA_POLISH_MAX_CHARS } from "./personaPolish";

export async function handleCharacter(
  ctx: AgentRouteCtx,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  url: URL
): Promise<boolean> {
  if (method !== "POST" || url.pathname !== "/v1/character/persona-polish") {
    return false;
  }
  const body = await readBody<{ text?: unknown }>(req, res);
  if (!body) {
    return true;
  }
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) {
    writeJson(res, 400, { error: "persona_empty", message: "请先输入人设" });
    return true;
  }
  if (text.length > PERSONA_POLISH_MAX_CHARS) {
    writeJson(res, 400, { error: "persona_too_long", message: "人设太长了，先精简一些" });
    return true;
  }
  const result = await ctx.llm.completeChat(
    buildPersonaPolishMessages(text, ctx.getSettings().presentation.showParenText !== false),
    [],
    {
      timeoutMs: 60000,
      enableSearch: false,
      temperature: 0.6,
      purpose: "chat"
    }
  );
  const polished = cleanPersonaPolish(result.content ?? "");
  if (!polished) {
    writeJson(res, 502, { error: "persona_polish_failed", message: "润色没有返回内容" });
    return true;
  }
  writeJson(res, 200, { text: polished });
  return true;
}
