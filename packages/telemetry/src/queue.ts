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

interface WireEvent {
  id: string;
  at: string;
  deviceId: string;
  appVersion: string;
  os: string;
  arch: string;
  locale: string;
  name: string;
  traceId?: string;
  sessionId?: string;
  props: Record<string, string | number | boolean>;
}

interface OpenDrop {
  n: number;
  from: string;
  to: string;
}

interface SealedDrop extends OpenDrop {
  id: string;
  at: string;
}

interface Identity {
  deviceId: string;
  launched: boolean;
  drop: SealedDrop | null;
  pending: OpenDrop | null;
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
    const stored: {
      deviceId: string;
      launched: boolean;
      drop?: SealedDrop;
      pending?: OpenDrop;
    } = {
      deviceId: identity.deviceId,
      launched: identity.launched
    };
    if (identity.drop) {
      stored.drop = identity.drop;
    }
    if (identity.pending) {
      stored.pending = identity.pending;
    }
    writeFileSync(identityPath, `${JSON.stringify(stored)}\n`);
    writeFileSync(queuePath, `${JSON.stringify(queue)}\n`);
  };

  const remember = (dropped: WireEvent[]): void => {
    identity.pending = mergeDrop(identity.pending, dropped);
  };

  const trimIdle = (): void => {
    if (queue.length <= QUEUE_LIMIT) {
      return;
    }
    const dropped = queue.slice(0, queue.length - QUEUE_LIMIT);
    queue = queue.slice(queue.length - QUEUE_LIMIT);
    remember(dropped);
  };

  const trimProtecting = (protectedIds: Set<string>): void => {
    if (queue.length <= QUEUE_LIMIT) {
      return;
    }
    const kept: WireEvent[] = [];
    const rest: WireEvent[] = [];
    for (const event of queue) {
      if (protectedIds.has(event.id)) {
        kept.push(event);
      } else {
        rest.push(event);
      }
    }
    const room = Math.max(0, QUEUE_LIMIT - kept.length);
    if (rest.length <= room) {
      return;
    }
    remember(rest.slice(0, rest.length - room));
    queue = kept.concat(rest.slice(rest.length - room));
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
    if (!flushing) {
      trimIdle();
    }
  };

  const flush = async (): Promise<void> => {
    const settings = input.getSettings();
    if (!settings.enabled || !settings.endpoint.trim() || flushing) {
      return;
    }
    if (queue.length === 0 && !identity.drop && !identity.pending) {
      return;
    }
    flushing = true;
    let protectedIds = new Set<string>();
    try {
      if (!identity.drop && identity.pending) {
        identity.drop = {
          id: randomUUID(),
          at: new Date().toISOString(),
          n: identity.pending.n,
          from: identity.pending.from,
          to: identity.pending.to
        };
        identity.pending = null;
      }
      persist();
      const room = identity.drop ? QUEUE_LIMIT - 1 : QUEUE_LIMIT;
      const events = queue.slice(0, room);
      protectedIds = new Set(events.map((event) => event.id));
      const batch: WireEvent[] = identity.drop ? [dropEvent(identity.drop), ...events] : events;
      if (batch.length === 0) {
        return;
      }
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
        trimProtecting(protectedIds);
        persist();
        return;
      }
      queue = queue.filter((event) => !protectedIds.has(event.id));
      identity.drop = null;
      trimIdle();
      persist();
    } catch {
      // 正在发送的留下，只把之后多出来的记成下一笔丢弃
      trimProtecting(protectedIds);
      persist();
    } finally {
      flushing = false;
    }
  };

  const dropEvent = (drop: SealedDrop): WireEvent => ({
    id: drop.id,
    at: drop.at,
    deviceId: identity.deviceId,
    appVersion: input.version,
    os: input.os,
    arch: input.arch,
    locale: input.locale,
    name: "queue_drop",
    props: { n: drop.n, from: drop.from, to: drop.to }
  });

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

function mergeDrop(open: OpenDrop | null, dropped: WireEvent[]): OpenDrop | null {
  if (dropped.length === 0) {
    return open;
  }
  let from = dropped[0]?.at ?? "";
  let to = from;
  for (const event of dropped) {
    if (event.at < from) {
      from = event.at;
    }
    if (event.at > to) {
      to = event.at;
    }
  }
  if (!open) {
    return { n: dropped.length, from, to };
  }
  return {
    n: open.n + dropped.length,
    from: open.from < from ? open.from : from,
    to: open.to > to ? open.to : to
  };
}

function readIdentity(path: string): Identity {
  const empty = (): Identity => ({
    deviceId: randomUUID(),
    launched: false,
    drop: null,
    pending: null
  });
  try {
    if (!existsSync(path)) {
      return empty();
    }
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<Identity>;
    const deviceId = typeof parsed.deviceId === "string" && parsed.deviceId ? parsed.deviceId : randomUUID();
    return {
      deviceId,
      launched: parsed.launched === true,
      drop: readSealed(parsed.drop),
      pending: readOpen(parsed.pending)
    };
  } catch {
    return empty();
  }
}

function readOpen(value: unknown): OpenDrop | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as Partial<OpenDrop>;
  if (typeof record.n !== "number" || !Number.isFinite(record.n) || record.n <= 0) {
    return null;
  }
  if (typeof record.from !== "string" || typeof record.to !== "string") {
    return null;
  }
  return { n: record.n, from: record.from, to: record.to };
}

function readSealed(value: unknown): SealedDrop | null {
  const open = readOpen(value);
  if (!open || !value || typeof value !== "object") {
    return null;
  }
  const record = value as Partial<SealedDrop>;
  if (typeof record.id !== "string" || !record.id || typeof record.at !== "string" || !record.at) {
    return null;
  }
  return { ...open, id: record.id, at: record.at };
}

function readQueue(path: string): WireEvent[] {
  try {
    if (!existsSync(path)) {
      return [];
    }
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as WireEvent[]) : [];
  } catch {
    return [];
  }
}
