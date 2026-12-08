import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { defaultWechatCli, runWechatCli } from "./cli";

const SETUP_TIMEOUT_MS = 240_000;

export interface WechatSetupResult {
  ok: boolean;
  log: string;
}

function runCommand(
  command: string,
  args: string[],
  pathEnv?: string,
  cwd?: string
): Promise<{ ok: boolean; log: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      windowsHide: true,
      shell: process.platform === "win32",
      ...(cwd ? { cwd } : {}),
      env: { ...process.env, ...(pathEnv ? { PATH: pathEnv } : {}) }
    });
    let log = "";
    let settled = false;
    const append = (chunk: Buffer): void => {
      if (log.length < 20_000) {
        log += chunk.toString("utf8");
      }
    };
    const finish = (ok: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({ ok, log: log.trim() });
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      log = `${log}\n超时（${SETUP_TIMEOUT_MS}ms）`;
      finish(false);
    }, SETUP_TIMEOUT_MS);
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    child.on("error", (error) => {
      log = `${log}\n${error.message}`;
      finish(false);
    });
    child.on("close", (code) => finish(code === 0));
  });
}

function resolveCli(cliPath: string): string {
  return cliPath.trim() || defaultWechatCli();
}

export async function probeWechatCli(cliPath: string, pathEnv?: string): Promise<WechatSetupResult> {
  const cli = resolveCli(cliPath);
  const result = await runWechatCli(cli, ["sessions", "--limit", "1"], 25_000, pathEnv);
  const detail = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join("\n").slice(-2000);
  if (result.ok) {
    return { ok: true, log: `可用：${cli}` };
  }
  const missing = /ENOENT|not found|不是内部或外部命令|No such file/i.test(detail);
  if (missing) {
    return { ok: false, log: `找不到可执行文件：${cli}` };
  }
  if (/数据目录|init/i.test(detail)) {
    const suggestion = detectWechatDbDirs()[0];
    return {
      ok: false,
      log: suggestion
        ? `CLI 可用，但还没初始化。检测到可能的数据目录：\n${suggestion}\n填到上面的「数据目录」再点「重建密钥」`
        : `CLI 可用，但还没初始化。请在「数据目录」里选择微信的 db_storage / 账号目录，再点「重建密钥」\n${detail}`
    };
  }
  return { ok: false, log: detail || "无法执行 wechat-cli" };
}

export async function installWechatCli(pathEnv?: string): Promise<WechatSetupResult> {
  const npm = await runCommand("npm", ["install", "-g", "@canghe_ai/wechat-cli"], pathEnv);
  if (npm.ok) {
    return { ok: true, log: `已用 npm 安装\n${npm.log.slice(-2000)}` };
  }
  const pip = process.platform === "win32" ? "pip" : "pip3";
  const fallback = await runCommand(pip, ["install", "--user", "wechat-cli"], pathEnv);
  if (fallback.ok) {
    return { ok: true, log: `npm 失败，已用 ${pip} 安装\n${fallback.log.slice(-2000)}` };
  }
  return {
    ok: false,
    log: `npm：${npm.log.slice(-800) || "失败"}\n${pip}：${fallback.log.slice(-800) || "失败"}`
  };
}

function initArgs(dbDir: string): string[] {
  const dir = dbDir.trim();
  return ["init", ...(dir ? ["--db-dir", dir, "--force"] : [])];
}

function initFailure(detail: string, cli: string, dir: string): WechatSetupResult {
  const sign = /task_for_pid|codesign|get-task-allow|ad-hoc/i.test(detail);
  if (sign) {
    return {
      ok: false,
      log:
        `读取微信进程内存需要 root 权限，当前账号不够。\n` +
        `点「以管理员初始化」再试一次（会弹系统密码框）。\n\n${detail}`.trim()
    };
  }
  const denied = /permission|权限|sudo|EACCES/i.test(detail);
  return {
    ok: false,
    log: denied
      ? `权限不足，点「以管理员初始化」，或给终端完全磁盘访问权限后在终端执行：\nsudo ${cli} init${dir ? ` --db-dir "${dir}"` : ""}\n${detail}`.trim()
      : detail || "初始化失败，确认微信正在运行"
  };
}

export async function initWechatCli(
  cliPath: string,
  dbDir?: string,
  pathEnv?: string
): Promise<WechatSetupResult> {
  const cli = resolveCli(cliPath);
  const dir = (dbDir ?? "").trim();
  const result = await runWechatCli(cli, initArgs(dir), SETUP_TIMEOUT_MS, pathEnv);
  const detail = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join("\n").slice(-2000);
  if (result.ok) {
    return { ok: true, log: detail || "密钥已就绪" };
  }
  return initFailure(detail, cli, dir);
}

