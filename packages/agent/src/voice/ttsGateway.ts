import type { Server as HttpServer } from "node:http";
import { isEmotion, type VoiceSettings } from "@hoshi/shared";
import { wsAuthorized } from "../agentAuth";
import { WebSocket, WebSocketServer } from "ws";
import type { OpenAiCompatClient } from "../llm/openai";
import { TtsSession, warmTts } from "./ttsSession";

export function attachTtsGateway(
  server: HttpServer,
  deps: {
    authToken: string;
    getLlm: () => OpenAiCompatClient;
    getVoiceSettings: () => VoiceSettings;
  }
): void {
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/v1/tts") {
      return;
    }
    if (!wsAuthorized(url, deps.authToken)) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      handleTts(ws, deps);
    });
  });
  // 装配完就把 GSV 的权重与参考音频缓存热起来，第一次说话不用等冷启动。
  setTimeout(() => {
    void warmTts(deps.getVoiceSettings());
  }, 1000).unref?.();
}

function handleTts(
  ws: WebSocket,
  deps: {
    getLlm: () => OpenAiCompatClient;
    getVoiceSettings: () => VoiceSettings;
  }
): void {
  let closed = false;
  let latestRun = 0;
  let current: { run: number; index: number } | null = null;
  let chain: Promise<void> = Promise.resolve();

  const sendJson = (data: object): void => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(data));
    }
  };

  const tts = new TtsSession(() => deps.getVoiceSettings(), {
    audioBegin: (index, sampleRate) => {
      const at = current;
      if (!at || at.index !== index) {
        return;
      }
      sendJson({ type: "pcm_begin", run: at.run, index, sampleRate });
    },
    pcm: (pcm) => {
      if (!closed && ws.readyState === WebSocket.OPEN) {
        ws.send(pcm, { binary: true, compress: false });
      }
    },
    audioEnd: () => undefined,
    audioSkip: (index) => {
      const at = current;
      if (!at || at.index !== index) {
        return;
      }
      sendJson({ type: "sentence_skip", run: at.run, index });
    },
    error: (message) => {
      sendJson({ type: "error", run: current?.run ?? 0, message });
    }
  });

  const enqueue = (fn: () => Promise<void>): void => {
    chain = chain.then(fn).catch((error: unknown) => {
      if (!closed) {
        sendJson({
          type: "error",
          run: current?.run ?? 0,
          message: error instanceof Error ? error.message : "tts failed"
        });
      }
    });
  };

  ws.on("message", (raw, isBinary) => {
    if (isBinary) {
      return;
    }
    let msg: { type?: string; text?: string; index?: number; run?: number; emotion?: unknown };
    try {
      msg = JSON.parse(raw.toString()) as { type?: string; text?: string };
    } catch {
      return;
    }
    if (msg.type === "stop") {
      closed = true;
      current = null;
      tts.close();
      ws.close();
      return;
    }
    if (msg.type === "interrupt") {
      current = null;
      tts.interrupt();
      return;
    }
    if (msg.type === "speak" && typeof msg.text === "string") {
      const index = typeof msg.index === "number" ? msg.index : 0;
      const run = typeof msg.run === "number" ? msg.run : 0;
      const text = msg.text;
      const emotion = typeof msg.emotion === "string" && isEmotion(msg.emotion) ? msg.emotion : null;
      latestRun = Math.max(latestRun, run);
      enqueue(async () => {
        // 上一轮的句子不能再占着引擎，否则新一轮只能排在它后面。
        if (closed || run < latestRun) {
          return;
        }
        current = { run, index };
        sendJson({ type: "speak_start", run, index });
        await tts.speak(index, text, emotion);
      });
      return;
    }
    if (msg.type === "finish") {
      const run = typeof msg.run === "number" ? msg.run : 0;
      enqueue(async () => {
        if (closed) {
          return;
        }
        // 旧一轮的 finish 绝不能去结束新一轮的合成任务。
        if (run < latestRun) {
          sendJson({ type: "tts_done", run });
          return;
        }
        await tts.finish();
        current = null;
        sendJson({ type: "tts_done", run });
      });
    }
  });

  ws.on("close", () => {
    closed = true;
    current = null;
    tts.close();
  });
}
