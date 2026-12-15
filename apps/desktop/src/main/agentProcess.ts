import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { HoshiSettings, VoiceSettings } from "@hoshi/shared";
import { createAgentServer, type PersonaConfig } from "@hoshi/agent";

type ParentPort = {
  postMessage(message: unknown): void;
  on(event: "message", listener: (event: { data?: unknown }) => void): void;
};

type HostApp = { name: string; path: string; names: string[] };

type Waiter = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

const parentPort = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort;
if (!parentPort) {
  throw new Error("agent 进程需要 utilityProcess");
}

const port = parentPort;
const hostWaiters = new Map<string, Waiter>();
const jobs: Array<() => Promise<void>> = [];
let pumping = false;
let api: ReturnType<typeof createAgentServer> | null = null;

function pump(): void {
  if (pumping) return;
  const job = jobs.shift();
  if (!job) return;
  pumping = true;
  void job().finally(() => {
    pumping = false;
    pump();
  });
}

function enqueue(job: () => Promise<void>): void {
  jobs.push(job);
  pump();
}

function askHost(method: string, args: unknown): Promise<unknown> {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    hostWaiters.set(id, { resolve, reject });
    port.postMessage({ type: "host", id, method, args });
  });
}

function settleHost(msg: Record<string, unknown>): void {
  const waiter = hostWaiters.get(String(msg.id ?? ""));
  if (!waiter) return;
  hostWaiters.delete(String(msg.id ?? ""));
  if (msg.ok === true) waiter.resolve(msg.value);
  else waiter.reject(new Error(String(msg.error ?? "宿主调用失败")));
}

async function boot(config: Record<string, unknown>): Promise<void> {
  const created = createAgentServer({
    personaPath: String(config.personaPath ?? ""),
    apiKey: String(config.apiKey ?? ""),
    baseUrl: String(config.baseUrl ?? ""),
    model: String(config.model ?? ""),
    databasePath: String(config.databasePath ?? ""),
    pluginsDir: String(config.pluginsDir ?? ""),
    mcpPath: String(config.mcpPath ?? ""),
    pathEnv: String(config.pathEnv ?? ""),
    storageDir: typeof config.storageDir === "string" ? config.storageDir : undefined,
    onPluginKvSet: (pluginId, key, value) => {
      port.postMessage({ type: "host", id: randomUUID(), method: "kv", args: { pluginId, key, value } });
    },
    openExternal: (target) => askHost("openExternal", target) as Promise<string>,
    listApps: () => askHost("listApps", null) as Promise<HostApp[]>,
    pickFiles: (opts) => askHost("pickFiles", opts ?? null) as Promise<string[]>,
    pluginCaps: {
      notify: (title, body) => {
        port.postMessage({ type: "host", id: randomUUID(), method: "notify", args: { title, body } });
      }
    },
    isolatedRun: (pluginId, mainPath, args, pluginConfig) =>
      askHost("isolatedRun", { pluginId, mainPath, args, config: pluginConfig }) as Promise<string>,
    mcpOwner: String(config.mcpOwner ?? ""),
    onMcpPids: (pids) => {
      const owner = String(config.mcpOwner ?? "");
      const databasePath = String(config.databasePath ?? "");
      if (owner && databasePath && databasePath !== ":memory:") {
        try {
          writeFileSync(join(dirname(databasePath), "mcp.pids"), `${JSON.stringify({ owner, pids })}\n`);
        } catch {
          /* 主进程仍会在下次启动时按最后一次成功写入的名单回收 */
        }
      }
      port.postMessage({ type: "mcp-pids", owner, pids });
    }
  });
  api = created;
  await new Promise<void>((resolve, reject) => {
    created.server.once("error", reject);
    created.server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = created.server.address();
  if (!address || typeof address === "string") {
    throw new Error("agent 端口绑定失败");
  }
  port.postMessage({ type: "ready", port: address.port, token: created.authToken });
}

async function dispatch(method: string, args: unknown): Promise<unknown> {
  if (!api) throw new Error("agent 未启动");
  switch (method) {
    case "applySettings":
      api.applySettings(args as HoshiSettings);
      return null;
    case "setPersona":
      api.setPersona(args as PersonaConfig);
      return null;
    case "setVoice":
      api.setVoice((args as VoiceSettings | null) ?? null);
      return null;
    case "setActiveCharacter":
      api.setActiveCharacter(args as { id: string; name: string; userTitle: string });
      return null;
    case "characterDataStats":
      return api.characterDataStats(String(args ?? ""));
    case "deleteCharacterData":
      return api.deleteCharacterData(String(args ?? ""));
    case "executeByPluginId": {
      const body = (args ?? {}) as { pluginId?: string; args?: Record<string, unknown> };
      return api.executeByPluginId(String(body.pluginId ?? ""), body.args ?? {});
    }
    case "listMcpServers":
      return api.listMcpServers();
    case "reloadMcp":
      await api.reloadMcp();
      return null;
    case "close":
      api.close();
      return null;
    default:
      throw new Error(`未知调用 ${method}`);
  }
}

port.on("message", (event) => {
  const raw = event && typeof event === "object" && "data" in event ? event.data : event;
  const msg = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  if (msg.type === "host-result") {
    settleHost(msg);
    return;
  }
  if (msg.type === "start") {
    enqueue(async () => {
      try {
        await boot((msg.config as Record<string, unknown>) ?? {});
      } catch (error) {
        port.postMessage({
          type: "fatal",
          error: error instanceof Error ? error.message : String(error)
        });
        process.exit(1);
      }
    });
    return;
  }
  if (msg.type !== "call") return;
  const id = String(msg.id ?? "");
  enqueue(async () => {
    try {
      const value = await dispatch(String(msg.method ?? ""), msg.args);
      port.postMessage({ type: "result", id, ok: true, value });
      if (msg.method === "close") process.exit(0);
    } catch (error) {
      port.postMessage({
        type: "result",
        id,
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  });
});
