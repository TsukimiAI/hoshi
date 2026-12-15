import { BrowserWindow, clipboard, dialog, ipcMain, screen, shell, type WebContents } from "electron";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import {
  detectWechatDbDirs,
  diagnoseWechat,
  fixWechatKeyOwner,
  initWechatCli,
  initWechatCliElevated,
  installWechatCli,
  probeWechatCli,
  parseMcpServer,
  probeMcpServer,
  removeMcpServer,
  setMcpServerEnabled,
  upsertMcpServer,
  type McpServerConfig,
  type PersonaConfig
} from "@hoshi/agent";
import {
  AVATAR_SCALE_MAX,
  AVATAR_SCALE_MIN,
  DEFAULT_LIVE2D_AUTO,
  PET_SCREEN,
  petScreenIntervalMs,
  mergeVoice,
  resolveCharacterAvatar,
  resolveHoshiSettings,
  resolveWakeKeyword,
  type CharacterProfile,
  type HoshiSettings,
  type Live2dAutoToggles,
  type Live2dManifestResult
} from "@hoshi/shared";
import { buildLive2dManifest } from "./live2d/manifest";
import type { CharacterStore } from "./characters";
import {
  deleteWhisperModelFiles,
  downloadWhisperModel,
  resolveWhisperVoice,
  whisperCacheState
} from "./whisperAssets";
import {
  deleteWakeModels,
  downloadWakeModels,
  isDownloadingWakeModels,
  wakeModelsState
} from "./wakeModels";
import type { WakeService } from "./wake/service";
import type { VadService } from "./vad/vad";
import { readWechatTodoMeta } from "./wechatTodoSync";
import { saveHoshiSettings } from "./settingsStore";
import {
  clampPetFrame,
  clampPetWindowSize,
  petWorkArea,
  scalePetWindow,
  setPetClamp
} from "./petWindow";
import {
  listWallpaperHistory,
  readWallpaperDataUrl,
  removeWallpaper,
  useWallpaperHistory,
  writeWallpaper
} from "./wallpaper";
import { parseDocx } from "./docxParser";
import {
  closePluginRuntime,
  listPluginFanActions,
  openAppBox,
  openPluginWindow,
  pluginSpriteFile
} from "./pluginContrib";
import { augmentedPath } from "./envPath";
import { setRemindToastContentProtection } from "./remindToast";
import { capturePetScreen, reviveTransparentPetWindow, setPetScreenExcluded } from "./screenCapture";
import { notePetDrag, petDragBlocksCapture } from "./petDrag";
import {
  createSandboxPlugin,
  uninstallPlugin,
  listSandboxPluginEntries,
  listLivePlugins,
  readSandboxPluginForm,
  patchSandboxPluginForm,
  publishSandboxPlugin,
  writeSandboxAsset,
  writeThemePack,
  readThemePack,
  readLiveThemePack,
  themeSoundDataUrl,
  writeLayout,
  readLayout,
  sandboxAssetDataUrl,
  liveAssetDataUrl,
  exclusiveThemeEnabled,
  resolveActiveTheme,
  type SandboxPluginKind
} from "./workbenchSandbox";

const NOTICE_NOISE_USERNAMES = new Set(["brandsessionholder", "brandservicesessionholder", "newsapp", "filehelper"]);
const NOTICE_NOISE_CHATS = new Set(["公众号", "订阅号", "服务通知", "微信团队", "文件传输助手"]);

function parseSandboxKind(value: unknown): SandboxPluginKind {
  return value === "mcp" || value === "panel" || value === "launcher" || value === "theme" ? value : "theme";
}

/** GPT-SoVITS 的 api_v2 没有根路由，探测 /docs 与 /tts 才知道服务是否真的在。 */
async function probeGsv(baseUrl: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  let parsed: URL;
  try {
    parsed = new URL(String(baseUrl ?? "").trim());
  } catch {
    return { ok: false, error: "地址无效" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "地址无效" };
  }
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    return { ok: false, error: "仅允许本机地址" };
  }
  const base = parsed.toString().replace(/\/$/, "");
  let status = 0;
  for (const path of ["/docs", "/tts"]) {
    const res = await fetch(`${base}${path}`, {
      method: "GET",
      signal: AbortSignal.timeout(4000)
    }).catch(() => null);
    if (!res) {
      continue;
    }
    status = res.status;
    if (res.status !== 404) {
      return { ok: true };
    }
  }
  return { ok: false, error: `HTTP ${status || 0}` };
}

export interface IpcDeps {
  getSettings: () => HoshiSettings;
  setSettings: (next: HoshiSettings) => void;
  getMainWindow: () => BrowserWindow | null;
  getSettingsWindow: () => BrowserWindow | null;
  getWorkbenchWindow: () => BrowserWindow | null;
  userDataDir: string;
  pluginsDir: string;
  sandboxDir: string;
  pluginStorageDir: string;
  mcpPath: string;
  databasePath: string;
  getAgentBaseUrl: () => string;
  getAuthToken: () => string;
  persona?: PersonaConfig;
  getPersona: () => PersonaConfig;
  characters: CharacterStore;
  getActiveCharacter: () => CharacterProfile;
  applyCharacter: (profile: CharacterProfile) => void;
  activateCharacter: (id: string) => Promise<CharacterProfile>;
  pushSettings: () => void;
  applySettings: (settings: HoshiSettings) => void;
  openSettingsWindow: () => Promise<void>;
  openWorkbenchWindow: () => Promise<void>;
  getThemePreview: () => { bg: string; font: string; dialog: string; menu: string } | null;
  setThemePreview: (next: { bg: string; font: string; dialog: string; menu: string } | null) => void;
  pushThemePreview: () => void;
  listMcpServers: () => Promise<Array<{ name: string; enabled?: boolean; connected?: boolean }>>;
  reloadMcp: () => Promise<unknown>;
  wake: WakeService;
  vad: VadService;
}

