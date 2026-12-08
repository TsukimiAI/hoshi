import { chownSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { WechatCheck, WechatCheckStatus, WechatDiagnostic } from "@hoshi/shared";
import { runWechatCli } from "./cli";
import { detectWechatDbDirs } from "./setup";

/** 上游 wechat-cli 明确支持的最高微信 Mac 版本，再新就扫不到密钥。 */
export const WECHAT_MAX_VERSION = "4.1.8.100";

const MAC_APP = "/Applications/WeChat.app";
const DB_MARKERS = ["message", "session", "contact", "Message", "Session", "Contact"];

export type { WechatCheck, WechatCheckStatus, WechatDiagnostic };


function compareVersion(a: string, b: string): number {
  const pa = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) {
      return diff > 0 ? 1 : -1;
    }
  }
  return 0;
}

function isWechatDbDir(dir: string): boolean {
  if (!dir) {
    return false;
  }
  try {
    if (!statSync(dir).isDirectory()) {
      return false;
    }
    const entries = readdirSync(dir);
    return entries.some((entry) => DB_MARKERS.includes(entry));
  } catch {
    return false;
  }
}

interface KeyFile {
  count: number;
  readable: boolean;
  rootOwned: boolean;
}

function readKeyFile(): KeyFile {
  const path = join(homedir(), ".wechat-cli", "all_keys.json");
  if (!existsSync(path)) {
    return { count: 0, readable: false, rootOwned: false };
  }
  let rootOwned = false;
  try {
    rootOwned = statSync(path).uid === 0 && process.getuid?.() !== 0;
  } catch {
    rootOwned = false;
  }
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    return { count: Object.keys(parsed).length, readable: true, rootOwned };
  } catch {
    return { count: 0, readable: false, rootOwned };
  }
}

function macWechatInstalled(): boolean {
  return process.platform === "darwin" && existsSync(MAC_APP);
}

export function wechatInitCommand(cliPath: string, dbDir: string): string {
  const dir = dbDir.trim();
  return `${cliPath} init${dir ? ` --db-dir "${dir}"` : ""} --force`;
}

export function wechatSignCommand(): string {
  return `sudo codesign --force --sign - --entitlements /tmp/hoshi-wechat-ent.plist ${MAC_APP}`;
}

async function wechatAppVersion(): Promise<string | null> {
  if (!macWechatInstalled()) {
    return null;
  }
  const result = await runWechatCli("defaults", ["read", `${MAC_APP}/Contents/Info.plist`, "CFBundleShortVersionString"], 8_000);
  if (!result.ok) {
    return null;
  }
  return result.stdout.trim() || null;
}

async function wechatRunning(): Promise<boolean> {
  const cmd = process.platform === "win32" ? "tasklist" : "pgrep";
  const args = process.platform === "win32" ? ["/FI", "IMAGENAME eq WeChat.exe"] : ["-x", "WeChat"];
  const result = await runWechatCli(cmd, args, 8_000);
  if (!result.ok) {
    return false;
  }
  return process.platform === "win32" ? /WeChat\.exe/i.test(result.stdout) : result.stdout.trim().length > 0;
}

async function hasDebugEntitlement(): Promise<boolean> {
  if (!macWechatInstalled()) {
    return true;
  }
  const result = await runWechatCli("codesign", ["-d", "--entitlements", ":-", MAC_APP], 8_000);
  return /get-task-allow/.test(`${result.stdout}${result.stderr}`);
}

