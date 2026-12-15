import { describe, expect, it } from "vitest";
import { createAgentHost, type AgentStartConfig, type AgentTransport } from "./agentHost";

const config: AgentStartConfig = {
  personaPath: "/persona.json",
  apiKey: "k",
  baseUrl: "http://llm",
  model: "m",
  databasePath: "/hoshi.db",
  pluginsDir: "/plugins",
  mcpPath: "/mcp.json",
  pathEnv: "/usr/bin",
  storageDir: "/storage"
};

function harness() {
  const opens: Array<{
    posts: unknown[];
    emit: (message: unknown) => void;
    exit: () => void;
  }> = [];
  const hostCalls: Array<{ method: string; args: unknown }> = [];
  const published: Array<{ url: string; token: string }> = [];
  const host = createAgentHost({
    config,
    open: () => {
      let onMessage: (message: unknown) => void = () => undefined;
      let onExit: () => void = () => undefined;
      const child: AgentTransport & { posts: unknown[]; emit: (message: unknown) => void; exit: () => void } = {
        posts: [],
        post(message) {
          child.posts.push(message);
        },
        onMessage(handler) {
          onMessage = handler;
        },
        onExit(handler) {
          onExit = handler;
        },
        kill() {
          onExit();
        },
        emit(message) {
          onMessage(message);
        },
        exit() {
          onExit();
        }
      };
      opens.push(child);
      return child;
    },
    hostCall: async (method, args) => {
      hostCalls.push({ method, args });
      if (method === "isolatedRun") return "ran";
      return null;
    },
    onPublished: (url, token) => {
      published.push({ url, token });
    }
  });
  return { host, opens, hostCalls, published };
}

function calls(posts: unknown[]): string[] {
  return posts
    .filter((item): item is { type: string; method?: string } => Boolean(item) && typeof item === "object")
    .filter((item) => item.type === "call")
    .map((item) => String(item.method));
}

describe("agent host", () => {
  it("角色和设置发完才公布地址", async () => {
    const { host, opens, published } = harness();
    host.start();
    const persona = host.setPersona({ name: "星奈" });
    const settings = host.applySettings({ model: { model: "next" } });
    host.release();
    expect(host.getBaseUrl()).toBe("");
    expect(opens).toHaveLength(1);
    opens[0].emit({ type: "ready", port: 4312, token: "tok" });
    expect(calls(opens[0].posts)).toEqual(["setPersona"]);
    expect(host.getBaseUrl()).toBe("");
    const personaCall = opens[0].posts.find((item) => (item as { method?: string }).method === "setPersona") as {
      id: string;
    };
    opens[0].emit({ type: "result", id: personaCall.id, ok: true, value: null });
    expect(calls(opens[0].posts)).toEqual(["setPersona", "applySettings"]);
    expect(published).toHaveLength(0);
    const settingsCall = opens[0].posts.find((item) => (item as { method?: string }).method === "applySettings") as {
      id: string;
    };
    opens[0].emit({ type: "result", id: settingsCall.id, ok: true, value: null });
    await persona;
    await settings;
    expect(host.getBaseUrl()).toBe("http://127.0.0.1:4312");
    expect(host.getToken()).toBe("tok");
    expect(published).toEqual([{ url: "http://127.0.0.1:4312", token: "tok" }]);
  });

  it("isolatedRun 走宿主回调", async () => {
    const { host, opens, hostCalls } = harness();
    host.start();
    host.release();
    opens[0].emit({ type: "ready", port: 1, token: "t" });
    const pending = host.executePluginTool("demo", "run", { x: 1 });
    const call = opens[0].posts.find(
      (item) => (item as { method?: string }).method === "executePluginTool"
    ) as {
      id: string;
    };
    opens[0].emit({
      type: "host",
      id: "h1",
      method: "isolatedRun",
      args: { pluginId: "demo", mainPath: "/p.js", args: { x: 1 }, config: {} }
    });
    await Promise.resolve();
    expect(hostCalls.map((item) => item.method)).toEqual(["isolatedRun"]);
    const reply = opens[0].posts.find((item) => (item as { type?: string }).type === "host-result") as {
      ok: boolean;
      value: string;
    };
    expect(reply.ok).toBe(true);
    expect(reply.value).toBe("ran");
    opens[0].emit({ type: "result", id: call.id, ok: true, value: "ran" });
    await expect(pending).resolves.toBe("ran");
  });

  it("退出后拒绝未完成调用，等进程结束再拉起，并换端口", async () => {
    const { host, opens } = harness();
    host.start();
    const pending = host.listMcpServers();
    host.release();
    opens[0].emit({ type: "ready", port: 10, token: "a" });
    const call = opens[0].posts.find((item) => (item as { method?: string }).method === "listMcpServers") as {
      id: string;
    };
    opens[0].exit();
    await expect(pending).rejects.toThrow("agent 进程已退出");
    expect(host.getBaseUrl()).toBe("");
    expect(opens).toHaveLength(2);
    opens[1].emit({ type: "ready", port: 11, token: "b" });
    const again = opens[1].posts.filter((item) => (item as { type?: string }).type === "call");
    expect(again).toHaveLength(0);
    expect(host.getBaseUrl()).toBe("http://127.0.0.1:11");
    expect(host.getToken()).toBe("b");
    opens[0].emit({ type: "result", id: call.id, ok: true, value: [] });
    expect(host.getToken()).toBe("b");
  });

  it("重启后先重放角色再公布新地址", async () => {
    const { host, opens, published } = harness();
    host.start();
    const persona = host.setPersona({ name: "星奈" });
    host.release();
    opens[0].emit({ type: "ready", port: 10, token: "a" });
    const first = opens[0].posts.find((item) => (item as { method?: string }).method === "setPersona") as {
      id: string;
    };
    opens[0].emit({ type: "result", id: first.id, ok: true, value: null });
    await persona;
    opens[0].exit();
    opens[1].emit({ type: "ready", port: 12, token: "c" });
    expect(host.getBaseUrl()).toBe("");
    expect(calls(opens[1].posts)).toEqual(["setPersona"]);
    const second = opens[1].posts.find((item) => (item as { method?: string }).method === "setPersona") as {
      id: string;
    };
    opens[1].emit({ type: "result", id: second.id, ok: true, value: null });
    expect(host.getBaseUrl()).toBe("http://127.0.0.1:12");
    expect(published.at(-1)).toEqual({ url: "http://127.0.0.1:12", token: "c" });
  });

  it("进程还在时不会再开一个", () => {
    const { host, opens } = harness();
    host.start();
    host.start();
    expect(opens).toHaveLength(1);
  });
});