export function registerMainIpc(deps: IpcDeps): void {
  ipcMain.handle("hoshi:preview-theme", (_event, tokens: unknown) => {
    const rec = tokens && typeof tokens === "object" ? (tokens as Record<string, unknown>) : null;
    deps.setThemePreview(
      rec
        ? {
            bg: typeof rec.bg === "string" ? rec.bg : "",
            font: typeof rec.font === "string" ? rec.font : "",
            dialog: typeof rec.dialog === "string" ? rec.dialog : "",
            menu: typeof rec.menu === "string" ? rec.menu : ""
          }
        : null
    );
    deps.pushThemePreview();
    return { ok: true as const };
  });
  ipcMain.handle("hoshi:pet-screen-limits", () => ({
    intervalMs: petScreenIntervalMs(),
    cooldownMs: PET_SCREEN.cooldownMs
  }));

  ipcMain.handle("hoshi:get-config", () => {
    const character = deps.getActiveCharacter();
    const persona = deps.getPersona();
    return {
      agentBaseUrl: deps.getAgentBaseUrl(),
      agentToken: deps.getAuthToken(),
      defaultEmotion: persona.defaultEmotion,
      thinkingEmotion: persona.thinkingEmotion,
      characterId: character.id,
      charName: character.name,
      userTitle: character.userTitle,
      avatar: character.avatar,
      wakeKeyword: resolveWakeKeyword(character.wakeKeyword, deps.getSettings().wake.defaultKeyword),
      presentation: deps.getSettings().presentation
    };
  });

  ipcMain.handle("hoshi:characters", () => deps.characters.summaries());

  ipcMain.handle("hoshi:character-get", (_event, id: unknown) => {
    const profile = deps.characters.read(String(id ?? ""));
    return profile ? { ok: true as const, character: profile } : { ok: false as const, error: "角色不存在" };
  });

  ipcMain.handle("hoshi:character-update", (_event, id: unknown, patch: unknown) => {
    try {
      const targetId = String(id ?? "");
      const current = deps.characters.read(targetId);
      if (!current) {
        return { ok: false as const, error: "角色不存在" };
      }
      const input = patch && typeof patch === "object" ? (patch as Partial<CharacterProfile>) : {};
      const next = deps.characters.update(targetId, input);
      if (next.id === deps.getActiveCharacter().id) {
        deps.applyCharacter(next);
      }
      return { ok: true as const, character: next };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "保存失败" };
    }
  });

  ipcMain.handle("hoshi:character-activate", async (_event, id: unknown) => {
    try {
      const profile = await deps.activateCharacter(String(id ?? ""));
      return { ok: true as const, character: profile };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "切换失败" };
    }
  });

  ipcMain.handle("hoshi:character-emotions", (_event, id: unknown) => {
    const profile = deps.characters.read(String(id ?? ""));
    return profile ? deps.characters.availableEmotions(profile) : [];
  });

  ipcMain.handle("hoshi:character-create", (_event, name: unknown) => {
    try {
      return { ok: true as const, character: deps.characters.create(String(name ?? "")) };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "新建失败" };
    }
  });

  ipcMain.handle("hoshi:character-duplicate", (_event, id: unknown) => {
    try {
      return { ok: true as const, character: deps.characters.duplicate(String(id ?? "")) };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "复制失败" };
    }
  });

  ipcMain.handle("hoshi:character-stats", async (_event, id: unknown) => deps.characters.stats(String(id ?? "")));

  ipcMain.handle("hoshi:character-remove", async (_event, id: unknown) => {
    try {
      const removing = String(id ?? "");
      const wasActive = deps.getActiveCharacter().id === removing;
      const stats = await deps.characters.remove(removing);
      // remove() 会把 active.json 写回内置角色，读 active 永远是存在的，
      // 所以只能靠删除前的判断决定要不要让运行期也切走。
      if (wasActive) {
        await deps.activateCharacter(deps.characters.activeId());
      }
      return { ok: true as const, stats };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "删除失败" };
    }
  });

  ipcMain.handle("hoshi:character-import-sprite", async () => {
    const parent = deps.getSettingsWindow() ?? deps.getMainWindow();
    const picked =
      parent && !parent.isDestroyed()
        ? await dialog.showOpenDialog(parent, { properties: ["openDirectory"] })
        : await dialog.showOpenDialog({ properties: ["openDirectory"] });
    const dir = picked.canceled ? "" : picked.filePaths[0] ?? "";
    if (!dir) {
      return { ok: false as const };
    }
    try {
      const result = deps.characters.importSpritePack(dir);
      return { ok: true as const, ...result };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "导入失败" };
    }
  });

  ipcMain.handle("hoshi:character-import-live2d", async () => {
    const parent = deps.getSettingsWindow() ?? deps.getMainWindow();
    const picked =
      parent && !parent.isDestroyed()
        ? await dialog.showOpenDialog(parent, { properties: ["openDirectory"] })
        : await dialog.showOpenDialog({ properties: ["openDirectory"] });
    const dir = picked.canceled ? "" : picked.filePaths[0] ?? "";
    if (!dir) {
      return { ok: false as const };
    }
    try {
      return { ok: true as const, pending: deps.characters.ensureLive2d(dir) };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "模型读取失败" };
    }
  });

  ipcMain.handle("hoshi:character-export-file", async (_event, id: unknown) => {
    const profile = deps.characters.read(String(id ?? ""));
    if (!profile) {
      return { ok: false as const, error: "角色不存在" };
    }
    const parent = deps.getSettingsWindow() ?? deps.getMainWindow();
    const picked =
      parent && !parent.isDestroyed()
        ? await dialog.showSaveDialog(parent, { defaultPath: `${profile.id}.hoshi-character.json`, filters: [{ name: "角色配置", extensions: ["json"] }] })
        : await dialog.showSaveDialog({ defaultPath: `${profile.id}.hoshi-character.json` });
    if (picked.canceled || !picked.filePath) {
      return { ok: false as const };
    }
    deps.characters.exportTo(profile.id, picked.filePath);
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:character-import-file", async () => {
    const parent = deps.getSettingsWindow() ?? deps.getMainWindow();
    const picked =
      parent && !parent.isDestroyed()
        ? await dialog.showOpenDialog(parent, { properties: ["openFile"], filters: [{ name: "角色配置", extensions: ["json"] }] })
        : await dialog.showOpenDialog({ properties: ["openFile"], filters: [{ name: "角色配置", extensions: ["json"] }] });
    const file = picked.canceled ? "" : picked.filePaths[0] ?? "";
    if (!file) {
      return { ok: false as const };
    }
    try {
      return { ok: true as const, character: deps.characters.importFrom(file) };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "导入失败" };
    }
  });

  ipcMain.handle("hoshi:get-settings", () => deps.getSettings());

  ipcMain.handle("hoshi:get-wallpaper", () => readWallpaperDataUrl(deps.userDataDir));

  const updateActiveCharacter = (patch: Partial<CharacterProfile>): CharacterProfile => {
    const next = deps.characters.update(deps.getActiveCharacter().id, patch);
    deps.applyCharacter(next);
    return next;
  };

  const setWallpaperEnabled = (wallpaper: boolean): void => {
    deps.setSettings({
      ...deps.getSettings(),
      appearance: { ...deps.getSettings().appearance, wallpaper }
    });
    saveHoshiSettings(deps.userDataDir, deps.getSettings());
    deps.pushSettings();
  };

  ipcMain.handle("hoshi:set-wallpaper", (_event, dataUrl: unknown) => {
    if (typeof dataUrl !== "string") {
      throw new Error("壁纸格式无效");
    }
    writeWallpaper(deps.userDataDir, dataUrl);
    setWallpaperEnabled(true);
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:get-wallpaper-history", () => listWallpaperHistory(deps.userDataDir));

  ipcMain.handle("hoshi:use-wallpaper-history", (_event, id: unknown) => {
    useWallpaperHistory(deps.userDataDir, typeof id === "string" ? id : "");
    setWallpaperEnabled(true);
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:set-avatar", (_event, mode: unknown) => {
    const avatar = mode === "live2d" ? "live2d" : "sprite";
    updateActiveCharacter({ avatar });
    return deps.getSettings().appearance;
  });

  ipcMain.handle("hoshi:pick-live2d-dir", async () => {
    const parent = deps.getSettingsWindow() ?? deps.getMainWindow();
    const picked =
      parent && !parent.isDestroyed()
        ? await dialog.showOpenDialog(parent, { properties: ["openDirectory"] })
        : await dialog.showOpenDialog({ properties: ["openDirectory"] });
    const dir = picked.canceled ? "" : picked.filePaths[0] ?? "";
    if (!dir) {
      return { ok: false as const };
    }
    const pending = deps.characters.ensureLive2d(dir);
    if (pending.ownerId && pending.ownerId !== deps.getActiveCharacter().id) {
      return { ok: false as const, error: "该模型已属于其它角色" };
    }
    updateActiveCharacter({
      assets: { ...deps.getActiveCharacter().assets, live2d: pending },
      avatar: "live2d"
    });
    return { ok: true as const, dir: pending.dir };
  });

  ipcMain.handle("hoshi:use-live2d-dir", (_event, dir: unknown) => {
    if (typeof dir !== "string") {
      return { ok: false as const };
    }
    const next = dir.trim();
    if (!next || !existsSync(next)) {
      return { ok: false as const };
    }
    const owner = deps.characters.findByLive2d(next);
    if (owner && owner.id !== deps.getActiveCharacter().id) {
      return { ok: false as const, error: "该模型已属于其它角色" };
    }
    const live2d = deps.characters.ensureLive2d(next);
    updateActiveCharacter({
      assets: { ...deps.getActiveCharacter().assets, live2d },
      avatar: "live2d"
    });
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:remove-live2d-dir", (_event, dir: unknown) => {
    if (typeof dir !== "string") {
      return { ok: false as const };
    }
    const active = deps.getActiveCharacter();
    if (active.assets.live2d?.dir === resolve(dir.trim())) {
      updateActiveCharacter({ assets: { ...active.assets, live2d: null } });
    }
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:set-avatar-scale", (_event, value: unknown) => {
    const n = typeof value === "number" ? value : Number(value);
    const avatarScale = Number.isFinite(n)
      ? Math.min(AVATAR_SCALE_MAX, Math.max(AVATAR_SCALE_MIN, Math.round(n * 100) / 100))
      : deps.getActiveCharacter().avatarScale;
    updateActiveCharacter({ avatarScale });
    scalePetWindow(deps.getMainWindow(), avatarScale);
    return deps.getSettings().appearance;
  });

  ipcMain.handle("hoshi:play-live2d-preset", (_event, kind: unknown, name: unknown) => {
    if (
      (kind !== "face" && kind !== "pose" && kind !== "motion") ||
      typeof name !== "string" ||
      !name.trim()
    ) {
      return { ok: false as const };
    }
    const win = deps.getMainWindow();
    if (!win || win.isDestroyed()) {
      return { ok: false as const };
    }
    win.webContents.send("hoshi:live2d-preset", kind, name.trim());
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:set-live2d-appearance", (_event, dir: unknown, names: unknown) => {
    if (typeof dir !== "string" || !dir.trim() || !Array.isArray(names)) {
      return { ok: false as const };
    }
    const key = dir.trim();
    const list: string[] = [];
    for (const item of names) {
      if (typeof item === "string" && item.trim() && !list.includes(item.trim())) {
        list.push(item.trim());
      }
    }
    const active = deps.getActiveCharacter();
    if (active.assets.live2d?.dir !== resolve(key)) {
      return { ok: false as const };
    }
    updateActiveCharacter({ live2dAppearance: list });
    return { ok: true as const, appearance: deps.getSettings().appearance };
  });

  ipcMain.handle("hoshi:set-live2d-framing", (_event, value: unknown) => {
    if (value !== "auto" && value !== "full" && value !== "half") {
      return { ok: false as const };
    }
    updateActiveCharacter({ live2dFraming: value });
    return { ok: true as const, appearance: deps.getSettings().appearance };
  });

  ipcMain.handle("hoshi:set-live2d-auto", (_event, dir: unknown, toggles: unknown) => {
    if (typeof dir !== "string" || !dir.trim() || typeof toggles !== "object" || toggles === null) {
      return { ok: false as const };
    }
    const input = toggles as Record<string, unknown>;
    const next: Live2dAutoToggles = { ...DEFAULT_LIVE2D_AUTO };
    for (const field of Object.keys(DEFAULT_LIVE2D_AUTO) as Array<keyof Live2dAutoToggles>) {
      if (typeof input[field] === "boolean") {
        next[field] = input[field];
      }
    }
    const settings = deps.getSettings();
    const live2dAuto = { ...settings.appearance.live2dAuto, [dir.trim()]: next };
    // 同时写回角色档案：否则下一次 applyCharacter 会拿旧快照把开关回滚。
    const active = deps.getActiveCharacter();
    if (active.assets.live2d?.dir === resolve(dir.trim())) {
      deps.applyCharacter(deps.characters.update(active.id, { live2dAuto: next }));
    }
    deps.setSettings({
      ...settings,
      appearance: { ...settings.appearance, live2dAuto }
    });
    saveHoshiSettings(deps.userDataDir, deps.getSettings());
    deps.pushSettings();
    return { ok: true as const, appearance: deps.getSettings().appearance };
  });

  ipcMain.handle("hoshi:cursor-point", (event) => {
    const cursor = screen.getCursorScreenPoint();
    const win = BrowserWindow.fromWebContents(event.sender);
    const bounds = win && !win.isDestroyed() ? win.getContentBounds() : { x: 0, y: 0 };
    return { x: cursor.x - bounds.x, y: cursor.y - bounds.y };
  });

  ipcMain.handle("hoshi:clear-live2d-dir", () => {
    const active = deps.getActiveCharacter();
    updateActiveCharacter({ assets: { ...active.assets, live2d: null } });
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:set-live2d-mode", (_event, mode: unknown) => {
    const live2dMode = mode === "emotion" || mode === "vts" ? mode : "auto";
    updateActiveCharacter({ live2dMode });
    return deps.getSettings().appearance;
  });

  ipcMain.handle("hoshi:live2d-manifest", (_event, requestedDir?: unknown): Live2dManifestResult => {
    const settings = deps.getSettings();
    const activeDir = deps.getActiveCharacter().assets.live2d?.dir ?? "";
    const requested = typeof requestedDir === "string" ? resolve(requestedDir.trim()) : "";
    const dir =
      requested && requested === activeDir
        ? requested
        : settings.appearance.live2dLibrary.find((item) => item.trim() === activeDir) ?? activeDir;
    if (!dir.trim()) {
      return { ok: false, error: "未选择模型目录" };
    }
    try {
      return { ok: true, manifest: buildLive2dManifest(dir, settings.appearance.live2dMode) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "模型读取失败" };
    }
  });

  ipcMain.handle("hoshi:clear-wallpaper", () => {
    removeWallpaper(deps.userDataDir);
    deps.setSettings({
      ...deps.getSettings(),
      appearance: { ...deps.getSettings().appearance, wallpaper: false }
    });
    saveHoshiSettings(deps.userDataDir, deps.getSettings());
    deps.pushSettings();
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:save-settings", (_event, next: unknown) => {
    const appearance = deps.getSettings().appearance;
    const screenEnabled = deps.getSettings().screen.enabled;
    const wasEnabled = new Set(deps.getSettings().plugins.enabled);
    // 旧版设置页可能不带新加的分段；缺的段沿用当前值，别把开关悄悄重置回默认。
    const base = deps.getSettings() as unknown as Record<string, unknown>;
    const patch = next && typeof next === "object" ? (next as Record<string, unknown>) : {};
    deps.setSettings(resolveHoshiSettings({ ...base, ...patch }));
    deps.getSettings().appearance = appearance;
    deps.getSettings().plugins.enabled = exclusiveThemeEnabled(deps.pluginsDir, deps.getSettings().plugins.enabled);
    for (const id of wasEnabled) {
      if (!deps.getSettings().plugins.enabled.includes(id)) {
        closePluginRuntime(id);
      }
    }
    if (deps.getSettings().screen.enabled !== screenEnabled) {
      console.info(
        JSON.stringify({ src: "hoshi.screen", phase: "settings", enabled: deps.getSettings().screen.enabled })
      );
    }
    saveHoshiSettings(deps.userDataDir, deps.getSettings());
    applyPetScreenExclusion(deps.getSettings().screen.enabled);
    deps.applySettings({ ...deps.getSettings(), voice: resolveWhisperVoice(deps.getSettings().voice) });
    deps.applyCharacter(deps.getActiveCharacter());
    deps.pushSettings();
    return deps.getSettings();
  });

  ipcMain.handle("hoshi:wechat-probe", async (_event, cliPath: unknown) =>
    probeWechatCli(String(cliPath ?? ""), augmentedPath())
  );

  ipcMain.handle("hoshi:wechat-sync-status", () => readWechatTodoMeta());

  ipcMain.handle("hoshi:wechat-chat-list", async (_event, rawLimit?: unknown) => {
    const limit = Math.min(Math.max(Number(rawLimit) || 60, 20), 500);
    try {
      const baseUrl = deps.getAgentBaseUrl();
      if (!baseUrl) return [];
      const res = await fetch(`${baseUrl}/v1/wechat/sessions?limit=${limit}`, {
        headers: { Authorization: `Bearer ${deps.getAuthToken()}` },
        signal: AbortSignal.timeout(20_000)
      });
      const payload = (await res.json()) as { ok?: boolean; data?: unknown };
      if (!payload.ok || !Array.isArray(payload.data)) {
        return [];
      }
      return payload.data.flatMap((item) => {
        if (!item || typeof item !== "object") {
          return [];
        }
        const row = item as Record<string, unknown>;
        const chat = typeof row.chat === "string" ? row.chat : "";
        if (!chat) {
          return [];
        }
        const username = typeof row.username === "string" ? row.username : chat;
        // 公众号、服务通知之类没法当“提醒对象”，不列出来。
        if (
          NOTICE_NOISE_USERNAMES.has(username) ||
          username.startsWith("gh_") ||
          username.endsWith("@qy_g") ||
          NOTICE_NOISE_CHATS.has(chat.trim())
        ) {
          return [];
        }
        return [
          {
            chat,
            username,
            isGroup: row.is_group === true,
            unread: Number(row.unread) || 0
          }
        ];
      });
    } catch {
      return [];
    }
  });

  ipcMain.handle("hoshi:wechat-install", async () => installWechatCli(augmentedPath()));

  ipcMain.handle("hoshi:wechat-init", async (_event, payload: unknown) => {
    const rec = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    return initWechatCli(String(rec.cliPath ?? ""), String(rec.dbDir ?? ""), augmentedPath());
  });

  ipcMain.handle("hoshi:wechat-init-admin", async (_event, payload: unknown) => {
    const rec = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    return initWechatCliElevated(String(rec.cliPath ?? ""), String(rec.dbDir ?? ""), augmentedPath());
  });

  ipcMain.handle("hoshi:wechat-detect-dbdir", () => detectWechatDbDirs());

  ipcMain.handle("hoshi:wechat-diagnose", async (_event, payload: unknown) => {
    const rec = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    return diagnoseWechat(
      String(rec.cliPath ?? ""),
      String(rec.dbDir ?? ""),
      augmentedPath(),
      rec.deep === true
    );
  });

  ipcMain.handle("hoshi:wechat-fix-owner", () => fixWechatKeyOwner());

  ipcMain.handle("hoshi:wechat-save-dbdir", (_event, dbDir: unknown) => {
    const value = String(dbDir ?? "").trim();
    deps.setSettings({ ...deps.getSettings(), wechat: { ...deps.getSettings().wechat, dbDir: value } });
    saveHoshiSettings(deps.userDataDir, deps.getSettings());
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:wechat-open-app", async () => {
    if (process.platform === "darwin") {
      await shell.openPath("/Applications/WeChat.app");
      return { ok: true as const };
    }
    return { ok: false as const };
  });

  ipcMain.handle("hoshi:clipboard-write", (_event, text: unknown) => {
    clipboard.writeText(String(text ?? ""));
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:wechat-pick-dbdir", async () => {
    const parent = deps.getSettingsWindow();
    const picked = parent
      ? await dialog.showOpenDialog(parent, { properties: ["openDirectory"] })
      : await dialog.showOpenDialog({ properties: ["openDirectory"] });
    return picked.canceled ? "" : (picked.filePaths[0] ?? "");
  });

  ipcMain.handle("hoshi:open-wechat-workdir", async (_event, workdir: unknown) => {
    const dir = String(workdir ?? "").trim();
    if (dir) {
      mkdirSync(dir, { recursive: true });
      await shell.openPath(dir);
      return { ok: true as const };
    }
    return { ok: false as const };
  });

  ipcMain.handle("hoshi:test-gsv", async (_event, baseUrl: unknown) => {
    const result = await probeGsv(baseUrl);
    if (!result.ok) {
      throw new Error(result.error);
    }
    return { ok: true as const };
  });

  /** 角色页的「测试本地语音」：先确认本角色合出来的声线是不是本地，再校验文件与 GSV 服务。 */
  ipcMain.handle("hoshi:test-character-voice", async (_event, id: unknown) => {
    const profile = deps.characters.read(String(id ?? ""));
    if (!profile) {
      throw new Error("角色不存在");
    }
    const global = deps.getSettings().voice;
    const merged = mergeVoice(global, profile.voice);
    if (merged.ttsBackend !== "gpt-sovits") {
      throw new Error("这个角色继承的是百炼 CosyVoice，本地声线不会启用");
    }
    const ref = merged.gsvRefAudioPath.trim();
    if (!ref) {
      throw new Error("还没填参考音频");
    }
    if (!existsSync(ref)) {
      throw new Error("参考音频文件不存在");
    }
    if (!merged.gsvPromptText.trim()) {
      throw new Error("还没填参考文本");
    }
    for (const [label, file] of [
      ["GPT 权重", merged.gsvGptWeights],
      ["SoVITS 权重", merged.gsvSovitsWeights]
    ] as const) {
      const target = file.trim();
      if (target && !existsSync(target)) {
        throw new Error(`${label}文件不存在`);
      }
    }
    const check = await probeGsv(global.gsvBaseUrl);
    if (!check.ok) {
      throw new Error(`GPT-SoVITS 服务不可用：${check.error}`);
    }
    return { ok: true as const };
  });

  let whisperAbort: AbortController | null = null;
  let whisperSender: WebContents | null = null;
  let whisperProgress = { loaded: 0, total: 0 };
  let whisperSettle = Promise.resolve();
  let settleWhisper = (): void => undefined;

  const publishWhisperProgress = (loaded: number, total: number): void => {
    whisperProgress = { loaded, total };
    if (whisperSender && !whisperSender.isDestroyed()) {
      whisperSender.send("hoshi:whisper-download-progress", { loaded, total });
    }
  };

  ipcMain.handle("hoshi:whisper-model-status", (event) => {
    whisperSender = event.sender;
    const cache = whisperCacheState();
    return {
      ready: cache.ready,
      partialBytes: cache.partialBytes,
      residualBytes: cache.residualBytes,
      downloading: whisperAbort !== null,
      loaded: whisperProgress.loaded,
      total: whisperProgress.total
    };
  });

  ipcMain.handle("hoshi:download-whisper-model", async (event) => {
    if (whisperAbort) {
      whisperSender = event.sender;
      return { ok: true as const, path: "", skipped: false, stopped: false, busy: true };
    }
    const controller = new AbortController();
    whisperAbort = controller;
    whisperSender = event.sender;
    whisperSettle = new Promise((resolve) => {
      settleWhisper = resolve;
    });
    const cache = whisperCacheState();
    whisperProgress = { loaded: cache.partialBytes, total: 0 };
    try {
      const result = await downloadWhisperModel((loaded, total) => {
        publishWhisperProgress(loaded, total);
      }, controller.signal);
      deps.applySettings({ ...deps.getSettings(), voice: resolveWhisperVoice(deps.getSettings().voice) });
      return { ok: true as const, path: result.path, skipped: result.skipped, stopped: false, busy: false };
    } catch (error) {
      if (controller.signal.aborted) {
        return { ok: true as const, path: "", skipped: false, stopped: true, busy: false };
      }
      throw error;
    } finally {
      if (whisperAbort === controller) {
        whisperAbort = null;
      }
      settleWhisper();
    }
  });

  ipcMain.handle("hoshi:stop-whisper-download", async () => {
    const pending = whisperSettle;
    whisperAbort?.abort();
    await pending;
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:delete-whisper-model", () => {
    if (whisperAbort) {
      return { ok: false as const, removed: 0 };
    }
    whisperProgress = { loaded: 0, total: 0 };
    const removed = deleteWhisperModelFiles();
    return { ok: true as const, removed };
  });

  let wakeAbort: AbortController | null = null;
  let wakeSender: WebContents | null = null;
  let wakeSettle = Promise.resolve();
  let settleWake = (): void => undefined;

  const publishWakeProgress = (loaded: number, total: number): void => {
    if (wakeSender && !wakeSender.isDestroyed()) {
      wakeSender.send("hoshi:wake-download-progress", { loaded, total });
    }
  };

  ipcMain.handle("hoshi:wake-model-status", async (event) => {
    wakeSender = event.sender;
    return wakeModelsState();
  });

  ipcMain.handle("hoshi:download-wake-models", async (event) => {
    if (wakeAbort || isDownloadingWakeModels()) {
      wakeSender = event.sender;
      return { ok: true as const, skipped: false, stopped: false, busy: true };
    }
    const controller = new AbortController();
    wakeAbort = controller;
    wakeSender = event.sender;
    wakeSettle = new Promise((resolve) => {
      settleWake = resolve;
    });
    try {
      const result = await downloadWakeModels((loaded, total) => {
        publishWakeProgress(loaded, total);
      }, controller.signal);
      return { ok: true as const, skipped: result.skipped, stopped: false, busy: false };
    } catch (error) {
      if (controller.signal.aborted) {
        return { ok: true as const, skipped: false, stopped: true, busy: false };
      }
      throw error;
    } finally {
      if (wakeAbort === controller) {
        wakeAbort = null;
      }
      settleWake();
    }
  });

  ipcMain.handle("hoshi:stop-wake-download", async () => {
    const pending = wakeSettle;
    wakeAbort?.abort();
    await pending;
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:delete-wake-models", async () => {
    if (wakeAbort) {
      return { ok: false as const, removed: 0 };
    }
    await deps.wake.stop();
    return { ok: true as const, removed: deleteWakeModels() };
  });

  let wakeEventSender: WebContents | null = null;

  ipcMain.handle("hoshi:wake-start", async (event, payload: unknown) => {
    wakeEventSender = event.sender;
    const settings = deps.getSettings().wake;
    const rec = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    const result = await deps.wake.start(
      {
        ...settings,
        keyword: resolveWakeKeyword(deps.getActiveCharacter().wakeKeyword, settings.defaultKeyword),
        sensitivity:
          rec.sensitivity === "sensitive" || rec.sensitivity === "strict" || rec.sensitivity === "standard"
            ? rec.sensitivity
            : settings.sensitivity
      },
      (wakeEvent) => {
        if (wakeEventSender && !wakeEventSender.isDestroyed()) {
          wakeEventSender.send("hoshi:wake-event", wakeEvent);
        }
      }
    );
    if (!result.ready) {
      wakeEventSender = null;
    }
    return result;
  });

  ipcMain.handle("hoshi:wake-stop", async () => {
    wakeEventSender = null;
    await deps.wake.stop();
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:wake-feed", (_event, payload: unknown) => {
    if (payload instanceof Float32Array) {
      deps.wake.feed(payload);
    } else if (ArrayBuffer.isView(payload)) {
      deps.wake.feed(new Float32Array(payload.buffer, payload.byteOffset, payload.byteLength / 4));
    }
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:vad-feed", async (_event, payload: unknown) => {
    let samples: Float32Array | null = null;
    if (payload instanceof Float32Array) {
      samples = payload;
    } else if (ArrayBuffer.isView(payload)) {
      samples = new Float32Array(payload.buffer, payload.byteOffset, payload.byteLength / 4);
    }
    if (!samples || samples.length === 0) {
      return { speech: false };
    }
    return deps.vad.accept(samples);
  });

  ipcMain.handle("hoshi:vad-reset", () => {
    deps.vad.reset();
    return { ok: true as const };
  });


  ipcMain.handle("hoshi:fetch-url", async (_event, url: unknown) => {
    const raw = String(url ?? "").trim();
    if (!raw) {
      throw new Error("URL 为空");
    }
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error("URL 无效");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("仅支持 http/https");
    }
    const res = await fetch(parsed.toString(), {
      signal: AbortSignal.timeout(20000),
      redirect: "follow"
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const text = await res.text();
    return { text, contentType: res.headers.get("content-type") ?? "" };
  });

  ipcMain.handle("hoshi:fetch-image", async (_event, url: unknown) => {
    const raw = String(url ?? "").trim();
    if (!raw) {
      throw new Error("图片地址为空");
    }
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error("图片地址无效");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("仅支持 http/https");
    }
    if (parsed.hostname.toLowerCase() === "thumb.wikimedia.org") {
      parsed.hostname = "upload.wikimedia.org";
    }
    try {
      const res = await fetch(parsed.toString(), {
        signal: AbortSignal.timeout(20000),
        redirect: "follow",
        headers: {
          Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
          "User-Agent": "Hoshi/0.1 (desktop workbench; knowledge cards)"
        }
      });
      if (!res.ok) {
        return { mime: "", data: "" };
      }
      const mime = (res.headers.get("content-type") ?? "application/octet-stream").split(";")[0].trim();
      if (!mime.startsWith("image/")) {
        return { mime: "", data: "" };
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength > 6 * 1024 * 1024) {
        return { mime: "", data: "" };
      }
      return { mime, data: buf.toString("base64") };
    } catch {
      return { mime: "", data: "" };
    }
  });

  ipcMain.handle("hoshi:parse-docx", async (_event, b64: unknown) => {
    const raw = String(b64 ?? "").trim();
    if (!raw) {
      throw new Error("文件内容为空");
    }
    let buffer: Buffer;
    try {
      buffer = Buffer.from(raw, "base64");
    } catch {
      throw new Error("文件内容无效");
    }
    const text = await parseDocx(buffer);
    return { text };
  });

  ipcMain.handle("hoshi:export-db", async () => {
    const options = {
      title: "导出数据库备份",
      defaultPath: "hoshi-backup.db",
      filters: [{ name: "SQLite", extensions: ["db"] }]
    };
    const mainWindow = deps.getMainWindow();
    const result =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showSaveDialog(mainWindow, options)
        : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) {
      return { ok: false as const };
    }
    copyFileSync(deps.databasePath, result.filePath);
    for (const suffix of ["-wal", "-shm"]) {
      const src = `${deps.databasePath}${suffix}`;
      if (existsSync(src)) {
        copyFileSync(src, `${result.filePath}${suffix}`);
      }
    }
    return { ok: true as const, path: result.filePath };
  });

  ipcMain.handle("hoshi:open-settings", async () => {
    await deps.openSettingsWindow();
  });

  ipcMain.handle("hoshi:open-workbench", async () => {
    await deps.openWorkbenchWindow();
  });

  ipcMain.handle("hoshi:workbench-ime", (_event, focused: unknown) => {
    const mainWindow = deps.getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    mainWindow.setAlwaysOnTop(focused !== true, "floating");
  });

  ipcMain.handle("hoshi:list-sandbox-plugins", () => listSandboxPluginEntries(deps.sandboxDir));

  ipcMain.handle("hoshi:list-live-plugins", () => listLivePlugins(deps.pluginsDir, deps.getSettings()));

  function parseMcpPayload(payload: unknown): McpServerConfig {
    const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    const parsed = parseMcpServer({
      name: record.name ?? record.id,
      command: record.command,
      args: record.args,
      env: record.env,
      enabled: record.enabled
    });
    if (!parsed) {
      throw new Error("连接器无效");
    }
    return parsed;
  }

  function loadMcpTemplates(): {
    id: string;
    name: string;
    description: string;
    hints: string;
    command: string;
    args: string[];
    env: Record<string, string>;
  }[] {
    const file = join(__dirname, "../resources/workbench/protocol/mcp-templates.json");
    if (!existsSync(file)) {
      return [];
    }
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
      if (!Array.isArray(raw)) {
        return [];
      }
      return raw.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const rec = item as Record<string, unknown>;
        if (typeof rec.id !== "string" || typeof rec.command !== "string") return [];
        const args = Array.isArray(rec.args) ? rec.args.filter((v): v is string => typeof v === "string") : [];
        const env: Record<string, string> = {};
        if (rec.env && typeof rec.env === "object" && !Array.isArray(rec.env)) {
          for (const [key, value] of Object.entries(rec.env as Record<string, unknown>)) {
            if (typeof value === "string") env[key] = value;
          }
        }
        return [
          {
            id: rec.id,
            name: typeof rec.name === "string" ? rec.name : rec.id,
            description: typeof rec.description === "string" ? rec.description : "",
            hints: typeof rec.hints === "string" ? rec.hints : "",
            command: rec.command,
            args,
            env
          }
        ];
      });
    } catch {
      return [];
    }
  }

  ipcMain.handle("hoshi:list-mcp-servers", () => deps.listMcpServers());

  ipcMain.handle("hoshi:list-mcp-templates", () => loadMcpTemplates());

  ipcMain.handle("hoshi:upsert-mcp-server", async (_event, payload: unknown) => {
    const server = parseMcpPayload(payload);
    upsertMcpServer(deps.mcpPath, server);
    await deps.reloadMcp();
    const row = (await deps.listMcpServers()).find((item) => item.name === server.name);
    return {
      ok: Boolean(row?.enabled && row.connected),
      server: row ?? null
    };
  });

  ipcMain.handle("hoshi:probe-mcp-server", async (_event, payload: unknown) => {
    return probeMcpServer(parseMcpPayload(payload), augmentedPath());
  });

  ipcMain.handle("hoshi:set-mcp-enabled", async (_event, payload: unknown) => {
    const record = payload && typeof payload === "object" ? (payload as { name?: unknown; enabled?: unknown }) : {};
    const name = String(record.name ?? "");
    setMcpServerEnabled(deps.mcpPath, name, record.enabled !== false);
    await deps.reloadMcp();
    return { ok: true as const, servers: await deps.listMcpServers() };
  });

  ipcMain.handle("hoshi:remove-mcp-server", async (_event, name: unknown) => {
    removeMcpServer(deps.mcpPath, String(name ?? ""));
    await deps.reloadMcp();
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:reveal-mcp-config", async () => {
    if (!existsSync(deps.mcpPath)) {
      writeFileSync(deps.mcpPath, `${JSON.stringify({ servers: [] }, null, 2)}\n`);
    }
    shell.showItemInFolder(deps.mcpPath);
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:get-theme", () => resolveActiveTheme(deps.pluginsDir, deps.getSettings().plugins.enabled));

  ipcMain.handle("hoshi:read-theme-pack", (_event, dirName: unknown) => {
    return readThemePack(deps.sandboxDir, String(dirName ?? ""));
  });

  ipcMain.handle("hoshi:read-live-theme-pack", (_event, dirName: unknown) => {
    return readLiveThemePack(deps.pluginsDir, String(dirName ?? ""));
  });

  ipcMain.handle("hoshi:write-theme-pack", (_event, payload: unknown) => {
    const record = payload && typeof payload === "object" ? (payload as { id?: unknown; pack?: unknown }) : {};
    const pack =
      record.pack && typeof record.pack === "object"
        ? (record.pack as {
            name?: unknown;
            description?: unknown;
            tokens?: { bg?: string; font?: string; dialog?: string; menu?: string; sound?: string };
            sprites?: Record<string, string>;
          })
        : {};
    return writeThemePack(deps.sandboxDir, String(record.id ?? ""), {
      name: typeof pack.name === "string" ? pack.name : "",
      description: typeof pack.description === "string" ? pack.description : "",
      tokens: {
        bg: pack.tokens?.bg ?? "",
        font: pack.tokens?.font ?? "",
        dialog: pack.tokens?.dialog ?? "",
        menu: pack.tokens?.menu ?? "",
        sound: pack.tokens?.sound ?? ""
      },
      sprites: pack.sprites ?? {}
    });
  });

  ipcMain.handle("hoshi:read-layout", (_event, dirName: unknown) => readLayout(deps.sandboxDir, String(dirName ?? "")));

  ipcMain.handle("hoshi:write-layout", (_event, payload: unknown) => {
    const record = payload && typeof payload === "object" ? (payload as { id?: unknown; nodes?: unknown }) : {};
    const nodes = Array.isArray(record.nodes)
      ? record.nodes.filter((item): item is { id: string; type: "image" | "text" | "deco"; x: number; y: number; w: number; h: number; src?: string; text?: string } =>
          Boolean(item) && typeof item === "object" && typeof (item as { id?: unknown }).id === "string"
        )
      : [];
    return writeLayout(deps.sandboxDir, String(record.id ?? ""), nodes);
  });

  ipcMain.handle("hoshi:upload-sandbox-asset", (_event, payload: unknown) => {
    const record =
      payload && typeof payload === "object" ? (payload as { id?: unknown; rel?: unknown; b64?: unknown }) : {};
    const buf = Buffer.from(String(record.b64 ?? ""), "base64");
    return writeSandboxAsset(deps.sandboxDir, String(record.id ?? ""), String(record.rel ?? ""), buf);
  });

  ipcMain.handle("hoshi:sandbox-asset-url", (_event, payload: unknown) => {
    const record = payload && typeof payload === "object" ? (payload as { id?: unknown; rel?: unknown; live?: unknown }) : {};
    const id = String(record.id ?? "");
    const rel = String(record.rel ?? "");
    if (record.live === true) return { url: liveAssetDataUrl(deps.pluginsDir, id, rel) };
    return { url: sandboxAssetDataUrl(deps.sandboxDir, id, rel) };
  });

  ipcMain.handle("hoshi:read-sandbox-plugin-form", (_event, dirName: unknown) => {
    return readSandboxPluginForm(deps.sandboxDir, String(dirName ?? ""));
  });

  ipcMain.handle("hoshi:patch-sandbox-plugin-form", (_event, payload: unknown) => {
    const record =
      payload && typeof payload === "object"
        ? (payload as {
            id?: unknown;
            name?: unknown;
            description?: unknown;
            label?: unknown;
            title?: unknown;
            multiple?: unknown;
            filters?: unknown;
          })
        : {};
    const filters = Array.isArray(record.filters)
      ? record.filters
          .filter((item): item is { name: unknown; extensions?: unknown } => Boolean(item) && typeof item === "object")
          .map((item) => ({
            name: String(item.name ?? ""),
            extensions: Array.isArray(item.extensions)
              ? item.extensions.filter((ext): ext is string => typeof ext === "string")
              : []
          }))
      : undefined;
    return patchSandboxPluginForm(deps.sandboxDir, String(record.id ?? ""), {
      name: typeof record.name === "string" ? record.name : undefined,
      description: typeof record.description === "string" ? record.description : undefined,
      label: typeof record.label === "string" ? record.label : undefined,
      title: typeof record.title === "string" ? record.title : undefined,
      multiple: typeof record.multiple === "boolean" ? record.multiple : undefined,
      filters
    });
  });

  ipcMain.handle("hoshi:create-sandbox-plugin", (_event, payload: unknown) => {
    const record =
      payload && typeof payload === "object" ? (payload as { id?: unknown; kind?: unknown }) : {};
    const dirName = typeof payload === "string" ? payload : String(record.id ?? "");
    const kind = parseSandboxKind(record.kind);
    createSandboxPlugin(deps.sandboxDir, dirName, kind);
    return { id: dirName };
  });

  ipcMain.handle("hoshi:delete-sandbox-plugin", async (_event, dirName: unknown) => {
    const id = String(dirName ?? "");
    closePluginRuntime(id);
    uninstallPlugin({
      sandboxDir: deps.sandboxDir,
      pluginsDir: deps.pluginsDir,
      mcpPath: deps.mcpPath,
      storageDir: deps.pluginStorageDir,
      settings: deps.getSettings(),
      dirName: id
    });
    saveHoshiSettings(deps.userDataDir, deps.getSettings());
    deps.applySettings({ ...deps.getSettings(), voice: resolveWhisperVoice(deps.getSettings().voice) });
    deps.pushSettings();
    return { id };
  });

  ipcMain.handle("hoshi:publish-sandbox-plugin", async (_event, dirName: unknown) => {
    try {
      const result = await publishSandboxPlugin({
        sandboxDir: deps.sandboxDir,
        pluginsDir: deps.pluginsDir,
        mcpPath: deps.mcpPath,
        dirName: String(dirName ?? ""),
        settings: deps.getSettings()
      });
      // 等待期间 settings 可能已被 applyCharacter 换掉：启用列表要合并进当前对象。
      const current = deps.getSettings();
      deps.setSettings({
        ...current,
        plugins: { ...current.plugins, enabled: result.enabled }
      });
      saveHoshiSettings(deps.userDataDir, deps.getSettings());
      deps.applySettings({ ...deps.getSettings(), voice: resolveWhisperVoice(deps.getSettings().voice) });
      deps.pushSettings();
      return { ok: true as const, id: result.id, ...(result.howToUse ? { howToUse: result.howToUse } : {}) };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "上线失败" };
    }
  });

  ipcMain.handle("hoshi:open-plugins-dir", async () => {
    mkdirSync(deps.pluginsDir, { recursive: true });
    await shell.openPath(deps.pluginsDir);
  });

  ipcMain.handle("hoshi:get-theme-sound", () => {
    return themeSoundDataUrl(deps.pluginsDir, deps.getSettings().plugins.enabled);
  });

  ipcMain.handle("hoshi:get-sprite-data", (_event, emotion: string) => {
    const overlay = pluginSpriteFile(deps.pluginsDir, deps.getSettings().plugins.enabled, emotion);
    const own = deps.getPersona().sprites[emotion as keyof ReturnType<typeof deps.getPersona>["sprites"]];
    const builtin = deps.characters.builtinSpritePaths()[emotion as keyof ReturnType<typeof deps.characters.builtinSpritePaths>];
    const candidates = [overlay, own, builtin];
    const spritePath = candidates.find((item): item is string => Boolean(item && existsSync(item)));
    if (!spritePath) {
      throw new Error(`unknown emotion: ${emotion}`);
    }
    const ext = extname(spritePath).toLowerCase();
    const mime = ext === ".webp" ? "image/webp" : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : "image/png";
    const base64 = readFileSync(spritePath).toString("base64");
    return `data:${mime};base64,${base64}`;
  });

  ipcMain.handle("hoshi:list-plugin-actions", () => listPluginFanActions(deps.pluginsDir, deps.getSettings().plugins.enabled));

  ipcMain.handle("hoshi:open-plugin-window", (_event, payload: unknown) => {
    const record = payload && typeof payload === "object" ? (payload as { pluginId?: unknown; window?: unknown }) : {};
    openPluginWindow(deps.pluginsDir, deps.getSettings().plugins.enabled, String(record.pluginId ?? ""), String(record.window ?? ""));
  });

  ipcMain.handle("hoshi:open-plugin-panel", () => {
    openAppBox(deps.pluginsDir, deps.getSettings().plugins.enabled);
  });
  ipcMain.handle("hoshi:open-app-box", () => {
    openAppBox(deps.pluginsDir, deps.getSettings().plugins.enabled);
  });

  const petSender = (sender: WebContents): boolean => {
    const mainWindow = deps.getMainWindow();
    return Boolean(mainWindow && !mainWindow.isDestroyed() && sender === mainWindow.webContents);
  };

  const applyPetScreenExclusion = (on: boolean): void => {
    setPetScreenExcluded(on);
    const mainWindow = deps.getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setContentProtection(on);
      reviveTransparentPetWindow(mainWindow);
    }
    const settingsWindow = deps.getSettingsWindow();
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.setContentProtection(on);
    }
    setRemindToastContentProtection(on);
  };

  ipcMain.handle("hoshi:set-screen-excluded", (event, on: unknown) => {
    if (!petSender(event.sender)) {
      return { ok: false as const };
    }
    applyPetScreenExclusion(on === true);
    return { ok: true as const };
  });

  ipcMain.handle("hoshi:capture-screen", async (event) => {
    const mainWindow = deps.getMainWindow();
    if (!petSender(event.sender) || !mainWindow) {
      return { ok: false as const, reason: "failed" as const };
    }
    if (petDragBlocksCapture()) {
      return { ok: false as const, reason: "skipped" as const };
    }
    const shot = await capturePetScreen(mainWindow);
    reviveTransparentPetWindow(mainWindow);
    if (!shot.ok) {
      console.error(
        JSON.stringify({ src: "hoshi.screen", phase: "capture", reason: shot.reason })
      );
    }
    return shot;
  });

  ipcMain.handle("hoshi:set-ignore-mouse-events", (_event, ignore: boolean) => {
    const mainWindow = deps.getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    const workbenchWindow = deps.getWorkbenchWindow();
    const workbenchOpen = Boolean(workbenchWindow && !workbenchWindow.isDestroyed());
    if (!ignore) {
      mainWindow.setFocusable(true);
    } else if (workbenchOpen && !mainWindow.isFocused()) {
      mainWindow.setFocusable(false);
    }
    mainWindow.setIgnoreMouseEvents(ignore, { forward: true });
  });

  ipcMain.handle("hoshi:move-window-by", (_event, dx: number, dy: number) => {
    const mainWindow = deps.getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { dx: 0, dy: 0 };
    }
    notePetDrag();
    const bounds = mainWindow.getBounds();
    const next = clampPetFrame(
      {
        x: Math.round(bounds.x + (Number(dx) || 0)),
        y: Math.round(bounds.y + (Number(dy) || 0)),
        width: bounds.width,
        height: bounds.height
      },
      petWorkArea()
    );
    if (next.x !== bounds.x || next.y !== bounds.y) {
      mainWindow.setBounds(next, false);
    }
    return { dx: next.x - bounds.x, dy: next.y - bounds.y };
  });

  ipcMain.handle(
    "hoshi:fit-pet-window",
    (event, width: unknown, height: unknown, visibleHeight: unknown) => {
      if (!petSender(event.sender)) {
        return null;
      }
      const mainWindow = deps.getMainWindow();
      if (!mainWindow || mainWindow.isDestroyed()) {
        return null;
      }
      setPetClamp(Number(visibleHeight));
      const size = clampPetWindowSize(Number(width), Number(height));
      const bounds = mainWindow.getBounds();
      if (bounds.width === size.width && bounds.height === size.height) {
        return bounds;
      }
      // 左下角不动：内容变高时窗口向上长，再按可见立绘夹在工作区内。
      const next = clampPetFrame(
        {
          x: bounds.x,
          y: bounds.y + bounds.height - size.height,
          width: size.width,
          height: size.height
        },
        petWorkArea()
      );
      mainWindow.setBounds(next, false);
      return next;
    }
  );
}