/** 检查整条链路。deep=true 时额外跑一次 sessions 验证真的能读。 */
export async function diagnoseWechat(
  cliPath: string,
  dbDir: string,
  pathEnv: string | undefined,
  deep: boolean
): Promise<WechatDiagnostic> {
  const cli = cliPath.trim() || "wechat-cli";
  const detected = detectWechatDbDirs();
  const target = dbDir.trim() || detected[0] || "";
  const checks: WechatCheck[] = [];
  let terminalCommand: string | undefined;

  const versionResult = await runWechatCli(cli, ["--version"], 15_000, pathEnv);
  const missingFile = cli.includes("/") && !existsSync(cli);
  const cliOk = !missingFile && versionResult.ok && /version/i.test(`${versionResult.stdout}${versionResult.stderr}`);
  checks.push({
    id: "cli",
    label: "命令行工具",
    status: cliOk ? "ok" : "fail",
    detail: cliOk
      ? versionResult.stdout.trim().split("\n")[0] || cli
      : `找不到 ${cli}，需要先安装`,
    ...(cliOk ? {} : { action: "install" as const })
  });

  const dirOk = isWechatDbDir(target);
  checks.push({
    id: "dbdir",
    label: "微信数据目录",
    status: dirOk ? "ok" : "fail",
    detail: dirOk ? target : target ? `目录无效：${target}` : "还没选数据目录",
    ...(dirOk ? {} : { action: "detect" as const })
  });

  const running = await wechatRunning();
  checks.push({
    id: "running",
    label: "微信运行中",
    status: running ? "ok" : "fail",
    detail: running ? "已登录状态才能读到密钥" : "微信没运行，密钥不在内存里",
    ...(running ? {} : { action: "open" as const })
  });

  const keys = readKeyFile();
  if (process.platform === "darwin") {
    const version = await wechatAppVersion();
    if (!version) {
      checks.push({
        id: "version",
        label: "微信版本",
        status: "warn",
        detail: `读不到 ${MAC_APP} 的版本`
      });
    } else {
      const tooNew = compareVersion(version, WECHAT_MAX_VERSION) > 0;
      checks.push({
        id: "version",
        label: "微信版本",
        status: tooNew ? "warn" : "ok",
        detail: tooNew
          ? keys.count > 0
            ? `${version} 高于上游支持的 ${WECHAT_MAX_VERSION}；现有密钥还能读，但重新生成会失败`
            : `${version} 高于上游支持的 ${WECHAT_MAX_VERSION}，扫不到密钥；需要 ${WECHAT_MAX_VERSION} 及更早的版本`
          : version
      });
    }

    const signed = await hasDebugEntitlement();
    checks.push({
      id: "signature",
      label: "调试签名",
      status: signed ? "ok" : keys.count > 0 ? "warn" : "fail",
      detail: signed
        ? "已含 get-task-allow"
        : keys.count > 0
          ? "缺少 get-task-allow；已有密钥仍能读，只有重新生成密钥时才需要"
          : "缺少 get-task-allow，扫不了进程内存"
    });
    if (!signed) {
      terminalCommand = `codesign -d --entitlements :- ${MAC_APP} > /tmp/hoshi-wechat-ent.plist && /usr/libexec/PlistBuddy -c "Add :com.apple.security.get-task-allow bool true" /tmp/hoshi-wechat-ent.plist && ${wechatSignCommand()}`;
    }
  }

  if (keys.rootOwned) {
    checks.push({
      id: "keys",
      label: "数据库密钥",
      status: "warn",
      detail: `密钥文件属主是 root，Hoshi 读不了（${keys.count} 条）`,
      action: "chown"
    });
  } else if (keys.count === 0) {
    checks.push({
      id: "keys",
      label: "数据库密钥",
      status: "fail",
      detail: "还没生成密钥",
      action: "init"
    });
  } else {
    checks.push({
      id: "keys",
      label: "数据库密钥",
      status: "ok",
      detail: `已匹配 ${keys.count} 个数据库`
    });
  }

  let sessions: number | null = null;
  if (deep && cliOk) {
    const probe = await runWechatCli(cli, ["sessions", "--limit", "5"], 25_000, pathEnv);
    const text = `${probe.stdout}${probe.stderr}`;
    if (probe.ok) {
      try {
        const parsed = JSON.parse(probe.stdout) as unknown[];
        sessions = Array.isArray(parsed) ? parsed.length : 0;
      } catch {
        sessions = 0;
      }
    }
    const decrypted = probe.ok && sessions !== null && sessions > 0;
    checks.push({
      id: "query",
      label: "读取会话",
      status: decrypted ? "ok" : "fail",
      detail: decrypted
        ? `能读到会话（示例 ${sessions} 条）`
        : /无法解密|decrypt/i.test(text)
          ? "数据库解不开，密钥和当前数据目录对不上，需要重新初始化"
          : text.trim().slice(-300) || "读不到会话"
    });
    if (!decrypted && !terminalCommand) {
      terminalCommand = wechatInitCommand(cli, target);
    }
  }

  const ready = !checks.some((check) => check.status === "fail");
  return {
    ready,
    checks,
    cliPath: cli,
    dbDir: target,
    detectedDbDirs: detected,
    ...(terminalCommand ? { terminalCommand } : {}),
    platform: process.platform
  };
}

/** root 生成的密钥文件普通用户读不了，改回当前用户。 */
export function fixWechatKeyOwner(): { ok: boolean; log: string } {
  const dir = join(homedir(), ".wechat-cli");
  const file = join(dir, "all_keys.json");
  if (!existsSync(file)) {
    return { ok: false, log: "还没有密钥文件，先初始化" };
  }
  try {
    const uid = process.getuid?.();
    if (typeof uid !== "number") {
      return { ok: false, log: "当前平台不支持改属主" };
    }
    chownSync(file, uid, -1);
    chownSync(join(dir, "config.json"), uid, -1);
    return { ok: true, log: "已把密钥文件属主改回当前用户" };
  } catch (error) {
    const hint = `sudo chown ${process.env.USER ?? "$USER"} ~/.wechat-cli/all_keys.json ~/.wechat-cli/config.json`;
    return { ok: false, log: `${(error as Error).message}\n请在终端执行：\n${hint}` };
  }
}

export function wechatCliDir(cliPath: string): string {
  return dirname(cliPath);
}
