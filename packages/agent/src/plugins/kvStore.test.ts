import { mkdtempSync, openSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pluginKvGet, pluginKvSet } from "./kvStore";

describe("pluginKvSet", () => {
  it("两次写入都留下", () => {
    const dir = mkdtempSync(join(tmpdir(), "hoshi-kv-"));
    try {
      pluginKvSet(dir, "demo", "a", "1");
      pluginKvSet(dir, "demo", "b", "2");
      expect(pluginKvGet(dir, "demo", "a")).toBe("1");
      expect(pluginKvGet(dir, "demo", "b")).toBe("2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("锁被占住时失败，过期锁可以抢走", () => {
    const dir = mkdtempSync(join(tmpdir(), "hoshi-kv-"));
    const file = join(dir, "demo.json");
    const lock = `${file}.lock`;
    try {
      openSync(lock, "wx");
      expect(() => pluginKvSet(dir, "demo", "a", "1", 40)).toThrow("插件存储忙");
      const old = new Date(Date.now() - 20_000);
      utimesSync(lock, old, old);
      pluginKvSet(dir, "demo", "a", "1", 50);
      expect(pluginKvGet(dir, "demo", "a")).toBe("1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
