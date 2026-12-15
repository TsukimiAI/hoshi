import { BrowserWindow, ipcMain, type Session, type WebContents } from "electron";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import { pluginKvGet, pluginKvSet } from "@hoshi/agent";
import { audioTagFromPath, parseAudioTags } from "./audioTags";
import { getMainWindow, listHostApps, openHostAppName, pickHostFiles } from "./hostUtils";
import { serveLocalMedia } from "./mediaFile";
import { getAvatarScale } from "./petWindow";
import {
  appsHomeSize,
  appsTemplateSize,
  clampPanelSize,
  panelBoundsFromPet,
  parsePanelSize,
  petSlotForScale
} from "./pluginPanelLayout";

export const HOST_MUSIC_ID = "hoshi_music";
export const HOST_SCHEDULE_ID = "hoshi_schedule";
export const HOST_TODO_ID = "hoshi_todo";
const MUSIC_FILTERS = [{ name: "音频", extensions: ["mp3", "m4a", "flac", "wav", "aac", "ogg"] }];

type WechatAppApi = {
  getBaseUrl: () => string;
  getToken: () => string;
  sync: (force: boolean) => Promise<unknown>;
};

type BuiltinApp = {
  pluginId: string;
  title: string;
  template: "music" | "schedule" | "todo";
  icon: "music" | "schedule" | "todo";
};

const BUILTIN_APPS: BuiltinApp[] = [
  { pluginId: HOST_MUSIC_ID, title: "音乐", template: "music", icon: "music" },
  { pluginId: HOST_SCHEDULE_ID, title: "日程", template: "schedule", icon: "schedule" },
  { pluginId: HOST_TODO_ID, title: "待办", template: "todo", icon: "todo" }
];

let storageDir = "";
let onHostKvSet: ((pluginId: string, key: string) => void) | null = null;
let wechatAppApi: WechatAppApi | null = null;
let ipcReady = false;
let panelWin: BrowserWindow | null = null;
let panelBoundId = "";
let panelWidth = 0;
let panelHeight = 0;
let mainMoveWin: BrowserWindow | null = null;
let mainMoveFollow: (() => void) | null = null;
const contentsToApp = new WeakMap<WebContents, string>();
const mediaFiles = new Map<string, Set<string>>();
const mediaSessions = new WeakSet<Session>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function realPath(p: string): string {
  try {
    return existsSync(p) ? realpathSync(p) : p;
  } catch {
    return p;
  }
}

function allowMediaPaths(pluginId: string, paths: string[]): void {
  let set = mediaFiles.get(pluginId);
  if (!set) {
    set = new Set();
    mediaFiles.set(pluginId, set);
  }
  for (const p of paths) {
    if (typeof p === "string" && p.trim()) set.add(realPath(p.trim()));
  }
}

function isMediaAllowed(pluginId: string, abs: string): boolean {
  if (!pluginId || !abs || !isAbsolute(abs)) return false;
  return mediaFiles.get(pluginId)?.has(realPath(abs)) ?? false;
}

function parseMediaRequest(url: string): { id: string; abs: string } | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "hoshi-media:" || parsed.hostname !== "plugin") return null;
    const id = parsed.searchParams.get("id") || "";
    const query = parsed.searchParams.get("p");
    if (!id || !query) return null;
    return { id, abs: decodeURIComponent(query) };
  } catch {
    return null;
  }
}

function handleMediaRequest(request: Request): Response | Promise<Response> {
  const parsed = parseMediaRequest(request.url);
  if (!parsed) return new Response("forbidden", { status: 403 });
  const abs = parsed.abs;
  if (!isAbsolute(abs) || abs.includes("\0") || !existsSync(abs) || !statSync(abs).isFile()) {
    return new Response("not found", { status: 404 });
  }
  if (!isMediaAllowed(parsed.id, abs)) return new Response("forbidden", { status: 403 });
  return serveLocalMedia(abs, request);
}

function bindMediaProtocol(ses: Session): void {
  if (mediaSessions.has(ses)) return;
  mediaSessions.add(ses);
  try {
    ses.protocol.handle("hoshi-media", (request) => handleMediaRequest(request));
  } catch {
    /* already registered on this session */
  }
}

function unbindMainMove(): void {
  if (mainMoveWin && mainMoveFollow && !mainMoveWin.isDestroyed()) {
    mainMoveWin.removeListener("move", mainMoveFollow);
    mainMoveWin.removeListener("moved", mainMoveFollow);
  }
  mainMoveWin = null;
  mainMoveFollow = null;
}

function layoutPanel(pw: number, ph: number): void {
  const win = getMainWindow();
  if (!win || win.isDestroyed() || !panelWin || panelWin.isDestroyed()) return;
  const size = clampPanelSize(pw, ph);
  panelWidth = size.width;
  panelHeight = size.height;
  panelWin.setBounds(panelBoundsFromPet(win.getBounds(), size, petSlotForScale(getAvatarScale())), false);
}

