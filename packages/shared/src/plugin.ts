export type PluginSource = "local" | "workshop";

export type PluginPermission =
  | "storage"
  | "notify"
  | "openExternal"
  | "pickFiles"
  | "listApps"
  | "events"
  | "ui"
  | "network";

export const PLUGIN_PERMISSIONS: readonly PluginPermission[] = [
  "storage",
  "notify",
  "openExternal",
  "pickFiles",
  "listApps",
  "events",
  "ui",
  "network"
];

export type PluginEventName = "app.ready" | "chat.user_message" | "chat.assistant_reply" | "memory.written";

export const PLUGIN_EVENT_NAMES: readonly PluginEventName[] = [
  "app.ready",
  "chat.user_message",
  "chat.assistant_reply",
  "memory.written"
];

export type PluginUiSlot = "workbench.rail" | "pet.dock";

export type PluginSettingFieldType = "text" | "password" | "textarea";

export interface PluginSettingField {
  key: string;
  label: string;
  type: PluginSettingFieldType;
  placeholder?: string;
  default?: string;
  required?: boolean;
  secret?: boolean;
}

export interface PluginToolContrib {
  id: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface PluginUiContrib {
  id: string;
  slot: PluginUiSlot;
  title: string;
  entry: string;
  icon?: string;
  width?: number;
  height?: number;
}

export interface PluginContributes {
  tools: PluginToolContrib[];
  ui: PluginUiContrib[];
  events: PluginEventName[];
}

export interface PluginManifest {
  schemaVersion: 1;
  id: string;
  name: string;
  description: string;
  version: string;
  author?: string;
  hoshi?: string;
  entry?: string;
  permissions: PluginPermission[];
  contributes: PluginContributes;
  settings: PluginSettingField[];
}

export interface PluginMarketItem {
  key: string;
  id: string;
  name: string;
  description: string;
  version: string;
  author?: string;
  source: PluginSource;
  enabled: boolean;
  error?: string;
  settingsFields: PluginSettingField[];
  config: Record<string, string>;
  permissions: PluginPermission[];
  contributes: PluginContributes;
  hoshi?: string;
  preview?: boolean;
  installRef?: string;
  installedCommit?: string;
  canRollback?: boolean;
}

export interface PluginListResponse {
  plugins: PluginMarketItem[];
}

export interface PluginEventPayloads {
  "app.ready": { version: string };
  "chat.user_message": { sessionId: string; kind: "chat" | "desk"; text: string };
  "chat.assistant_reply": { sessionId: string; kind: "chat" | "desk"; text: string };
  "memory.written": { sessionId: string; items: Array<{ text: string; kind: string }> };
}

export interface PluginUiRequest {
  type: "hoshi:request";
  id: string;
  method: string;
  params?: unknown;
}

export interface PluginUiResponse {
  type: "hoshi:response";
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface PluginUiEvent {
  type: "hoshi:event";
  event: PluginEventName;
  payload: unknown;
}

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const TOOL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const REL_PATH_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const RESERVED_TOOL_PREFIXES = ["canvas_", "web_", "mcp_", "wechat_"];
const RESERVED_TOOL_NAMES = new Set(["search_knowledge", "list_knowledge", "look_at_image"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRelativePluginPath(value: string): boolean {
  if (!REL_PATH_RE.test(value)) return false;
  return !value.split("/").some((part) => part === "." || part === "..");
}

export function pluginToolName(pluginId: string, toolId: string): string {
  return `${pluginId}__${toolId}`;
}

export function isPluginId(value: string): boolean {
  return PLUGIN_ID_RE.test(value);
}

export function isPluginToolId(value: string): boolean {
  return TOOL_ID_RE.test(value);
}

export function isReservedToolName(name: string): boolean {
  if (RESERVED_TOOL_NAMES.has(name)) return true;
  return RESERVED_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix));
}

export function parsePluginManifest(raw: unknown): { ok: true; manifest: PluginManifest } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: "plugin.json 必须是对象" };
  if (raw.schemaVersion !== 1) return { ok: false, error: "schemaVersion 必须为 1" };
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!isPluginId(id)) return { ok: false, error: "id 只能包含小写字母、数字、_、-，且以字母或数字开头" };
  if (id.startsWith("mcp_")) return { ok: false, error: "插件 id 不得以 mcp_ 开头" };
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name) return { ok: false, error: "缺少 name" };
  const description = typeof raw.description === "string" ? raw.description.trim() : "";
  const version = typeof raw.version === "string" ? raw.version.trim() : "";
  if (!VERSION_RE.test(version)) return { ok: false, error: "version 必须为 x.y.z" };
  const author = typeof raw.author === "string" && raw.author.trim() ? raw.author.trim() : undefined;
  const hoshi = typeof raw.hoshi === "string" && raw.hoshi.trim() ? raw.hoshi.trim() : undefined;
  if (hoshi && !isValidVersionRange(hoshi)) return { ok: false, error: "hoshi 版本范围无效" };
  const entry = typeof raw.entry === "string" ? raw.entry.trim() : undefined;
  if (entry !== undefined && !isRelativePluginPath(entry)) return { ok: false, error: "entry 必须是插件目录内的相对路径" };

  const permissions: PluginPermission[] = [];
  if (raw.permissions !== undefined) {
    if (!Array.isArray(raw.permissions)) return { ok: false, error: "permissions 必须是数组" };
    for (const item of raw.permissions) {
      if (typeof item !== "string" || !PLUGIN_PERMISSIONS.includes(item as PluginPermission)) {
        return { ok: false, error: `未知权限：${String(item)}` };
      }
      if (!permissions.includes(item as PluginPermission)) permissions.push(item as PluginPermission);
    }
  }

  if (!isRecord(raw.contributes)) return { ok: false, error: "缺少 contributes" };
  const contributes: PluginContributes = { tools: [], ui: [], events: [] };

  if (raw.contributes.tools !== undefined) {
    if (!Array.isArray(raw.contributes.tools)) return { ok: false, error: "contributes.tools 必须是数组" };
    const seen = new Set<string>();
    for (const item of raw.contributes.tools) {
      if (!isRecord(item)) return { ok: false, error: "工具定义无效" };
      const toolId = typeof item.id === "string" ? item.id.trim() : "";
      if (!isPluginToolId(toolId)) return { ok: false, error: "工具 id 无效" };
      if (seen.has(toolId)) return { ok: false, error: `工具 id 重复：${toolId}` };
      seen.add(toolId);
      const toolDescription = typeof item.description === "string" ? item.description.trim() : "";
      if (!toolDescription) return { ok: false, error: `工具 ${toolId} 缺少 description` };
      if (!isRecord(item.parameters)) return { ok: false, error: `工具 ${toolId} 缺少 parameters 对象` };
      if (isReservedToolName(pluginToolName(id, toolId))) return { ok: false, error: `工具名 ${pluginToolName(id, toolId)} 与内置工具冲突` };
      contributes.tools.push({ id: toolId, description: toolDescription, parameters: item.parameters });
    }
    if (contributes.tools.length > 16) return { ok: false, error: "工具数量过多" };
  }

  if (raw.contributes.ui !== undefined) {
    if (!Array.isArray(raw.contributes.ui)) return { ok: false, error: "contributes.ui 必须是数组" };
    if (raw.contributes.ui.length > 0 && !permissions.includes("ui")) {
      return { ok: false, error: "声明界面插件必须包含 ui 权限" };
    }
    const seen = new Set<string>();
    for (const item of raw.contributes.ui) {
      if (!isRecord(item)) return { ok: false, error: "界面定义无效" };
      const uiId = typeof item.id === "string" ? item.id.trim() : "";
      if (!isPluginToolId(uiId)) return { ok: false, error: "界面 id 无效" };
      if (seen.has(uiId)) return { ok: false, error: `界面 id 重复：${uiId}` };
      seen.add(uiId);
      const slot = item.slot;
      if (slot !== "workbench.rail" && slot !== "pet.dock") return { ok: false, error: `未知界面槽位：${String(slot)}` };
      const title = typeof item.title === "string" ? item.title.trim() : "";
      if (!title) return { ok: false, error: `界面 ${uiId} 缺少 title` };
      const uiEntry = typeof item.entry === "string" ? item.entry.trim() : "";
      if (!isRelativePluginPath(uiEntry) || !uiEntry.toLowerCase().endsWith(".html")) {
        return { ok: false, error: `界面 ${uiId} 的 entry 必须是插件目录内 html 相对路径` };
      }
      const icon = typeof item.icon === "string" ? item.icon.trim() : undefined;
      if (icon !== undefined && !isRelativePluginPath(icon)) return { ok: false, error: `界面 ${uiId} 的 icon 路径无效` };
      const clamp = (value: unknown, min: number, max: number): number | undefined => {
        if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
        return Math.min(max, Math.max(min, Math.round(value)));
      };
      contributes.ui.push({
        id: uiId,
        slot,
        title: title.slice(0, 24),
        entry: uiEntry,
        ...(icon ? { icon } : {}),
        ...(clamp(item.width, 240, 640) !== undefined ? { width: clamp(item.width, 240, 640) } : {}),
        ...(clamp(item.height, 200, 720) !== undefined ? { height: clamp(item.height, 200, 720) } : {})
      });
    }
    if (contributes.ui.length > 8) return { ok: false, error: "界面数量过多" };
  }

  if (raw.contributes.events !== undefined) {
    if (!Array.isArray(raw.contributes.events)) return { ok: false, error: "contributes.events 必须是数组" };
    if (raw.contributes.events.length > 0 && !permissions.includes("events")) {
      return { ok: false, error: "声明事件插件必须包含 events 权限" };
    }
    for (const item of raw.contributes.events) {
      if (typeof item !== "string" || !PLUGIN_EVENT_NAMES.includes(item as PluginEventName)) {
        return { ok: false, error: `未知事件：${String(item)}` };
      }
      if (!contributes.events.includes(item as PluginEventName)) contributes.events.push(item as PluginEventName);
    }
    if (contributes.events.length > 0 && !entry) return { ok: false, error: "事件插件必须声明 entry" };
  }

  if (contributes.tools.length === 0 && contributes.ui.length === 0 && contributes.events.length === 0) {
    return { ok: false, error: "contributes 至少需要 tools、ui 或 events 之一" };
  }
  if (contributes.tools.length > 0 && !entry) return { ok: false, error: "工具插件必须声明 entry" };

  const settings: PluginSettingField[] = [];
  if (raw.settings !== undefined) {
    if (!Array.isArray(raw.settings)) return { ok: false, error: "settings 必须是数组" };
    const seenKeys = new Set<string>();
    for (const item of raw.settings) {
      if (!isRecord(item)) return { ok: false, error: "设置项无效" };
      const key = typeof item.key === "string" ? item.key.trim() : "";
      if (!/^[A-Za-z0-9._-]{1,48}$/.test(key)) return { ok: false, error: "设置项 key 无效" };
      if (seenKeys.has(key)) return { ok: false, error: `设置项 key 重复：${key}` };
      seenKeys.add(key);
      const label = typeof item.label === "string" ? item.label.trim() : "";
      if (!label) return { ok: false, error: `设置项 ${key} 缺少 label` };
      const type: PluginSettingFieldType =
        item.type === "password" || item.type === "textarea" || item.type === "text" ? item.type : "text";
      settings.push({
        key,
        label,
        type,
        ...(typeof item.placeholder === "string" ? { placeholder: item.placeholder } : {}),
        ...(typeof item.default === "string" ? { default: item.default } : {}),
        ...(item.required === true ? { required: true } : {}),
        ...(item.secret === true || type === "password" ? { secret: true } : {})
      });
    }
  }

  return {
    ok: true,
    manifest: {
      schemaVersion: 1,
      id,
      name,
      description,
      version,
      ...(author ? { author } : {}),
      ...(hoshi ? { hoshi } : {}),
      ...(entry ? { entry } : {}),
      permissions,
      contributes,
      settings
    }
  };
}

