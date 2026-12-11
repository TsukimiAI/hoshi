import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTelemetry, type TelemetrySendConfig } from "./queue";

function settings(partial: Partial<TelemetrySendConfig> = {}): TelemetrySendConfig {
  return {
    enabled: true,
    shareScenes: false,
    endpoint: "",
    token: "",
    ...partial
  };
}

function fill(client: ReturnType<typeof createTelemetry>, count: number, start = 0): void {
  for (let i = 0; i < count; i += 1) {
    client.sink.record({ name: "feature", props: { feature: "wake", ok: true, n: start + i } });
  }
}

interface DropProps {
  n: number;
  from: string;
  to: string;
}

interface PostedEvent {
  id: string;
  name: string;
  props: DropProps & { n?: number };
}

function postedDrops(body: string): PostedEvent[] {
  const parsed = JSON.parse(body) as { events: PostedEvent[] };
  return parsed.events.filter((event) => event.name === "queue_drop");
}

function scriptedFetch() {
  const bodies: string[] = [];
  const waiters: Array<(status: number) => void> = [];
  let opened: (() => void) | null = null;
  const fetchImpl = (async (_input: unknown, init?: { body?: BodyInit | null }) => {
    bodies.push(String(init?.body ?? ""));
    const status = await new Promise<number>((resolve) => {
      waiters.push(resolve);
      opened?.();
      opened = null;
    });
    return new Response(null, { status });
  }) as typeof fetch;
  return {
    fetchImpl,
    bodies,
    hold() {
      return new Promise<void>((resolve) => {
        opened = resolve;
      });
    },
    finish(status: number) {
      const waiter = waiters.shift();
      if (!waiter) {
        throw new Error("no request");
      }
      waiter(status);
    }
  };
}

