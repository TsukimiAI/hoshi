import { ipcMain, webContents, type BrowserWindow, type WebContents } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import {
  isPluginId,
  parsePluginManifest,
  type HoshiSettings,
  type PluginEventName,
  type PluginManifest,
  type PluginUiSlot
} from "@hoshi/shared";
import { pluginKvGet, pluginKvSet } from "@hoshi/agent";

export interface UiPluginItem {
  pluginId: string;
  id: string;
  title: string;
  name: string;
  entry: string;
  icon?: string;
  width?: number;
  height?: number;
  src: string;
}

export interface PluginUiIpcDeps {
  pluginsDir: string;
  pluginStorageDir: string;
  getSettings: () => HoshiSettings;
  getMainWindow: () => BrowserWindow | null;
  getWorkbenchWindow: () => BrowserWindow | null;
  notify: (title: unknown, body: unknown) => void;
  executePluginTool: (pluginId: string, toolId: string, args: Record<string, unknown>) => Promise<string>;
}

const subscriptions = new Map<number, Map<string, Set<PluginEventName>>>();

function insideDir(root: string, target: string): boolean {
  const absRoot = resolve(root);
  const absTarget = resolve(target);
  return absTarget === absRoot || absTarget.startsWith(absRoot + sep);
}

function readEnabledManifest(
  deps: PluginUiIpcDeps,
  pluginId: string
): { manifest: PluginManifest; dir: string } | { error: string } {
  if (!isPluginId(pluginId)) return { error: "插件 id 无效" };
  const settings = deps.getSettings();
  if (!settings.plugins.enabled.includes(pluginId)) {
    return { error: "插件未启用" };
  }
  const dir = resolve(deps.pluginsDir, pluginId);
  if (!insideDir(deps.pluginsDir, dir)) return { error: "插件路径异常" };
  const manifestPath = join(dir, "plugin.json");
  if (!existsSync(manifestPath)) return { error: "插件缺少 plugin.json" };
  try {
    const parsed = parsePluginManifest(JSON.parse(readFileSync(manifestPath, "utf8")) as unknown);
    if (!parsed.ok) return { error: parsed.error };
    if (parsed.manifest.id !== pluginId) return { error: "插件 id 不一致" };
    return { manifest: parsed.manifest, dir };
  } catch {
    return { error: "plugin.json 无效" };
  }
}

function entryExists(dir: string, relPath: string): boolean {
  const file = resolve(dir, relPath);
  return insideDir(dir, file) && existsSync(file);
}

export function listUiPlugins(deps: PluginUiIpcDeps, slot: PluginUiSlot): UiPluginItem[] {
  const settings = deps.getSettings();
  const out: UiPluginItem[] = [];
  for (const pluginId of settings.plugins.enabled) {
    const loaded = readEnabledManifest(deps, pluginId);
    if ("error" in loaded) continue;
    for (const ui of loaded.manifest.contributes.ui) {
      if (ui.slot !== slot) continue;
      if (!entryExists(loaded.dir, ui.entry)) continue;
      const iconPath = ui.icon ? ui.icon : undefined;
      const hasIcon = iconPath ? entryExists(loaded.dir, iconPath) : false;
      out.push({
        pluginId,
        id: ui.id,
        title: ui.title,
        name: loaded.manifest.name,
        entry: ui.entry,
        ...(hasIcon && iconPath ? { icon: iconPath } : {}),
        ...(ui.width ? { width: ui.width } : {}),
        ...(ui.height ? { height: ui.height } : {}),
        src: `hoshi-plugin://${pluginId}/${ui.entry}`
      });
    }
  }
  return out;
}

function trustedSender(deps: PluginUiIpcDeps, sender: WebContents): boolean {
  const allowed = [deps.getMainWindow()?.webContents.id, deps.getWorkbenchWindow()?.webContents.id];
  return allowed.includes(sender.id);
}