function parseVersion(value: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersion(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

function isValidVersionRange(range: string): boolean {
  return range.split("||").every((group) => {
    const tokens = group.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return false;
    if (tokens.length === 1 && tokens[0] === "*") return true;
    return tokens.every((token) => {
      if (token === "*") return true;
      const match = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(token);
      return Boolean(match && parseVersion(match[2]));
    });
  });
}

export function satisfiesHoshiVersion(range: string | undefined, appVersion: string): boolean {
  if (!range) return true;
  const current = parseVersion(appVersion);
  if (!current) return false;
  return range.split("||").some((group) => {
    const tokens = group.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return false;
    return tokens.every((token) => {
      if (token === "*") return true;
      const match = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(token);
      if (!match) return false;
      const target = parseVersion(match[2]);
      if (!target) return false;
      const op = match[1] ?? "=";
      if (op === ">=") return compareVersion(current, target) >= 0;
      if (op === "<=") return compareVersion(current, target) <= 0;
      if (op === ">") return compareVersion(current, target) > 0;
      if (op === "<") return compareVersion(current, target) < 0;
      if (op === "^") {
        const upper: [number, number, number] =
          target[0] > 0 ? [target[0] + 1, 0, 0] : target[1] > 0 ? [0, target[1] + 1, 0] : [0, 0, target[2] + 1];
        return compareVersion(current, target) >= 0 && compareVersion(current, upper) < 0;
      }
      if (op === "~") {
        return compareVersion(current, target) >= 0 && compareVersion(current, [target[0], target[1] + 1, 0]) < 0;
      }
      return compareVersion(current, target) === 0;
    });
  });
}

function valueMatchesType(value: unknown, type: string): boolean {
  if (type === "string") return typeof value === "string";
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "integer") return typeof value === "number" && Number.isInteger(value);
  if (type === "boolean") return typeof value === "boolean";
  if (type === "array") return Array.isArray(value);
  if (type === "object") return isRecord(value);
  if (type === "null") return value === null;
  return true;
}

/** 只实现模型工具参数常用的 JSON Schema 子集。 */
export function validateToolArgs(schema: Record<string, unknown>, args: unknown): { ok: true } | { ok: false; error: string } {
  if (!isRecord(args)) return { ok: false, error: "参数必须是对象" };
  const required = Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === "string") : [];
  for (const key of required) {
    if (!(key in args)) return { ok: false, error: `缺少参数：${key}` };
  }
  const properties = isRecord(schema.properties) ? schema.properties : {};
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!(key in properties)) return { ok: false, error: `未知参数：${key}` };
    }
  }
  for (const [key, value] of Object.entries(args)) {
    const prop = properties[key];
    if (!isRecord(prop)) continue;
    if (typeof prop.type === "string" && !valueMatchesType(value, prop.type)) {
      return { ok: false, error: `参数 ${key} 类型应为 ${prop.type}` };
    }
    if (Array.isArray(prop.enum) && !prop.enum.includes(value)) {
      return { ok: false, error: `参数 ${key} 不在允许值内` };
    }
    if (prop.type === "object" && isRecord(value) && isRecord(prop.properties)) {
      const nested = validateToolArgs(prop, value);
      if (!nested.ok) return { ok: false, error: `${key}.${nested.error}` };
    }
  }
  return { ok: true };
}
