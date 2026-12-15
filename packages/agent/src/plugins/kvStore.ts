import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PLUGIN_ID = /^[A-Za-z0-9_-]+$/;
const KEY = /^[A-Za-z0-9._/-]{1,128}$/;
const VALUE_MAX = 1_000_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function kvPath(storageDir: string, pluginId: string): string {
  if (!PLUGIN_ID.test(pluginId)) {
    throw new Error("插件 id 无效");
  }
  return join(storageDir, `${pluginId}.json`);
}

function readPluginKvUnlocked(storageDir: string, pluginId: string): Record<string, string> {
  const file = kvPath(storageDir, pluginId);
  if (!existsSync(file)) {
    return {};
  }
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!isRecord(raw)) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === "string") {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

const STALE_LOCK_MS = 10_000;

function withPluginFileLock<T>(file: string, fn: () => T, waitMs: number): T {
  const lockPath = `${file}.lock`;
  const started = Date.now();
  let fd: number | null = null;
  for (;;) {
    try {
      fd = openSync(lockPath, "wx");
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        throw error;
      }
      let stale = false;
      try {
        stale = Date.now() - statSync(lockPath).mtimeMs > STALE_LOCK_MS;
      } catch {
        stale = false;
      }
      if (stale) {
        try {
          unlinkSync(lockPath);
        } catch {
          /* 另一边刚放开 */
        }
        continue;
      }
      if (Date.now() - started > waitMs) {
        throw new Error("插件存储忙");
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  try {
    return fn();
  } finally {
    if (fd != null) {
      closeSync(fd);
    }
    try {
      unlinkSync(lockPath);
    } catch {
      /* 锁已经没了 */
    }
  }
}

export function readPluginKv(storageDir: string, pluginId: string): Record<string, string> {
  const file = kvPath(storageDir, pluginId);
  return withPluginFileLock(file, () => readPluginKvUnlocked(storageDir, pluginId), 10_000);
}

export function pluginKvGet(storageDir: string, pluginId: string, key: string): string | null {
  if (!KEY.test(key)) {
    return null;
  }
  return readPluginKv(storageDir, pluginId)[key] ?? null;
}

export function kvEncode(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value == null) {
    return "";
  }
  return JSON.stringify(value);
}

export function pluginKvSet(
  storageDir: string,
  pluginId: string,
  key: string,
  value: unknown,
  waitMs = 10_000
): void {
  if (!KEY.test(key)) {
    throw new Error("key 无效");
  }
  const text = kvEncode(value);
  if (text.length > VALUE_MAX) {
    throw new Error("value 无效");
  }
  mkdirSync(storageDir, { recursive: true });
  const file = kvPath(storageDir, pluginId);
  withPluginFileLock(file, () => {
    const data = readPluginKvUnlocked(storageDir, pluginId);
    data[key] = text;
    writeFileSync(file, `${JSON.stringify(data)}\n`);
  }, waitMs);
}
