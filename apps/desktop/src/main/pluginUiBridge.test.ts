import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HOSHI_SETTINGS, type HoshiSettings } from "@hoshi/shared";

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
const mockState = vi.hoisted(() => ({
  sender: undefined as unknown as { id: number; isDestroyed: () => boolean; send: (channel: string, data: unknown) => void }
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }
  },
  webContents: {
    fromId: (id: number) => (mockState.sender?.id === id ? mockState.sender : undefined)
  }
}));

import { emitPluginUiEvent, listUiPlugins, registerPluginUiIpc, type PluginUiIpcDeps } from "./pluginUiBridge";

function makeFixture(): {
  deps: PluginUiIpcDeps;
  root: string;
  settings: HoshiSettings;
  sender: { id: number; once: (name: string, fn: () => void) => void; send: (channel: string, data: unknown) => void };
  sent: Array<{ channel: string; data: unknown }>;
  notified: Array<{ title: unknown; body: unknown }>;
} {
  const root = mkdtempSync(join(tmpdir(), "hoshi-ui-plugin-"));
  const pluginsDir = join(root, "plugins");
  const pluginDir = join(pluginsDir, "ui_demo");
  mkdirSync(join(pluginDir, "ui"), { recursive: true });
  writeFileSync(
    join(pluginDir, "plugin.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: "ui_demo",
      name: "界面示例",
      description: "ui",
      version: "1.0.0",
      entry: "index.js",
      permissions: ["ui", "notify", "events"],
      contributes: {
        ui: [{ id: "panel", slot: "workbench.rail", title: "面板", entry: "ui/panel.html", width: 320, height: 400 }],
        events: ["chat.user_message"]
      },
      settings: [
        { key: "token", label: "密钥", type: "password", secret: true },
        { key: "title", label: "标题", type: "text", default: "hi" }
      ]
    })
  );
  writeFileSync(join(pluginDir, "ui", "panel.html"), "<html></html>");
  writeFileSync(join(pluginDir, "index.js"), "exports.onEvent = async () => {};");
  const settings: HoshiSettings = {
    ...DEFAULT_HOSHI_SETTINGS,
    plugins: {
      enabled: ["ui_demo"],
      configs: { ui_demo: { token: "secret", title: "hello" } }
    }
  };
  const sent: Array<{ channel: string; data: unknown }> = [];
  const notified: Array<{ title: unknown; body: unknown }> = [];
  const sender = {
    id: 1,
    once: () => undefined,
    isDestroyed: () => false,
    send: (channel: string, data: unknown) => {
      sent.push({ channel, data });
    }
  };
  mockState.sender = sender;
  const deps: PluginUiIpcDeps = {
    pluginsDir,
    pluginStorageDir: join(root, "storage"),
    getSettings: () => settings,
    getMainWindow: () => ({ webContents: { id: 1 } }) as never,
    getWorkbenchWindow: () => null,
    notify: (title, body) => {
      notified.push({ title, body });
    },
    executePluginTool: async () => "tool-ok"
  };
  return { deps, root, settings, sender, sent, notified };
}

describe("pluginUiBridge", () => {
  beforeEach(() => {
    handlers.clear();
  });

  it("列出启用插件的界面槽位", () => {
    const fixture = makeFixture();
    try {
      const rail = listUiPlugins(fixture.deps, "workbench.rail");
      expect(rail).toHaveLength(1);
      expect(rail[0]).toMatchObject({
        pluginId: "ui_demo",
        id: "panel",
        title: "面板",
        src: "hoshi-plugin://ui_demo/ui/panel.html",
        width: 320,
        height: 400
      });
      expect(listUiPlugins(fixture.deps, "pet.dock")).toEqual([]);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("RPC 校验权限、隐藏密钥并分发订阅事件", async () => {
    const fixture = makeFixture();
    try {
      registerPluginUiIpc(fixture.deps);
      const request = handlers.get("hoshi:plugin-ui-request")!;
      const event = { sender: fixture.sender };
      const call = (method: string, params: Record<string, unknown> = {}) =>
        request(event, { pluginId: "ui_demo", method, params });

      await expect(call("config.get")).resolves.toEqual({ title: "hello" });
      await expect(call("storage.get", { key: "a" })).rejects.toThrow("permission_denied:storage");
      await expect(call("notify", { title: "t", body: "b" })).resolves.toBeNull();
      expect(fixture.notified).toEqual([{ title: "t", body: "b" }]);
      await expect(call("tools.invoke", { toolId: "missing" })).rejects.toThrow("工具不存在");
      await expect(call("events.subscribe", { events: ["chat.user_message", "memory.written"] })).resolves.toEqual([
        "chat.user_message"
      ]);
      emitPluginUiEvent("ui_demo", "chat.user_message", { text: "hi" });
      expect(fixture.sent).toContainEqual({
        channel: "hoshi:plugin-event",
        data: { pluginId: "ui_demo", event: "chat.user_message", payload: { text: "hi" } }
      });
      await expect(call("unknown")).rejects.toThrow("未知插件界面方法");

      fixture.settings.plugins.enabled = [];
      await expect(call("config.get")).rejects.toThrow("插件未启用");
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});
