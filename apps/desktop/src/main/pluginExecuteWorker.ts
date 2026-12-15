type ParentPort = {
  on(event: "message", listener: (e: { data: unknown }) => void): void;
  postMessage(data: unknown): void;
};

const parentPort = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort;
const EVENT_TIMEOUT_MS = 3000;

function insideRoot(root: string, target: string): boolean {
  const path = require("path") as typeof import("path");
  const abs = path.resolve(target);
  const base = path.resolve(root);
  return abs === base || abs.startsWith(base + path.sep);
}

function writingFlags(flags: unknown): boolean {
  if (flags == null) return false;
  if (typeof flags === "number") {
    const c = require("fs").constants as { O_WRONLY: number; O_RDWR: number; O_APPEND: number };
    return (flags & (c.O_WRONLY | c.O_RDWR | c.O_APPEND)) !== 0;
  }
  const s = String(flags);
  return /[aw]/i.test(s) || s.includes("+");
}

function patchFs(pluginRoot: string): void {
  const fs = require("fs") as Record<string, unknown> & { __hoshiPatch?: boolean; __hoshiRoot?: string };
  if (fs.__hoshiPatch && fs.__hoshiRoot === pluginRoot) return;
  const root = pluginRoot;
  const wrapPath = (name: string, idx: number): void => {
    const orig = fs[name];
    if (typeof orig !== "function") return;
    fs[name] = (...args: unknown[]) => {
      const p = args[idx];
      if (typeof p === "string" && !insideRoot(root, p)) {
        throw new Error("插件禁止写插件目录外");
      }
      return (orig as (...a: unknown[]) => unknown).apply(fs, args);
    };
  };
  const wrapDest = (name: string): void => {
    const orig = fs[name];
    if (typeof orig !== "function") return;
    fs[name] = (...args: unknown[]) => {
      const dest = args[1];
      if (typeof dest === "string" && !insideRoot(root, dest)) {
        throw new Error("插件禁止写插件目录外");
      }
      return (orig as (...a: unknown[]) => unknown).apply(fs, args);
    };
  };
  if (!fs.__hoshiPatch) {
    for (const name of [
      "writeFileSync",
      "writeFile",
      "appendFileSync",
      "appendFile",
      "mkdirSync",
      "mkdir",
      "unlinkSync",
      "unlink",
      "rmSync",
      "rm",
      "rmdirSync",
      "rmdir",
      "truncateSync",
      "truncate",
      "chmodSync",
      "chmod",
      "createWriteStream"
    ]) {
      wrapPath(name, 0);
    }
    wrapDest("renameSync");
    wrapDest("rename");
    wrapDest("copyFileSync");
    wrapDest("copyFile");
    const wrapOpen = (name: string): void => {
      const orig = fs[name];
      if (typeof orig !== "function") return;
      fs[name] = (...args: unknown[]) => {
        const p = args[0];
        if (typeof p === "string" && writingFlags(args[1]) && !insideRoot(root, p)) {
          throw new Error("插件禁止写插件目录外");
        }
        return (orig as (...a: unknown[]) => unknown).apply(fs, args);
      };
    };
    wrapOpen("openSync");
    wrapOpen("open");
    const promises = fs.promises as Record<string, unknown> | undefined;
    if (promises) {
      const wrapP = (name: string, idx: number): void => {
        const orig = promises[name];
        if (typeof orig !== "function") return;
        promises[name] = (...args: unknown[]) => {
          const p = args[idx];
          if (typeof p === "string" && !insideRoot(root, p)) {
            throw new Error("插件禁止写插件目录外");
          }
          return (orig as (...a: unknown[]) => unknown).apply(promises, args);
        };
      };
      wrapP("writeFile", 0);
      wrapP("appendFile", 0);
      wrapP("mkdir", 0);
      wrapP("unlink", 0);
      wrapP("rm", 0);
      wrapP("rmdir", 0);
      wrapP("truncate", 0);
      wrapP("rename", 1);
      wrapP("copyFile", 1);
    }
    fs.__hoshiPatch = true;
    fs.__hoshiRoot = root;
  }
}

let requireBlocked = false;

function blockUnsafeRequire(): void {
  if (requireBlocked) return;
  requireBlocked = true;
  const Module = require("module") as { _load: (request: string, parent: unknown, isMain: boolean) => unknown };
  const orig = Module._load.bind(Module);
  Module._load = (request, parent, isMain) => {
    const name = String(request).replace(/^node:/, "");
    if (name === "child_process" || name === "electron" || name.startsWith("electron/")) {
      throw new Error(`插件禁止 ${request}`);
    }
    return orig(request, parent, isMain);
  };
}

