import { utilityProcess, type UtilityProcess } from "electron";
import { pluginKvGet, pluginKvSet, type IsolatedRunRequest } from "@hoshi/agent";
import type { PluginPermission } from "@hoshi/shared";

type PendingRun = {
  resolve: (value: string) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

const METHOD_PERMISSION: Record<string, PluginPermission> = {
  "storage.get": "storage",
  "storage.set": "storage",
  notify: "notify",
  openExternal: "openExternal",
  listApps: "listApps",
  pick: "pickFiles"
};

const workers = new Map<string, UtilityProcess>();
const workerPermissions = new Map<string, PluginPermission[]>();
const runs = new Map<string, PendingRun>();
let storageDir = "";
let notifyHost: ((title: unknown, body: unknown) => void) | null = null;
let openExternal: ((target: unknown) => Promise<string>) | null = null;
let listApps: (() => Promise<unknown>) | null = null;
let pickFiles: ((opts?: unknown) => Promise<string[]>) | null = null;

export function configureIsolatedExecute(input: {
  storageDir: string;
  notify: (title: unknown, body: unknown) => void;
  openExternal: (target: unknown) => Promise<string>;
  listApps: () => Promise<unknown>;
  pick: (opts?: unknown) => Promise<string[]>;
}): void {
  storageDir = input.storageDir;
  notifyHost = input.notify;
  openExternal = input.openExternal;
  listApps = input.listApps;
  pickFiles = input.pick;
}

function workerPath(): string {
  return `${__dirname}/pluginExecuteWorker.js`;
}

function ensureWorker(pluginId: string): UtilityProcess {
  const existing = workers.get(pluginId);
  if (existing && existing.pid) return existing;
  const child = utilityProcess.fork(workerPath(), [], { stdio: "pipe" });
  child.on("message", (msg: unknown) => {
    void onWorkerMessage(pluginId, child, msg);
  });
  child.on("exit", () => {
    if (workers.get(pluginId) === child) workers.delete(pluginId);
    for (const [id, pending] of [...runs.entries()]) {
      if (id.startsWith(`${pluginId}:`)) {
        clearTimeout(pending.timer);
        pending.reject(new Error("插件进程已退出"));
        runs.delete(id);
      }
    }
  });
  workers.set(pluginId, child);
  return child;
}

function requirePermission(pluginId: string, method: string): PluginPermission {
  const permission = METHOD_PERMISSION[method];
  if (!permission) {
    throw new Error(`ctx 禁止 ${method}`);
  }
  const declared = workerPermissions.get(pluginId) ?? [];
  if (!declared.includes(permission)) {
    throw new Error(`permission_denied:${permission}`);
  }
  return permission;
}

async function dispatchCtx(
  pluginId: string,
  method: string,
  params: Record<string, unknown>
): Promise<unknown> {
  requirePermission(pluginId, method);
  if (method === "storage.get") {
    return storageDir ? pluginKvGet(storageDir, pluginId, String(params.key ?? "")) : null;
  }
  if (method === "storage.set") {
    if (storageDir) pluginKvSet(storageDir, pluginId, String(params.key ?? ""), params.value);
    return null;
  }
  if (method === "notify") {
    if (!notifyHost) throw new Error("宿主未提供 notify");
    notifyHost(params.title, params.body);
    return null;
  }
  if (method === "openExternal") {
    if (!openExternal) throw new Error("宿主未提供 openExternal");
    return openExternal(params.target);
  }
  if (method === "listApps") return listApps ? listApps() : [];
  if (method === "pick") {
    if (!pickFiles) throw new Error("宿主未提供 pick");
    return pickFiles(params.opts);
  }
  throw new Error(`未知 ctx: ${method}`);
}

async function onWorkerMessage(pluginId: string, child: UtilityProcess, raw: unknown): Promise<void> {
  const msg = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  if (msg.type === "ctx") {
    const callId = String(msg.callId ?? "");
    try {
      const value = await dispatchCtx(
        pluginId,
        String(msg.method ?? ""),
        (msg.params as Record<string, unknown>) ?? {}
      );
      child.postMessage({ type: "ctx-ok", callId, value });
    } catch (error) {
      child.postMessage({
        type: "ctx-err",
        callId,
        error: error instanceof Error ? error.message : String(error)
      });
    }
    return;
  }
  if (msg.type !== "done") return;
  const reqId = String(msg.reqId ?? "");
  const pending = runs.get(reqId);
  if (!pending) return;
  clearTimeout(pending.timer);
  runs.delete(reqId);
  if (msg.ok === true) pending.resolve(String(msg.result ?? ""));
  else pending.reject(new Error(String(msg.error ?? "执行失败")));
}

export function disposePluginExecute(pluginId: string): void {
  workerPermissions.delete(pluginId);
  const child = workers.get(pluginId);
  workers.delete(pluginId);
  try {
    child?.kill();
  } catch {
    /* 进程可能已经退出 */
  }
}

export function disposeAllPluginExecute(): void {
  for (const id of [...workers.keys()]) disposePluginExecute(id);
}

export function isolatedPluginRun(request: IsolatedRunRequest): Promise<string> {
  const { pluginId } = request;
  workerPermissions.set(pluginId, request.permissions);
  const child = ensureWorker(pluginId);
  const reqId = `${pluginId}:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  if (request.kind === "event") {
    child.postMessage({
      type: "runEvent",
      reqId,
      pluginId,
      pluginPath: request.mainPath,
      event: request.event,
      payload: request.payload,
      config: request.config
    });
    return Promise.resolve("");
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      runs.delete(reqId);
      reject(new Error("插件执行超时"));
    }, 60_000);
    runs.set(reqId, { resolve, reject, timer });
    child.postMessage({
      type: "runTool",
      reqId,
      pluginId,
      pluginPath: request.mainPath,
      toolId: request.toolId,
      args: request.args ?? {},
      config: request.config
    });
  });
}