function hookMainMove(win: BrowserWindow): void {
  unbindMainMove();
  const follow = (): void => {
    if (panelWin && !panelWin.isDestroyed() && panelWidth > 0 && panelHeight > 0) {
      layoutPanel(panelWidth, panelHeight);
    }
  };
  mainMoveWin = win;
  mainMoveFollow = follow;
  win.on("move", follow);
  win.on("moved", follow);
}

function bindSender(sender: WebContents, pluginId: string): void {
  contentsToApp.set(sender, pluginId);
  panelBoundId = pluginId;
}

function senderAppId(sender: WebContents): string {
  return contentsToApp.get(sender) ?? "";
}

function notifyAppsChanged(): void {
  if (panelWin && !panelWin.isDestroyed()) {
    panelWin.webContents.send("hoshi:apps-changed", { removedId: "" });
  }
}

export function notifyPluginKv(pluginId: string, key: string, value: string): void {
  if (!panelWin || panelWin.isDestroyed()) return;
  if (senderAppId(panelWin.webContents) !== pluginId) return;
  panelWin.webContents.send("hoshi:plugin-kv-change", { key, value });
}

export function closeAppBox(): void {
  unbindMainMove();
  const dying = panelWin;
  panelWin = null;
  panelBoundId = "";
  panelWidth = 0;
  panelHeight = 0;
  if (dying && !dying.isDestroyed()) dying.destroy();
}

function ensureIpc(): void {
  if (ipcReady) return;
  ipcReady = true;
  ipcMain.on("hoshi:plugin-close", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (panelWin && win === panelWin) closeAppBox();
  });
  ipcMain.on("hoshi:plugin-id", (event) => {
    event.returnValue = senderAppId(event.sender);
  });
  ipcMain.handle("hoshi:plugin-kv-get", (event, key: unknown) => {
    const id = senderAppId(event.sender);
    if (!id || !storageDir) throw new Error("forbidden");
    return pluginKvGet(storageDir, id, String(key ?? ""));
  });
  ipcMain.handle("hoshi:plugin-kv-set", (event, key: unknown, value: unknown) => {
    const id = senderAppId(event.sender);
    if (!id || !storageDir) throw new Error("forbidden");
    const keyText = String(key ?? "");
    pluginKvSet(storageDir, id, keyText, value);
    notifyPluginKv(id, keyText, typeof value === "string" ? value : JSON.stringify(value ?? ""));
    onHostKvSet?.(id, keyText);
  });
  ipcMain.handle("hoshi:plugin-slots", (event) => {
    const id = senderAppId(event.sender);
    if (!id) throw new Error("forbidden");
    if (id === HOST_MUSIC_ID) return { title: "音乐", multiple: true, filters: MUSIC_FILTERS };
    return { title: id, multiple: true, filters: [] as { name: string; extensions: string[] }[] };
  });
  ipcMain.handle("hoshi:plugin-layout", () => ({ nodes: [] }));
  ipcMain.handle("hoshi:plugin-theme", () => null);
  ipcMain.handle("hoshi:plugin-pick", async (event, opts: unknown) => {
    const id = senderAppId(event.sender);
    if (!id) throw new Error("forbidden");
    if (id !== HOST_MUSIC_ID) throw new Error("ctx 禁止 pick");
    const rec = isRecord(opts) ? opts : {};
    const filters = Array.isArray(rec.filters)
      ? rec.filters.flatMap((item) => {
          if (!isRecord(item) || typeof item.name !== "string" || !Array.isArray(item.extensions)) return [];
          return [{ name: item.name, extensions: item.extensions.map((ext) => String(ext)) }];
        })
      : undefined;
    const paths = await pickHostFiles(
      { multiple: rec.multiple !== false, directories: rec.directories === true, filters },
      BrowserWindow.fromWebContents(event.sender) ?? getMainWindow()
    );
    allowMediaPaths(id, paths);
    return paths;
  });
  ipcMain.handle("hoshi:plugin-panel-size", (event, payload: unknown) => {
    if (!panelWin || event.sender !== panelWin.webContents) throw new Error("forbidden");
    const size = parsePanelSize(payload);
    layoutPanel(size.width, size.height);
  });
  ipcMain.handle("hoshi:apps-set-size", (event, payload: unknown) => {
    if (!panelWin || event.sender !== panelWin.webContents) throw new Error("forbidden");
    const size = parsePanelSize(payload);
    layoutPanel(size.width, size.height);
  });
  ipcMain.handle("hoshi:list-plugin-apps", (event) => {
    if (!panelWin || event.sender !== panelWin.webContents) throw new Error("forbidden");
    return { apps: BUILTIN_APPS, size: appsHomeSize(BUILTIN_APPS.length) };
  });
  ipcMain.handle("hoshi:plugin-activate", (event, pluginId: unknown) => {
    if (!panelWin || event.sender !== panelWin.webContents) throw new Error("forbidden");
    const id = String(pluginId ?? "");
    const app = BUILTIN_APPS.find((item) => item.pluginId === id);
    if (!app) throw new Error("面板不存在");
    bindSender(event.sender, id);
    return { pluginId: id, template: app.template, size: appsTemplateSize(app.template) };
  });
  ipcMain.handle("hoshi:music-probe", (event, paths: unknown) => {
    const id = senderAppId(event.sender);
    if (id !== HOST_MUSIC_ID) throw new Error("forbidden");
    const list = Array.isArray(paths) ? paths.map((item) => String(item ?? "")) : [];
    const out = [];
    for (const file of list) {
      if (!file || !isAbsolute(file) || !existsSync(file)) continue;
      try {
        if (!statSync(file).isFile()) continue;
        allowMediaPaths(id, [file]);
        const buf = readFileSync(file);
        const slice = buf.length > 4_000_000 ? buf.subarray(0, 4_000_000) : buf;
        out.push(parseAudioTags(file, slice));
      } catch {
        out.push(audioTagFromPath(file));
      }
    }
    return out;
  });
  ipcMain.handle("hoshi:plugin-run", () => {
    throw new Error("forbidden");
  });
  ipcMain.handle("hoshi:plugin-open-external", (_event, target: unknown) => {
    return openHostAppName(String(target ?? ""));
  });
  ipcMain.handle("hoshi:plugin-list-apps", () => listHostApps());
  ipcMain.handle("hoshi:plugin-clipboard-read", () => {
    throw new Error("forbidden");
  });
  ipcMain.handle("hoshi:plugin-clipboard-write", () => {
    throw new Error("forbidden");
  });
  ipcMain.handle("hoshi:plugin-shortcut-on", () => {
    throw new Error("forbidden");
  });
  ipcMain.handle("hoshi:plugin-shortcut-off", () => {
    throw new Error("forbidden");
  });
  ipcMain.handle("hoshi:wechat-app-request", async (event, path: unknown, init: unknown) => {
    if (!wechatAppApi || senderAppId(event.sender) !== HOST_TODO_ID) throw new Error("forbidden");
    const route = String(path ?? "");
    if (!route.startsWith("/v1/wechat/")) throw new Error("forbidden");
    const opts = isRecord(init) ? init : {};
    const method = opts.method === "POST" ? "POST" : "GET";
    const body = isRecord(opts.body) ? opts.body : {};
    if (route === "/v1/wechat/sync" && method === "POST") {
      return wechatAppApi.sync(body.force === true);
    }
    const baseUrl = wechatAppApi.getBaseUrl();
    if (!baseUrl) throw new Error("agent 未就绪");
    const response = await fetch(`${baseUrl}${route}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${wechatAppApi.getToken()}`
      }
    });
    return (await response.json()) as unknown;
  });
}

