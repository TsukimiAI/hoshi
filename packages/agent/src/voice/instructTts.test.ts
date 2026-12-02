import { describe, expect, it } from "vitest";
import { encodePcm16MonoWav } from "../audio/wav";
import { InstructTtsEngine, instructTtsUrl, isInstructTtsModel } from "./instructTts";

function wavResponse(rate = 24000): Response {
  const wav = encodePcm16MonoWav(new Int16Array([1, -1, 2, -2]), rate);
  return new Response(Buffer.from(wav), { status: 200 });
}

function engine(fetchImpl: typeof fetch): {
  tts: InstructTtsEngine;
  pcm: Buffer[];
  rates: number[];
  done: () => number;
} {
  const pcm: Buffer[] = [];
  const rates: number[] = [];
  let finished = 0;
  const tts = new InstructTtsEngine({
    apiKey: "sk-test",
    httpBaseUrl: "",
    model: "qwen3-tts-instruct-flash",
    voice: "Cherry",
    onPcm: (chunk) => pcm.push(chunk),
    onDone: () => {
      finished += 1;
    },
    onRate: (rate) => rates.push(rate),
    fetchImpl
  });
  return { tts, pcm, rates, done: () => finished };
}

describe("instructTts", () => {
  it("识别 instruct 模型与站点", () => {
    expect(isInstructTtsModel("qwen3-tts-instruct-flash")).toBe(true);
    expect(isInstructTtsModel("cosyvoice-v2")).toBe(false);
    expect(instructTtsUrl("")).toContain("dashscope.aliyuncs.com");
    expect(instructTtsUrl("https://dashscope-intl.aliyuncs.com/compatible-mode/v1")).toContain(
      "dashscope-intl"
    );
  });

  it("按情绪带 instructions 并解出 PCM", async () => {
    const calls: Array<{ url: string; body?: string; auth?: string }> = [];
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        body: typeof init?.body === "string" ? init.body : undefined,
        auth: (init?.headers as Record<string, string> | undefined)?.Authorization
      });
      if (calls.length === 1) {
        return new Response(JSON.stringify({ output: { audio: { url: "https://oss.example/a.wav" } } }), {
          status: 200
        });
      }
      return wavResponse(24000);
    }) as typeof fetch;
    const { tts, pcm, rates } = engine(fake);
    await tts.speak("我今天好难过", { emotion: "sad" });
    const body = JSON.parse(calls[0]!.body ?? "{}") as {
      input: { instructions?: string; optimize_instructions?: boolean; text: string };
    };
    expect(calls[0]!.url).toContain("/api/v1/services/aigc/multimodal-generation/generation");
    expect(calls[0]!.auth).toBe("Bearer sk-test");
    expect(body.input.instructions).toBe("用难过的情绪自然表达。");
    expect(body.input.optimize_instructions).toBe(false);
    expect(calls[1]!.url).toBe("https://oss.example/a.wav");
    expect(calls[1]!.auth).toBeUndefined();
    expect(rates[0]).toBe(24000);
    expect(pcm[0]?.length).toBeGreaterThan(0);
  });

  it("无情绪时不传 instructions", async () => {
    const bodies: string[] = [];
    let calls = 0;
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      if (calls === 1) {
        if (typeof init?.body === "string") {
          bodies.push(init.body);
        }
        return new Response(JSON.stringify({ output: { audio: { url: "https://oss.example/a.wav" } } }));
      }
      return wavResponse();
    }) as typeof fetch;
    const { tts } = engine(fake);
    await tts.speak("你好", { emotion: "normal" });
    const body = JSON.parse(bodies[0] ?? "{}") as { input: Record<string, unknown> };
    expect(body.input.instructions).toBeUndefined();
    expect(body.input.optimize_instructions).toBeUndefined();
  });

  it("HTTP 非 2xx 抛错", async () => {
    const fake = (async () => new Response("nope", { status: 400 })) as typeof fetch;
    const { tts } = engine(fake);
    await expect(tts.speak("你好", { emotion: "happy" })).rejects.toThrow("instruct tts 400");
  });
});
