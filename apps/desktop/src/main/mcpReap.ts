import { execFile } from "node:child_process";
import { readFileSync, unlinkSync } from "node:fs";

export const MCP_OWNER_ENV = "HOSHI_MCP_OWNER";

export type McpPidFile = {
  owner: string;
  pids: number[];
};

export function parseMcpPidFile(raw: string): McpPidFile | null {
  try {
    const parsed = JSON.parse(raw) as { owner?: unknown; pids?: unknown };
    const owner = typeof parsed.owner === "string" ? parsed.owner : "";
    const pids = Array.isArray(parsed.pids)
      ? parsed.pids.map((item) => Number(item)).filter((pid) => Number.isInteger(pid) && pid > 0)
      : [];
    if (!owner || pids.length === 0) {
      return null;
    }
    return { owner, pids };
  } catch {
    return null;
  }
}

export function psHasMcpOwner(psOutput: string, owner: string): boolean {
  return owner.length > 0 && psOutput.includes(`${MCP_OWNER_ENV}=${owner}`);
}

export async function reapMcpPids(
  filePath: string,
  io?: {
    readFile?: () => string | null;
    readPs?: (pid: number) => Promise<string>;
    signal?: (pid: number, signal: NodeJS.Signals) => void;
    unlink?: () => void;
    sleep?: (ms: number) => Promise<void>;
  }
): Promise<void> {
  const readFile = io?.readFile ?? (() => {
    try {
      return readFileSync(filePath, "utf8");
    } catch {
      return null;
    }
  });
  const readPs = io?.readPs ?? readProcessEnv;
  const signal = io?.signal ?? signalProcessGroup;
  const unlink = io?.unlink ?? (() => {
    try {
      unlinkSync(filePath);
    } catch {
      /* 名单已经没了 */
    }
  });
  const sleep = io?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const raw = readFile();
  if (raw == null) {
    return;
  }
  const parsed = parseMcpPidFile(raw);
  unlink();
  if (!parsed) {
    return;
  }
  const owned: number[] = [];
  for (const pid of parsed.pids) {
    if (psHasMcpOwner(await readPs(pid), parsed.owner)) {
      owned.push(pid);
      signal(pid, "SIGTERM");
    }
  }
  if (owned.length === 0) {
    return;
  }
  await sleep(300);
  for (const pid of owned) {
    if (psHasMcpOwner(await readPs(pid), parsed.owner)) {
      signal(pid, "SIGKILL");
    }
  }
}

function readProcessEnv(pid: number): Promise<string> {
  return new Promise((resolve) => {
    execFile("ps", ["eww", "-p", String(pid)], { encoding: "utf8" }, (_error, stdout) => {
      resolve(stdout ?? "");
    });
  });
}

function signalProcessGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      /* 进程已经没了 */
    }
  }
}
