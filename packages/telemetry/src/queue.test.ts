import { mkdtempSync, readFileSync } from "node:fs";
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
    for (let i = 0; i < 5001; i += 1) {
      client.sink.record({ name: "feature", props: { feature: "wake", ok: true, n: i } });
    }
    client.persist();
    const queued = JSON.parse(readFileSync(join(dir, "telemetry-queue.json"), "utf8")) as unknown[];
    expect(queued).toHaveLength(5000);
    current = settings({ enabled: false });
    client.sink.record({ name: "feature", props: { feature: "wake", ok: true } });
    client.persist();
    const after = JSON.parse(readFileSync(join(dir, "telemetry-queue.json"), "utf8")) as unknown[];
    expect(after).toHaveLength(5000);
  });
});
