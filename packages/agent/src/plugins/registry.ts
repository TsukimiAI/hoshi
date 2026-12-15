import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type {
  HoshiSettings,
  PluginEventName,
  PluginManifest,
  PluginMarketItem,
  PluginSettings
} from "@hoshi/shared";
import { isReservedToolName, parsePluginManifest, pluginToolName, validateToolArgs } from "@hoshi/shared";
import { recordFeature, recordSpan } from "@hoshi/telemetry";
import type { IsolatedRunFn, IsolatedRunRequest, LlmTool, LoadedPlugin } from "./types";

export type { IsolatedRunFn, IsolatedRunRequest };

function emptyManifest(id: string): PluginManifest {
  return {
    schemaVersion: 1,
    id,
    name: id,
    description: "",
    version: "0.0.0",
    permissions: [],
    contributes: { tools: [], ui: [], events: [] },
    settings: []
  };
}

function insideDir(root: string, target: string): boolean {
  const absRoot = resolve(root);
  const absTarget = resolve(target);
  return absTarget === absRoot || absTarget.startsWith(absRoot + sep);
}

function readManifestFile(dir: string, dirName: string): { manifest: PluginManifest; error?: string } {
  const fallback = emptyManifest(dirName);
  const manifestPath = join(dir, "plugin.json");
  if (!existsSync(manifestPath)) {
    return { manifest: fallback, error: "缺少 plugin.json" };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
  } catch {
    return { manifest: fallback, error: "plugin.json 不是合法 JSON" };
  }
  const parsed = parsePluginManifest(raw);
  if (!parsed.ok) {
    return { manifest: fallback, error: parsed.error };
  }
  const manifest = parsed.manifest;
  if (manifest.entry) {
    const mainPath = resolve(dir, manifest.entry);
    if (!insideDir(dir, mainPath) || !existsSync(mainPath)) {
      return { manifest, error: `入口文件不存在：${manifest.entry}` };
    }
  }
  for (const ui of manifest.contributes.ui) {
    const entryPath = resolve(dir, ui.entry);
    if (!insideDir(dir, entryPath) || !existsSync(entryPath)) {
      return { manifest, error: `界面入口不存在：${ui.entry}` };
    }
    if (ui.icon) {
      const iconPath = resolve(dir, ui.icon);
      if (!insideDir(dir, iconPath) || !existsSync(iconPath)) {
        return { manifest, error: `界面图标不存在：${ui.icon}` };
      }
    }
  }
  return { manifest };
}

