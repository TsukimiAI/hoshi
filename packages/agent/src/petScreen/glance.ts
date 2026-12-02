import { randomUUID } from "node:crypto";
import { isEmotion, PET_SCREEN, type AgentEvent, type Emotion } from "@hoshi/shared";
import { parseSentenceEmotion } from "../emotion";
import type { LlmMessage } from "../llm/openai";
import type { VisionPort } from "../vision/types";
import { stripParenText } from "../voice/ttsText";
import type { PetScreenSlot } from "./slot";

export type PetGlanceDecision = {
  speak: boolean;
  text: string;
  emotion: Emotion;
};

const SILENCE: PetGlanceDecision = { speak: false, text: "", emotion: "normal" };

const GLANCE_NOTE =
  "这是空闲时的一眼。多数时候保持沉默，输出 {\"speak\":false}。只有画面明显变了，而且值得关心或真的想问一句时，才输出 {\"speak\":true,\"text\":\"一两句口语\",\"emotion\":\"normal\"}。不要报菜名式描述整个桌面。一两句里称呼最多出现一次，不要每句都用称呼开头。不要复述密码、验证码、密钥、证件号、银行卡和私聊原文。";

export function parsePetGlance(raw: string): PetGlanceDecision {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return SILENCE;
  }
  if (!parsed || typeof parsed !== "object") {
    return SILENCE;
  }
  const record = parsed as { speak?: unknown; text?: unknown; emotion?: unknown };
  if (record.speak !== true) {
    return SILENCE;
  }
  const text = typeof record.text === "string" ? record.text.trim() : "";
  if (!text) {
    return SILENCE;
  }
  const emotion =
    typeof record.emotion === "string" && isEmotion(record.emotion) ? record.emotion : "normal";
  return { speak: true, text, emotion };
}

export function splitGlanceSentences(text: string): string[] {
  const parts = text
    .split(/(?<=[。！？])/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.length > 0 ? parts : [text.trim()];
}

export async function runPetGlance(input: {
  sessionId: string;
  sessionKind: "chat" | "desk";
  enabled: boolean;
  stillEnabled: () => boolean;
  personaPrompt: string;
  userTitle?: string;
  charName?: string;
  now: number;
  /** 识图入口；主对话模型看不了图时用它看这一帧。 */
  vision?: VisionPort;
  /** 主对话模型能不能看图；纯文本模型只能靠识图结论。 */
  canSeeImages: boolean;
  /** 最近几次主动搭话的原文；用来避免同一画面反复说同一句。 */
  recentSpeeches?: readonly string[];
  signal?: AbortSignal;
  slot: PetScreenSlot;
  completeChat: (messages: LlmMessage[]) => Promise<{ content: string | null }>;
  appendMessage: (row: {
    sessionId: string;
    role: "assistant";
    content: string;
    emotion: Emotion;
    intervalId?: string;
  }) => Promise<unknown>;
}): Promise<AgentEvent[]> {
  const userTitle = input.userTitle?.trim() || "老师";
  const charName = input.charName?.trim() || "星奈";
  const termNote =
    userTitle === "老师" && charName === "星奈"
      ? ""
      : `\n\n术语：本提示词里的「老师」指当前用户（称呼「${userTitle}」），「星奈」指当前角色「${charName}」。`;
  const done: AgentEvent = { event: "done", data: { ok: true } };
  if (input.sessionKind !== "chat") {
    return [{ event: "error", data: { message: "只有桌宠会话可以看桌面" } }];
  }
  if (!input.enabled) {
    input.slot.clearPixels();
    return [{ event: "error", data: { message: "看着桌面没有打开" } }];
  }
  const frame = input.slot.read(input.sessionId, input.now);
  if (!frame) {
    return [{ event: "error", data: { message: "还没有画面" } }];
  }
  const commented = input.slot.commented();
  const neverSpoken = commented.at === 0 && commented.hash === "";
  if (
    !neverSpoken &&
    (commented.hash === frame.hash || input.now - commented.at < PET_SCREEN.cooldownMs)
  ) {
    return [done];
  }
  if (!input.slot.tryBegin()) {
    return [done];
  }
  try {
    let note = "";
    // 纯文本主模型发不了截图：先让识图模型看一眼；没有任何观察就跳过这一帧并退避，
    // 否则每个 tick 都会拿同一帧 400 重试。
    if (!input.canSeeImages) {
      if (!input.vision || !input.vision.available()) {
        input.slot.markSpoken(frame.hash, input.now);
        return [done];
      }
      const seen = await input.vision.describe({
        images: [frame],
        target: "screen",
        focus: `${charName}空闲时看了一眼${userTitle}的桌面。`,
        sessionId: input.sessionId,
        signal: input.signal
      });
      note = seen.note.trim();
      if (!note) {
        input.slot.markSpoken(frame.hash, input.now);
        return [done];
      }
    }
    const noteBlock = note ? `\n\n${note}` : "";
    const recent = (input.recentSpeeches ?? []).map((line) => line.trim()).filter(Boolean).slice(-3);
    const recentBlock =
      recent.length > 0
        ? `\n\n最近几次你已经说过：${recent.map((line) => `「${line}」`).join("；")}。别重复同一件事或同一句叮嘱；画面没新东西就 {\"speak\":false}。`
        : "";
    let result: { content: string | null };
    try {
      result = await input.completeChat([
        { role: "system", content: `${input.personaPrompt}${termNote}\n\n${GLANCE_NOTE}${noteBlock}${recentBlock}` },
        {
          role: "user",
          content: input.canSeeImages
            ? [
                { type: "text", text: `${charName}看了一眼${userTitle}的桌面。` },
                { type: "image_url", image_url: { url: `data:${frame.mime};base64,${frame.data}` } }
              ]
            : `${charName}看了一眼${userTitle}的桌面，只留下了上面那段观察。`
        }
      ]);
    } catch {
      // 失败也标记这一帧，等到画面变化或冷却结束再试。
      input.slot.markSpoken(frame.hash, input.now);
      return [done];
    }
    // 模型思考期间桌面多半会变（渲染层每隔一会儿就上报新画面），
    // 这里不能因为哈希变了就丢掉整轮，否则主动说话几乎总被吞掉。
    if (input.signal?.aborted || !input.stillEnabled()) {
      return [done];
    }
    const decision = parsePetGlance(result.content ?? "");
    if (!decision.speak) {
      return [done];
    }
    const spoken = stripParenText(
      parseSentenceEmotion(decision.text, decision.emotion).text,
      "auto"
    ).trim();
    if (!spoken) {
      return [done];
    }
    const sentences = splitGlanceSentences(spoken);
    const events: AgentEvent[] = [
      { event: "emotion", data: { emotion: decision.emotion } },
      ...sentences.map(
        (text, index): AgentEvent => ({
          event: "sentence",
          data: { text, emotion: decision.emotion, index }
        })
      ),
      done
    ];
    const intervalId = input.stillEnabled() ? randomUUID() : undefined;
    await input.appendMessage({
      sessionId: input.sessionId,
      role: "assistant",
      content: spoken,
      emotion: decision.emotion,
      ...(intervalId ? { intervalId } : {})
    });
    if (intervalId) {
      input.slot.markSpoken(frame.hash, input.now);
      input.slot.beginInterval(input.sessionId, intervalId, input.now);
    }
    return events;
  } finally {
    input.slot.end();
  }
}
