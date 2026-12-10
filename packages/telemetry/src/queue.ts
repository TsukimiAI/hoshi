import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TelemetryDraft, TelemetrySink } from "./trace";

export interface TelemetrySendConfig {
  enabled: boolean;
  shareScenes: boolean;
  endpoint: string;
  token: string;
}

const QUEUE_LIMIT = 5000;
const FLUSH_MS = 60_000;

interface Envelope extends TelemetryDraft {
  id: string;
  at: string;
  deviceId: string;
  appVersion: string;
  os: string;
  arch: string;
  locale: string;
}

interface Identity {
  deviceId: string;
  launched: boolean;
}

export interface TelemetryClient {
  sink: TelemetrySink;
  start(): void;
  stop(): void;
  recordAppStart(flags: {
    voice: boolean;
    knowledge: boolean;
    screen: boolean;
    wechat: boolean;
    wake: boolean;
    pluginCount: number;
  }): void;
  recordExit(durationMs: number): void;
  recordCrash(input: { process: "main" | "renderer"; reason: string; stack: string }): void;
  persist(): void;
  flush(): Promise<void>;
}

export function createTelemetry(input: {
  dir: string;
  version: string;
  os: string;
  arch: string;
  locale: string;
  getSettings: () => TelemetrySendConfig;
  fetchImpl?: typeof fetch;
}): TelemetryClient {
  const identityPath = join(input.dir, "telemetry.json");
  const queuePath = join(input.dir, "telemetry-queue.json");
  const fetchImpl = input.fetchImpl ?? fetch;
  let identity = readIdentity(identityPath);
  let queue = readQueue(queuePath);
  let timer: ReturnType<typeof setInterval> | null = null;
  let flushing = false;

  const persist = (): void => {
    writeFileSync(identityPath, `${JSON.stringify(identity)}\n`);
    writeFileSync(queuePath, `${JSON.stringify(queue)}\n`);
  };

  const push = (draft: TelemetryDraft): void => {
    const settings = input.getSettings();
    if (!settings.enabled) {
      return;
    }
    queue.push({
      ...draft,
      id: randomUUID(),
      at: new Date().toISOString(),
      deviceId: identity.deviceId,
      appVersion: input.version,
      os: input.os,
      arch: input.arch,
      locale: input.locale
    });
    if (queue.length > QUEUE_LIMIT) {
      queue = queue.slice(queue.length - QUEUE_LIMIT);
    }
  };

  const flush = async (): Promise<void> => {
    const settings = input.getSettings();
    if (!settings.enabled || !settings.endpoint.trim() || queue.length === 0 || flushing) {
      return;
    }
    flushing = true;
    const batch = queue.slice();
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (settings.token) {
        headers["X-Hoshi-Telemetry-Token"] = settings.token;
      }
      const response = await fetchImpl(settings.endpoint.trim(), {
        method: "POST",
        headers,
        body: JSON.stringify({ events: batch })
      });
      if (!response.ok) {
        return;
      }
      const sent = new Set(batch.map((item) => item.id));
      queue = queue.filter((item) => !sent.has(item.id));
      persist();
    } catch {
      // 下次再发
    } finally {
      flushing = false;
    }
  };

  return {
    sink: {
      shareScenes: () => {
        const settings = input.getSettings();
        return settings.enabled && settings.shareScenes;
      },
      record: (draft: TelemetryDraft) => {
        push(draft);
      }
    },
    start() {
      if (timer) {
        return;
      }
      timer = setInterval(() => {
        void flush();
      }, FLUSH_MS);
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
    recordAppStart(flags) {
      const first = !identity.launched;
      identity = { ...identity, launched: true };
      push({
        name: "app_start",
        props: { ...flags, ...(first ? { first: true } : {}) }
      });
      persist();
    },
    recordExit(durationMs) {
      push({ name: "app_exit", props: { durationMs } });
      persist();
    },
    recordCrash(info) {
      push({
        name: "app_crash",
        props: {
          process: info.process,
          reason: info.reason,
          stack: info.stack
        }
      });
      persist();
    },
    persist,
    flush
  };
}

function readIdentity(path: string): Identity {
  try {
    if (!existsSync(path)) {
      return { deviceId: randomUUID(), launched: false };
    }
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<Identity>;
    const deviceId = typeof parsed.deviceId === "string" && parsed.deviceId ? parsed.deviceId : randomUUID();
    return { deviceId, launched: parsed.launched === true };
  } catch {
    return { deviceId: randomUUID(), launched: false };
  }
}

function readQueue(path: string): Envelope[] {
  try {
    if (!existsSync(path)) {
      return [];
    }
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as Envelope[]) : [];
  } catch {
    return [];
  }
}