describe("createTelemetry", () => {
  it("地址为空时只落盘不发送", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hoshi-telemetry-"));
    let calls = 0;
    const client = createTelemetry({
      dir,
      version: "0.0.0",
      os: "darwin",
      arch: "arm64",
      locale: "zh-CN",
      getSettings: () => settings(),
      fetchImpl: (async () => {
        calls += 1;
        return new Response(null, { status: 204 });
      }) as typeof fetch
    });
    client.recordAppStart({
      voice: true,
      knowledge: true,
      screen: false,
      wechat: false,
      wake: false,
      pluginCount: 0
    });
    await client.flush();
    expect(calls).toBe(0);
    const queue = JSON.parse(readFileSync(join(dir, "telemetry-queue.json"), "utf8")) as Array<{ name: string; props: { first?: boolean } }>;
    expect(queue).toHaveLength(1);
    expect(queue[0]?.name).toBe("app_start");
    expect(queue[0]?.props.first).toBe(true);
  });

  it("关闭上报后不再写入，队列超过上限时丢掉旧事件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hoshi-telemetry-"));
    let current = settings();
    const client = createTelemetry({
      dir,
      version: "0.0.0",
      os: "darwin",
      arch: "arm64",
      locale: "zh-CN",
      getSettings: () => current,
      fetchImpl: (async () => new Response(null, { status: 204 })) as typeof fetch
    });
    fill(client, 5001);
    client.persist();
    const queued = JSON.parse(readFileSync(join(dir, "telemetry-queue.json"), "utf8")) as Array<{ props: { n: number } }>;
    expect(queued).toHaveLength(5000);
    expect(queued[0]?.props.n).toBe(1);
    const identity = JSON.parse(readFileSync(join(dir, "telemetry.json"), "utf8")) as { pending?: { n: number } };
    expect(identity.pending?.n).toBe(1);
    current = settings({ enabled: false });
    client.sink.record({ name: "feature", props: { feature: "wake", ok: true } });
    client.persist();
    const after = JSON.parse(readFileSync(join(dir, "telemetry-queue.json"), "utf8")) as unknown[];
    expect(after).toHaveLength(5000);
  });

  it("发送期间进来的新事件不把在途事件记成丢", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hoshi-telemetry-"));
    const net = scriptedFetch();
    const client = createTelemetry({
      dir,
      version: "0.0.0",
      os: "darwin",
      arch: "arm64",
      locale: "zh-CN",
      getSettings: () => settings({ endpoint: "http://127.0.0.1/telemetry" }),
      fetchImpl: net.fetchImpl
    });
    fill(client, 5000);
    const held = net.hold();
    const flushing = client.flush();
    await held;
    fill(client, 10, 5000);
    net.finish(500);
    await flushing;
    const queued = JSON.parse(readFileSync(join(dir, "telemetry-queue.json"), "utf8")) as Array<{ props: { n: number } }>;
    expect(queued).toHaveLength(5000);
    expect(queued[0]?.props.n).toBe(0);
    expect(queued[4999]?.props.n).toBe(4999);
    const identity = JSON.parse(readFileSync(join(dir, "telemetry.json"), "utf8")) as { pending?: { n: number } };
    expect(identity.pending?.n).toBe(10);
  });

  it("失败重试同一个 id，成功后下一笔只含在途期间新的丢弃", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hoshi-telemetry-"));
    const net = scriptedFetch();
    const client = createTelemetry({
      dir,
      version: "0.0.0",
      os: "darwin",
      arch: "arm64",
      locale: "zh-CN",
      getSettings: () => settings({ endpoint: "http://127.0.0.1/telemetry" }),
      fetchImpl: net.fetchImpl
    });
    fill(client, 5001);
    const firstHold = net.hold();
    const first = client.flush();
    await firstHold;
    net.finish(500);
    await first;
    const retryHold = net.hold();
    const retry = client.flush();
    await retryHold;
    fill(client, 5000, 5001);
    net.finish(204);
    await retry;
    const thirdHold = net.hold();
    const third = client.flush();
    await thirdHold;
    net.finish(204);
    await third;

    const firstDrop = postedDrops(net.bodies[0] ?? "");
    const retryDrop = postedDrops(net.bodies[1] ?? "");
    const thirdDrop = postedDrops(net.bodies[2] ?? "");
    expect(firstDrop).toHaveLength(1);
    expect(retryDrop).toHaveLength(1);
    expect(firstDrop[0]?.id).toBe(retryDrop[0]?.id);
    expect(firstDrop[0]?.props.n).toBe(1);
    expect(retryDrop[0]?.props.n).toBe(1);
    expect(JSON.parse(net.bodies[1] ?? "")).toMatchObject({ events: expect.any(Array) });
    expect((JSON.parse(net.bodies[1] ?? "") as { events: unknown[] }).events).toHaveLength(5000);
    expect(thirdDrop).toHaveLength(1);
    expect(thirdDrop[0]?.id).not.toBe(firstDrop[0]?.id);
    expect(thirdDrop[0]?.props.n).toBe(1);
  });

  it("队列空了仍发出未确认的丢弃", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hoshi-telemetry-"));
    writeFileSync(join(dir, "telemetry-queue.json"), "[]\n");
    writeFileSync(
      join(dir, "telemetry.json"),
      `${JSON.stringify({
        deviceId: "dev-1",
        launched: true,
        pending: { n: 2, from: "2020-01-01T00:00:00.000Z", to: "2020-01-02T00:00:00.000Z" }
      })}\n`
    );
    const bodies: string[] = [];
    const client = createTelemetry({
      dir,
      version: "0.0.0",
      os: "darwin",
      arch: "arm64",
      locale: "zh-CN",
      getSettings: () => settings({ endpoint: "http://127.0.0.1/telemetry", token: "secret" }),
      fetchImpl: (async (_input: unknown, init?: { body?: BodyInit | null; headers?: Record<string, string> }) => {
        bodies.push(String(init?.body ?? ""));
        expect(init?.headers?.["X-Hoshi-Telemetry-Token"]).toBe("secret");
        return new Response(null, { status: 204 });
      }) as typeof fetch
    });
    await client.flush();
    const drops = postedDrops(bodies[0] ?? "");
    expect(drops).toHaveLength(1);
    expect(drops[0]?.props).toEqual({
      n: 2,
      from: "2020-01-01T00:00:00.000Z",
      to: "2020-01-02T00:00:00.000Z"
    });
    const identity = JSON.parse(readFileSync(join(dir, "telemetry.json"), "utf8")) as { drop?: unknown; pending?: unknown };
    expect(identity.drop).toBeUndefined();
    expect(identity.pending).toBeUndefined();
    const queued = JSON.parse(readFileSync(join(dir, "telemetry-queue.json"), "utf8")) as unknown[];
    expect(queued).toHaveLength(0);
  });
});