function applescriptString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** macOS：用系统密码框以 root 执行 init，绕开 task_for_pid 的权限限制。 */
export async function initWechatCliElevated(
  cliPath: string,
  dbDir?: string,
  pathEnv?: string
): Promise<WechatSetupResult> {
  if (process.platform !== "darwin") {
    return initWechatCli(cliPath, dbDir, pathEnv);
  }
  const cli = resolveCli(cliPath);
  const dir = (dbDir ?? "").trim();
  const scriptPath = "/tmp/hoshi-wechat-init.sh";
  const lines = [
    "#!/bin/sh",
    "cd / 2>/dev/null || true",
    `export PATH=${shellQuote(pathEnv || `${dirname(cli)}:/usr/bin:/bin:/usr/sbin:/sbin`)}`,
    "export PYTHONIOENCODING=utf-8",
    [shellQuote(cli), "init", ...(dir ? ["--db-dir", shellQuote(dir), "--force"] : [])].join(" "),
    "status=$?",
    "echo",
    'echo "exit=$status"',
    "exit $status"
  ];
  writeFileSync(scriptPath, `${lines.join("\n")}\n`, { mode: 0o700 });
  let keepScript = false;
  let previousCwd = "/";
  try {
    previousCwd = process.cwd();
  } catch {
    previousCwd = "/";
  }
  try {
    if (previousCwd !== "/") {
      try {
        process.chdir("/");
      } catch {
        previousCwd = "/";
      }
    }
    const result = await runCommand(
      "osascript",
      ["-e", `do shell script ${applescriptString(`cd / && /bin/sh ${shellQuote(scriptPath)}`)} with administrator privileges`],
      undefined,
      "/"
    );
    const log = result.log.trim().slice(-2000);
    const cancelled = /User canceled|用户已取消|-128/.test(log);
    if (cancelled) {
      return { ok: false, log: "已取消授权" };
    }
    if (result.ok) {
      return { ok: true, log: log || "密钥已就绪" };
    }
    if (/codesign/i.test(log) && /Operation not permitted/i.test(log)) {
      return {
        ok: false,
        log: `${log}\n\n[!] macOS 拦住了对 WeChat.app 的重新签名（App 管理 / SIP 保护）。\n请在「终端」手动执行:\n  sudo /usr/bin/codesign --force --sign - /Applications/WeChat.app\n若仍报 Operation not permitted，到 系统设置 → 隐私与安全性 → App 管理 / 完全磁盘访问权限\n给「终端」和 Hoshi 打勾后重试。`
      };
    }
    if (/getcwd|cannot access parent directories/.test(log)) {
      keepScript = true;
      return {
        ok: false,
        log: `${log}\n\n[!] 子进程读不到工作目录。请打开「终端」，粘贴执行:\n  osascript -e 'do shell script "cd / && /bin/sh ${scriptPath}" with administrator privileges'`
      };
    }
    return { ok: false, log: log || "初始化失败，确认微信正在运行" };
  } finally {
    try {
      process.chdir(previousCwd);
    } catch {
      /* ignore */
    }
    if (!keepScript) {
      try {
        unlinkSync(scriptPath);
      } catch {
        /* ignore */
      }
    }
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function readdirSafely(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** 常见微信数据目录候选，第一个用于预填。 */
export function detectWechatDbDirs(): string[] {
  const home = homedir();
  const out: string[] = [];
  const push = (path: string): void => {
    if (existsSync(path) && statSync(path).isDirectory() && !out.includes(path)) {
      out.push(path);
    }
  };
  if (process.platform === "darwin") {
    const container = join(home, "Library/Containers/com.tencent.xinWeChat/Data");
    const xfiles = join(container, "Documents/xwechat_files");
    for (const account of readdirSafely(xfiles)) {
      push(join(xfiles, account, "db_storage"));
    }
    const support = join(container, "Library/Application Support/com.tencent.xinWeChat");
    for (const version of readdirSafely(support)) {
      for (const account of readdirSafely(join(support, version))) {
        const accountDir = join(support, version, account);
        if (existsSync(join(accountDir, "Message")) || existsSync(join(accountDir, "message"))) {
          push(accountDir);
        }
      }
    }
  } else if (process.platform === "win32") {
    const docs = join(home, "Documents");
    for (const account of readdirSafely(join(docs, "xwechat_files"))) {
      push(join(docs, "xwechat_files", account, "db_storage"));
    }
    for (const account of readdirSafely(join(docs, "WeChat Files"))) {
      push(join(docs, "WeChat Files", account));
    }
  }
  return out;
}
