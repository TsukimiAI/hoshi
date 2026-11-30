import type { VoiceSettings } from "@hoshi/shared";
import type { OpenAiCompatClient } from "../llm/openai";
import { hasDashscopeVoiceKey, resolveDashscopeCreds } from "./dashscopeCreds";
import { transcribeWithWhisper } from "./whisper";

/** 一次性转写：百炼优先，没配语音 Key 时退回本机 Whisper。 */
export async function transcribeOnce(input: {
  llm: OpenAiCompatClient;
  voice: VoiceSettings;
  sessionId?: string;
  audioWavBase64: string;
}): Promise<string> {
  const raw = input.audioWavBase64.trim();
  if (hasDashscopeVoiceKey(input.voice)) {
    const ds = resolveDashscopeCreds(input.voice);
    return input.llm.transcribeWav(raw, {
      timeoutMs: 20000,
      apiKey: ds.apiKey,
      baseUrl: ds.baseUrl,
      sessionId: input.sessionId?.trim()
    });
  }
  const base64 = raw.replace(/^data:audio\/wav;base64,/i, "");
  return transcribeWithWhisper(input.voice, Buffer.from(base64, "base64"));
}
