import { spawn } from "node:child_process";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function supervisorQuitFile(userDataDir: string): string {
  return join(userDataDir, "supervisor.quit");
}

export function startCrashSupervisor(input: {
  execPath: string;
  resourcesPath: string;
  userDataDir: string;
  pid: number;
}): number | null {
  const script = join(input.resourcesPath, "supervisor.js");
  if (!existsSync(script)) {
    return null;
  }
  const quitFile = supervisorQuitFile(input.userDataDir);
  try {
    unlinkSync(quitFile);
  } catch {
    /* 没有上次的退出标记 */
  }
  const child = spawn(
    input.execPath,
    [script, String(input.pid), quitFile, input.execPath, join(input.userDataDir, "supervisor.stamps")],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      detached: true,
      stdio: "ignore"
    }
  );
  child.unref();
  return child.pid ?? null;
}

export function stopCrashSupervisor(userDataDir: string, supervisorPid: number): void {
  try {
    writeFileSync(supervisorQuitFile(userDataDir), "1");
  } catch {
    /* 写不了标记时仍要停掉监督进程 */
  }
  if (supervisorPid <= 0) {
    return;
  }
  try {
    process.kill(supervisorPid, "SIGTERM");
  } catch {
    /* 监督进程已经退出 */
  }
}
