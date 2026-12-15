import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_HOSHI_SETTINGS, type HoshiSettings, type PluginManifest } from "@hoshi/shared";
import { PluginRegistry, type IsolatedRunRequest } from "./registry";

function settingsWith(enabled: string[]): HoshiSettings {
  return {
    ...DEFAULT_HOSHI_SETTINGS,
    plugins: {
      enabled,
      configs: {}
    }
  };
}

function baseManifest(id: string): PluginManifest {
  return {
    schemaVersion: 1,
    id,
    name: id,
    description: "test",
    version: "1.0.0",
    entry: "index.js",
    permissions: [],
    contributes: { tools: [], ui: [], events: [] },
    settings: []
  };
}

function writePlugin(
  root: string,
  dirName: string,
  manifest: PluginManifest,
  files: Record<string, string> = {}
): void {
  const dir = join(root, dirName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "plugin.json"), JSON.stringify(manifest));
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
}

describe("PluginRegistry", () => {
  it("空目录不列出内置搜索", () => {
    const dir = mkdtempSync(join(tmpdir(), "hoshi-plugins-"));
    try {
      const registry = new PluginRegistry(dir);
      registry.reload(settingsWith([]));
      expect(registry.list()).toEqual([]);
      expect(registry.tools()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("未启用时不向模型暴露 tool", () => {
    const dir = mkdtempSync(join(tmpdir(), "hoshi-plugins-"));
    try {
      writePlugin(
        dir,
        "echo_tool",
        {
          ...baseManifest("echo_tool"),
          contributes: {
            tools: [
              {
                id: "echo",
                description: "echo",
                parameters: { type: "object", properties: { text: { type: "string" } } }
              }
            ],
            ui: [],
            events: []
          }
        },
        { "index.js": "exports.execute = async () => '';" }
      );
      const registry = new PluginRegistry(dir);
      registry.reload(settingsWith([]));
      expect(registry.tools()).toEqual([]);
      expect(registry.list().map((item) => item.id)).toEqual(["echo_tool"]);
      expect(registry.list()[0]?.enabled).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("启用工具插件后暴露工具名并按隔离执行调用", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hoshi-plugins-"));
    try {
      writePlugin(
        dir,
        "echo_tool",
        {
          ...baseManifest("echo_tool"),
          permissions: ["storage"],
          contributes: {
            tools: [
              {
                id: "echo",
                description: "echo",
                parameters: {
                  type: "object",
                  properties: { text: { type: "string" } },
                  required: ["text"]
                }
              }
            ],
            ui: [],
            events: []
          }
        },
        { "index.js": "exports.execute = async () => '';" }
      );
      const calls: IsolatedRunRequest[] = [];
      const registry = new PluginRegistry(dir, async (request) => {
        calls.push(request);
        return `echo:${String(request.args?.text ?? "")}`;
      });
      registry.reload({
        ...settingsWith(["echo_tool"]),
        plugins: { enabled: ["echo_tool"], configs: { echo_tool: { key: "v" } } }
      });
      expect(registry.tools().map((tool) => tool.function.name)).toEqual(["echo_tool__echo"]);
      expect(await registry.execute("echo_tool__echo", { text: "hi" })).toBe("echo:hi");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        kind: "tool",
        pluginId: "echo_tool",
        toolId: "echo",
        args: { text: "hi" },
        config: { key: "v" },
        permissions: ["storage"]
      });
      expect(await registry.execute("echo_tool__echo", {})).toContain("工具参数无效");
      expect(await registry.executePluginTool("echo_tool", "echo", { text: "x" })).toBe("echo:x");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("本地坏包带 error，key 不重复，冲突工具报错", () => {
    const dir = mkdtempSync(join(tmpdir(), "hoshi-plugins-"));
    try {
      const dupManifest: PluginManifest = {
        ...baseManifest("dup"),
        contributes: {
          tools: [{ id: "run", description: "run", parameters: { type: "object", properties: {} } }],
          ui: [],
          events: []
        }
      };
      writePlugin(dir, "a", dupManifest, { "index.js": "" });
      writePlugin(dir, "b", dupManifest, { "index.js": "" });
      mkdirSync(join(dir, "broken"));
      writePlugin(
        dir,
        "web",
        {
          ...baseManifest("web"),
          contributes: {
            tools: [{ id: "search", description: "x", parameters: { type: "object", properties: {} } }],
            ui: [],
            events: []
          }
        },
        { "index.js": "exports.execute = async () => '';" }
      );
      const registry = new PluginRegistry(dir);
      registry.reload(settingsWith(["dup", "web"]));
      const keys = registry.list().map((item) => item.key);
      expect(new Set(keys).size).toBe(keys.length);
      expect(registry.list().filter((item) => item.error === "插件 id 冲突")).toHaveLength(2);
      expect(registry.list().find((item) => item.id === "broken")?.error).toBeTruthy();
      expect(registry.list().find((item) => item.id === "web")?.error).toContain("冲突");
      expect(registry.tools()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("仅 ui 插件可启用且不暴露 tool", () => {
    const dir = mkdtempSync(join(tmpdir(), "hoshi-plugins-"));
    try {
      writePlugin(
        dir,
        "player",
        {
          ...baseManifest("player"),
          entry: undefined,
          permissions: ["ui"],
          contributes: {
            tools: [],
            ui: [{ id: "main", slot: "workbench.rail", title: "音乐", entry: "ui.html" }],
            events: []
          }
        },
        { "ui.html": "<html></html>" }
      );
      const registry = new PluginRegistry(dir);
      registry.reload(settingsWith(["player"]));
      expect(registry.list()[0]?.enabled).toBe(true);
      expect(registry.list()[0]?.error).toBeUndefined();
      expect(registry.list()[0]?.contributes.ui[0]?.slot).toBe("workbench.rail");
      expect(registry.tools()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("事件插件只向订阅事件分发隔离调用", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hoshi-plugins-"));
    try {
      writePlugin(
        dir,
        "hook",
        {
          ...baseManifest("hook"),
          permissions: ["events"],
          contributes: { tools: [], ui: [], events: ["chat.user_message"] }
        },
        { "index.js": "exports.onEvent = async () => {};" }
      );
      const calls: IsolatedRunRequest[] = [];
      const registry = new PluginRegistry(dir, async (request) => {
        calls.push(request);
        return "";
      });
      registry.reload(settingsWith(["hook"]));
      registry.emit("app.ready", { version: "1.0.0" });
      registry.emit("chat.user_message", { sessionId: "s", kind: "chat", text: "hi" });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        kind: "event",
        pluginId: "hook",
        event: "chat.user_message",
        payload: { sessionId: "s", kind: "chat", text: "hi" }
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