const pending = new Map<string, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();

function rpc(method: string, params: unknown): Promise<unknown> {
  const callId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise((resolve, reject) => {
    pending.set(callId, { resolve, reject });
    parentPort?.postMessage({ type: "ctx", callId, method, params });
  });
}

function makeCtx(config: Record<string, string>) {
  return {
    config,
    storage: {
      get: (key: string) => rpc("storage.get", { key }) as Promise<string | null>,
      set: (key: string, value: unknown) => rpc("storage.set", { key, value })
    },
    openExternal: (target: string) => rpc("openExternal", { target }) as Promise<string>,
    listApps: () => rpc("listApps", {}) as Promise<unknown>,
    pick: (opts?: unknown) => rpc("pick", { opts }) as Promise<string[]>,
    notify: (title: string, body?: string) => rpc("notify", { title, body }) as Promise<unknown>
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

type PluginModule = {
  execute?: (toolId: string, args: unknown, ctx: unknown) => Promise<string> | string;
  onEvent?: (event: string, payload: unknown, ctx: unknown) => Promise<void> | void;
};

function loadModule(pluginPath: string): PluginModule {
  const path = require("path") as typeof import("path");
  patchFs(path.dirname(path.resolve(pluginPath)));
  blockUnsafeRequire();
  delete require.cache[require.resolve(pluginPath)];
  return require(pluginPath) as PluginModule;
}

async function runTool(
  pluginPath: string,
  toolId: string,
  args: Record<string, unknown>,
  config: Record<string, string>
): Promise<string> {
  const mod = loadModule(pluginPath);
  if (typeof mod.execute !== "function") {
    throw new Error("缺少 execute");
  }
  const out = await mod.execute(toolId, args, makeCtx(config));
  return String(out ?? "");
}

let eventQueue: Promise<void> = Promise.resolve();

function enqueueEvent(task: () => Promise<void>): Promise<void> {
  const next = eventQueue.then(task, task);
  eventQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

async function runEvent(
  pluginPath: string,
  event: string,
  payload: unknown,
  config: Record<string, string>
): Promise<void> {
  const mod = loadModule(pluginPath);
  if (typeof mod.onEvent !== "function") {
    return;
  }
  await withTimeout(
    Promise.resolve(mod.onEvent(event, payload, makeCtx(config))),
    EVENT_TIMEOUT_MS,
    "事件处理超时"
  );
}

parentPort?.on("message", (event) => {
  const msg = event.data as Record<string, unknown>;
  if (msg.type === "ctx-ok") {
    pending.get(String(msg.callId))?.resolve(msg.value);
    pending.delete(String(msg.callId));
    return;
  }
  if (msg.type === "ctx-err") {
    pending.get(String(msg.callId))?.reject(new Error(String(msg.error ?? "ctx 失败")));
    pending.delete(String(msg.callId));
    return;
  }
  if (msg.type === "runTool") {
    const reqId = String(msg.reqId ?? "");
    const toolId = String(msg.toolId ?? "");
    void runTool(
      String(msg.pluginPath ?? ""),
      toolId,
      (msg.args as Record<string, unknown>) ?? {},
      (msg.config as Record<string, string>) ?? {}
    )
      .then((result) => parentPort?.postMessage({ type: "done", reqId, ok: true, result }))
      .catch((error: unknown) =>
        parentPort?.postMessage({
          type: "done",
          reqId,
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        })
      );
    return;
  }
  if (msg.type === "runEvent") {
    const reqId = String(msg.reqId ?? "");
    void enqueueEvent(async () => {
      try {
        await runEvent(
          String(msg.pluginPath ?? ""),
          String(msg.event ?? ""),
          msg.payload,
          (msg.config as Record<string, string>) ?? {}
        );
      } catch (error) {
        console.error(
          JSON.stringify({
            src: "hoshi.plugin",
            phase: "event",
            pluginId: String(msg.pluginId ?? ""),
            event: String(msg.event ?? ""),
            message: error instanceof Error ? error.message : String(error)
          })
        );
      }
    }).finally(() => {
      parentPort?.postMessage({ type: "event-done", reqId });
    });
  }
});