export function configurePluginApps(input: {
  storageDir: string;
  onHostKvSet?: (pluginId: string, key: string) => void;
}): void {
  storageDir = input.storageDir;
  onHostKvSet = input.onHostKvSet ?? null;
  ensureIpc();
}

export function configureWechatAppApi(api: WechatAppApi): void {
  wechatAppApi = api;
  ensureIpc();
}

function appsEntry(): string {
  return join(__dirname, "../resources/plugin-chrome/apps.html");
}

export function openAppBox(): void {
  ensureIpc();
  const entry = appsEntry();
  if (extname(entry).toLowerCase() !== ".html" || !existsSync(entry) || !statSync(entry).isFile()) {
    throw new Error("入口无效");
  }
  const win = getMainWindow();
  if (!win || win.isDestroyed()) throw new Error("窗口不存在");
  const size = appsHomeSize(BUILTIN_APPS.length);
  if (panelWin && !panelWin.isDestroyed()) {
    notifyAppsChanged();
    panelWin.show();
    panelWin.focus();
    layoutPanel(panelWidth || size.width, panelHeight || size.height);
    return;
  }
  closeAppBox();
  panelWidth = size.width;
  panelHeight = size.height;
  hookMainMove(win);
  const view = new BrowserWindow({
    ...panelBoundsFromPet(win.getBounds(), size, petSlotForScale(getAvatarScale())),
    frame: false,
    transparent: true,
    hasShadow: false,
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, "../preload/pluginView.js"),
      partition: "persist:hoshi-apps",
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      autoplayPolicy: "no-user-gesture-required"
    }
  });
  panelWin = view;
  view.setAlwaysOnTop(true);
  view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  view.webContents.on("will-navigate", (event, url) => {
    if (url !== view.webContents.getURL()) event.preventDefault();
  });
  view.on("closed", () => {
    if (panelWin === view) {
      unbindMainMove();
      panelWin = null;
      panelBoundId = "";
      panelWidth = 0;
      panelHeight = 0;
    }
  });
  layoutPanel(size.width, size.height);
  bindMediaProtocol(view.webContents.session);
  view.webContents.setAudioMuted(false);
  void view.webContents.loadFile(entry).then(() => {
    if (!view.isDestroyed()) view.show();
  });
}
