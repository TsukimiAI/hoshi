import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { WechatSettings } from "@hoshi/shared";

const STDIO_MAX = 400_000;
export const WECHAT_TIMEOUT_MS = 30_000;

export interface WechatConfig {
  enabled: boolean;
  cliPath: string;
  workdir: string;
}

export interface WechatRunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export function defaultWechatCli(): string {
  const win = join(homedir(), ".wechat-cli", "wxcli.cmd");
  if (existsSync(win)) {
    return win;
  }
  const nix = join(homedir(), ".wechat-cli", "wxcli");
  if (existsSync(nix)) {
    return nix;
  }
  return "wechat-cli";
}

export function resolveWechatConfig(settings: WechatSettings): WechatConfig {
  return {
    enabled: settings.enabled,
    cliPath: settings.cliPath.trim() || defaultWechatCli(),
    workdir: settings.workdir.trim() || join(homedir(), "hoshi-wechat-todo")
  };
}

const CACHE_TTL_MS = 20_000;
const CACHE_MAX = 32;
const CACHE_READONLY = new Set(["sessions", "history", "contacts"]);
const cache = new Map<string, { at: number; result: WechatRunResult }>();

function cacheKey(cliPath: string, args: string[]): string {
  return `${cliPath}\u0000${args.join("\u0000")}`;
}

/** 同一轮里重复取同一个会话时省一次进程启动；只缓存只读命令。 */
function cachedReadonly(cliPath: string, args: string[]): WechatRunResult | null {
  if (!CACHE_READONLY.has(args[0] ?? "")) {
    return null;
  }
  const hit = cache.get(cacheKey(cliPath, args));
  if (!hit) {
    return null;
  }
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(cacheKey(cliPath, args));
    return null;
  }
  return hit.result;
}

function rememberReadonly(cliPath: string, args: string[], result: WechatRunResult): WechatRunResult {
  if (!result.ok || !CACHE_READONLY.has(args[0] ?? "")) {
    return result;
  }
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest) {
      cache.delete(oldest);
    }
  }
  cache.set(cacheKey(cliPath, args), { at: Date.now(), result });
  return result;
}

export function clearWechatCliCache(): void {
  cache.clear();
}

function isCmdShim(cliPath: string): boolean {
  return process.platform === "win32" && /\.(cmd|bat)$/i.test(cliPath);
}

export function runWechatCli(
  cliPath: string,
  args: string[],
  timeoutMs = WECHAT_TIMEOUT_MS,
  pathEnv?: string
): Promise<WechatRunResult> {
  const cached = cachedReadonly(cliPath, args);
  if (cached) {
    return Promise.resolve(cached);
  }
  return runWechatCliUncached(cliPath, args, timeoutMs, pathEnv).then((result) =>
    rememberReadonly(cliPath, args, result)
  );
}

function runWechatCliUncached(
  cliPath: string,
  args: string[],
  timeoutMs: number,
  pathEnv?: string
): Promise<WechatRunResult> {
  return new Promise((resolve) => {
    const shim = isCmdShim(cliPath);
    const child = spawn(shim ? "cmd" : cliPath, shim ? ["/c", cliPath, ...args] : args, {
      windowsHide: true,
      env: {
        ...process.env,
        ...(pathEnv ? { PATH: pathEnv } : {}),
        PYTHONIOENCODING: "utf-8"
      }
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({ ok, stdout, stderr });
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      stderr = `${stderr}\n微信 CLI 超时（${timeoutMs}ms）`.trim();
      finish(false);
    }, timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < STDIO_MAX) {
        stdout += chunk.toString("utf8");
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < STDIO_MAX) {
        stderr += chunk.toString("utf8");
      }
    });
    child.on("error", (error) => {
      stderr = `${stderr}\n${error.message}`.trim();
      finish(false);
    });
    child.on("close", (code) => finish(code === 0));
  });
}