function setSubscription(sender: WebContents, pluginId: string, events: PluginEventName[]): void {
  let map = subscriptions.get(sender.id);
  if (!map) {
    map = new Map();
    subscriptions.set(sender.id, map);
    sender.once("destroyed", () => {
      subscriptions.delete(sender.id);
    });
  }
  map.set(pluginId, new Set(events));
}

export function emitPluginUiEvent(pluginId: string, event: PluginEventName, payload: unknown): void {
  for (const [wcId, plugins] of [...subscriptions.entries()]) {
    const events = plugins.get(pluginId);
    if (!events || !events.has(event)) continue;
    const sender = webContents.fromId(wcId);
    if (!sender || sender.isDestroyed()) {
      subscriptions.delete(wcId);
      continue;
    }
    sender.send("hoshi:plugin-event", { pluginId, event, payload });
  }
}

export function registerPluginUiIpc(deps: PluginUiIpcDeps): void {
  ipcMain.handle("hoshi:plugin-ui-list", (event, slot: unknown) => {
    if (!trustedSender(deps, event.sender)) {
      throw new Error("不允许的调用方");
    }
    if (slot !== "workbench.rail" && slot !== "pet.dock") {
      return [];
    }
    return listUiPlugins(deps, slot);
  });

  ipcMain.handle("hoshi:plugin-ui-request", async (event, raw: unknown) => {
    if (!trustedSender(deps, event.sender)) {
      throw new Error("不允许的调用方");
    }
    const req = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const pluginId = String(req.pluginId ?? "");
    const method = String(req.method ?? "");
    const params =
      req.params && typeof req.params === "object" && !Array.isArray(req.params)
        ? (req.params as Record<string, unknown>)
        : {};
    const loaded = readEnabledManifest(deps, pluginId);
    if ("error" in loaded) {
      throw new Error(loaded.error);
    }
    const { manifest } = loaded;
    const hasPermission = (permission: string): boolean =>
      manifest.permissions.includes(permission as PluginManifest["permissions"][number]);
    if (method === "config.get") {
      const config = deps.getSettings().plugins.configs[pluginId] ?? {};
      const out: Record<string, string> = {};
      for (const field of manifest.settings) {
        if (field.secret || field.type === "password") continue;
        out[field.key] = config[field.key] ?? field.default ?? "";
      }
      return out;
    }
    if (method === "storage.get") {
      if (!hasPermission("storage")) throw new Error("permission_denied:storage");
      const key = String(params.key ?? "");
      if (!key) throw new Error("缺少 key");
      return pluginKvGet(deps.pluginStorageDir, pluginId, key);
    }
    if (method === "storage.set") {
      if (!hasPermission("storage")) throw new Error("permission_denied:storage");
      const key = String(params.key ?? "");
      if (!key) throw new Error("缺少 key");
      pluginKvSet(deps.pluginStorageDir, pluginId, key, params.value);
      return null;
    }
    if (method === "notify") {
      if (!hasPermission("notify")) throw new Error("permission_denied:notify");
      deps.notify(params.title, params.body);
      return null;
    }
    if (method === "tools.invoke") {
      const toolId = String(params.toolId ?? "");
      if (!manifest.contributes.tools.some((tool) => tool.id === toolId)) {
        throw new Error(`工具不存在：${toolId}`);
      }
      const args =
        params.args && typeof params.args === "object" && !Array.isArray(params.args)
          ? (params.args as Record<string, unknown>)
          : {};
      return deps.executePluginTool(pluginId, toolId, args);
    }
    if (method === "events.subscribe") {
      if (!hasPermission("events")) throw new Error("permission_denied:events");
      const requested = Array.isArray(params.events) ? params.events.map(String) : [];
      const allowed: PluginEventName[] = [];
      for (const item of requested) {
        const event = manifest.contributes.events.find((candidate) => candidate === item);
        if (event) {
          allowed.push(event);
        }
      }
      if (requested.length > 0 && allowed.length === 0) {
        throw new Error("没有可订阅的事件");
      }
      setSubscription(event.sender, pluginId, allowed);
      return allowed;
    }
    throw new Error(`未知插件界面方法：${method}`);
  });
}