function scanLocal(pluginsDir: string): LoadedPlugin[] {
  if (!existsSync(pluginsDir)) {
    return [];
  }
  let entries: string[] = [];
  try {
    entries = readdirSync(pluginsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
  const loaded: LoadedPlugin[] = [];
  for (const dirName of entries) {
    const dir = join(pluginsDir, dirName);
    try {
      const { manifest, error } = readManifestFile(dir, dirName);
      const mainPath = manifest.entry ? resolve(dir, manifest.entry) : undefined;
      loaded.push({
        manifest,
        source: "local",
        dirName,
        ...(error ? { error } : {}),
        ...(mainPath && !error ? { mainPath } : {})
      });
    } catch (error) {
      loaded.push({
        manifest: emptyManifest(dirName),
        source: "local",
        dirName,
        error: error instanceof Error ? error.message : "加载失败"
      });
    }
  }
  return loaded;
}

function markConflicts(plugins: LoadedPlugin[]): void {
  const ids = new Map<string, LoadedPlugin[]>();
  for (const plugin of plugins) {
    const list = ids.get(plugin.manifest.id) ?? [];
    list.push(plugin);
    ids.set(plugin.manifest.id, list);
  }
  for (const list of ids.values()) {
    if (list.length > 1) {
      for (const item of list) {
        item.error = item.error ?? "插件 id 冲突";
      }
    }
  }
  const toolOwners = new Map<string, LoadedPlugin[]>();
  for (const plugin of plugins) {
    if (plugin.error) continue;
    for (const tool of plugin.manifest.contributes.tools) {
      const name = pluginToolName(plugin.manifest.id, tool.id);
      if (isReservedToolName(name)) {
        plugin.error = `工具名 ${name} 与内置工具冲突`;
        continue;
      }
      const owners = toolOwners.get(name) ?? [];
      owners.push(plugin);
      toolOwners.set(name, owners);
    }
  }
  for (const [name, owners] of toolOwners) {
    if (owners.length > 1) {
      for (const plugin of owners) {
        plugin.error = plugin.error ?? `工具名冲突：${name}`;
      }
    }
  }
}

export function sanitizeOpenTarget(raw: unknown): string {
  const target = typeof raw === "string" ? raw.trim() : "";
  if (!target || target.length > 4096 || /[\0\n\r]/.test(target)) {
    throw new Error("打开目标无效");
  }
  return target;
}

export function enabledPluginIds(settings: PluginSettings): Set<string> {
  return new Set(settings.enabled);
}

export class PluginRegistry {
  private plugins: LoadedPlugin[] = [];
  private settings: PluginSettings = { enabled: [], configs: {} };

  constructor(
    private readonly pluginsDir: string,
    private readonly isolatedRun?: IsolatedRunFn
  ) {}

  reload(settings: HoshiSettings): void {
    this.settings = settings.plugins;
    const scanned = scanLocal(this.pluginsDir);
    markConflicts(scanned);
    this.plugins = scanned;
  }

  list(): PluginMarketItem[] {
    const enabled = enabledPluginIds(this.settings);
    const usedKeys = new Set<string>();
    return this.plugins.map((plugin, index) => {
      let key = plugin.manifest.id;
      if (usedKeys.has(key) || plugin.error) {
        key = `${plugin.manifest.id}::${plugin.dirName ?? String(index)}`;
      }
      while (usedKeys.has(key)) {
        key = `${key}-${index}`;
      }
      usedKeys.add(key);
      const canEnable = !plugin.error;
      return {
        key,
        id: plugin.manifest.id,
        name: plugin.manifest.name,
        description: plugin.manifest.description,
        version: plugin.manifest.version,
        ...(plugin.manifest.author ? { author: plugin.manifest.author } : {}),
        source: plugin.source,
        enabled: canEnable && enabled.has(plugin.manifest.id),
        ...(plugin.error ? { error: plugin.error } : {}),
        settingsFields: plugin.manifest.settings,
        config: this.settings.configs[plugin.manifest.id] ?? {},
        permissions: plugin.manifest.permissions,
        contributes: plugin.manifest.contributes,
        ...(plugin.manifest.hoshi ? { hoshi: plugin.manifest.hoshi } : {})
      };
    });
  }

  tools(): LlmTool[] {
    const enabled = enabledPluginIds(this.settings);
    const out: LlmTool[] = [];
    for (const plugin of this.plugins) {
      if (plugin.error || !enabled.has(plugin.manifest.id)) continue;
      for (const tool of plugin.manifest.contributes.tools) {
        out.push({
          type: "function",
          function: {
            name: pluginToolName(plugin.manifest.id, tool.id),
            description: tool.description,
            parameters: tool.parameters
          }
        });
      }
    }
    return out;
  }

  async execute(name: string, args: Record<string, unknown>): Promise<string> {
    const enabled = enabledPluginIds(this.settings);
    for (const plugin of this.plugins) {
      if (plugin.error || !enabled.has(plugin.manifest.id)) continue;
      for (const tool of plugin.manifest.contributes.tools) {
        if (pluginToolName(plugin.manifest.id, tool.id) !== name) continue;
        return this.runTool(plugin, tool.id, tool.parameters, args);
      }
    }
    return `工具不可用：${name}`;
  }

  async executePluginTool(pluginId: string, toolId: string, args: Record<string, unknown>): Promise<string> {
    const enabled = enabledPluginIds(this.settings);
    const plugin = this.plugins.find((item) => !item.error && item.manifest.id === pluginId && enabled.has(pluginId));
    const tool = plugin?.manifest.contributes.tools.find((item) => item.id === toolId);
    if (!plugin || !tool) {
      return `工具不可用：${pluginToolName(pluginId, toolId)}`;
    }
    return this.runTool(plugin, toolId, tool.parameters, args);
  }

  private async runTool(
    plugin: LoadedPlugin,
    toolId: string,
    schema: Record<string, unknown>,
    args: Record<string, unknown>
  ): Promise<string> {
    const pluginId = plugin.manifest.id;
    const fullName = pluginToolName(pluginId, toolId);
    const checked = validateToolArgs(schema, args);
    if (!checked.ok) {
      return `工具参数无效：${checked.error}`;
    }
    if (!plugin.mainPath || !this.isolatedRun) {
      return `工具不可用：${fullName}`;
    }
    const started = Date.now();
    try {
      const result = await this.isolatedRun({
        kind: "tool",
        pluginId,
        mainPath: plugin.mainPath,
        toolId,
        args,
        config: this.settings.configs[pluginId] ?? {},
        permissions: plugin.manifest.permissions
      });
      recordFeature("plugin_run", true, { pluginId });
      recordSpan({ name: "tool", startedAt: started, ok: true, tool: fullName });
      return result;
    } catch (error) {
      recordFeature("plugin_run", false, { pluginId });
      recordSpan({ name: "tool", startedAt: started, ok: false, tool: fullName, error });
      throw error;
    }
  }

  emit(event: PluginEventName, payload: unknown): void {
    if (!this.isolatedRun) return;
    const enabled = enabledPluginIds(this.settings);
    for (const plugin of this.plugins) {
      if (plugin.error || !enabled.has(plugin.manifest.id)) continue;
      if (!plugin.manifest.contributes.events.includes(event)) continue;
      if (!plugin.mainPath) continue;
      const request: IsolatedRunRequest = {
        kind: "event",
        pluginId: plugin.manifest.id,
        mainPath: plugin.mainPath,
        event,
        payload,
        config: this.settings.configs[plugin.manifest.id] ?? {},
        permissions: plugin.manifest.permissions
      };
      const run = this.isolatedRun;
      void Promise.resolve()
        .then(() => run(request))
        .catch((error: unknown) => {
          console.error(
            JSON.stringify({
              src: "hoshi.plugin",
              phase: "event",
              pluginId: plugin.manifest.id,
              event,
              message: error instanceof Error ? error.message : String(error)
            })
          );
        });
    }
  }
}
