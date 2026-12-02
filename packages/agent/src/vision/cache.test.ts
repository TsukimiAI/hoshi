import { afterEach, describe, expect, it, vi } from "vitest";
import { VisionCache, visionKey } from "./cache";

const IMAGE = { mime: "image/png", data: "AAAA" };

function key(input: { sessionId?: string; focus?: string; question?: string } = {}): string {
  return visionKey({
    mode: "image",
    model: "vl",
    sessionId: input.sessionId,
    question: input.question ?? "describe",
    focus: input.focus,
    images: [IMAGE]
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("visionKey", () => {
  it("换 sessionId 或问题都换 key", () => {
    expect(key({ sessionId: "a" })).not.toBe(key({ sessionId: "b" }));
    expect(key({ question: "这是什么" })).not.toBe(key({ question: "读一下文字" }));
  });
});

describe("VisionCache", () => {
  it("同 key 并发只跑一次", async () => {
    const cache = new VisionCache<string>();
    const job = vi.fn(async () => "ok");
    const [a, b] = await Promise.all([cache.run("k", job), cache.run("k", job)]);
    expect([a, b]).toEqual(["ok", "ok"]);
    expect(job).toHaveBeenCalledTimes(1);
  });

  it("超过 TTL 后重新执行", async () => {
    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(1_000_000);
    const cache = new VisionCache<string>(10 * 60 * 1000);
    cache.set("k", "old");
    expect(cache.get("k")).toBe("old");
    now.mockReturnValue(1_000_000 + 11 * 60 * 1000);
    expect(cache.get("k")).toBeNull();
  });

  it("超过容量时淘汰最旧的一条", () => {
    const cache = new VisionCache<number>(10 * 60 * 1000, 2);
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3);
    expect(cache.get("a")).toBeNull();
    expect(cache.get("c")).toBe(3);
  });
});
