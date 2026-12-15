import "./registerMediaScheme";
import { registerMainIpc } from "./ipcHandlers";
import { app, BrowserWindow, dialog, ipcMain, nativeImage, session, shell, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, statSync, renameSync, copyFileSync } from "node:fs";
import { release } from "node:os";
import { extname, join, resolve } from "node:path";
import {
  parseMcpServer,
  type PersonaConfig,
  probeMcpServer,
  removeMcpServer,
  setMcpServerEnabled,
  upsertMcpServer,
  type McpServerConfig
} from "@hoshi/agent";
import { PET_SCREEN, petScreenIntervalMs, petScreenUnchanged, mergeVoice, resolveHoshiSettings, type CharacterProfile, type HoshiSettings } from "@hoshi/shared";
import { createTelemetry, scrubStack, setTelemetrySink } from "@hoshi/telemetry";
import { TELEMETRY_ENDPOINT, TELEMETRY_TOKEN } from "./telemetryRelease";
import { CharacterStore } from "./characters";
import { downloadWhisperModel, resolveWhisperVoice } from "./whisperAssets";
import { WakeService } from "./wake/service";
import { VadService } from "./vad/vad";
import { loadHoshiSettings, saveHoshiSettings } from "./settingsStore";
import { petWindowSize, petWorkArea, scalePetWindow, setAvatarScale } from "./petWindow";
import { bindLive2dMedia } from "./live2d/media";
import {
  listWallpaperHistory,
  readWallpaperDataUrl,
  removeWallpaper,
  useWallpaperHistory,
  writeWallpaper
} from "./wallpaper";
import { parseDocx } from "./docxParser";
import {
  closePluginWindows,
  closePluginRuntime,
  configurePluginHost,
  configureWechatAppApi,
  listPluginFanActions,
  notifyAppsChanged,
  notifyPluginKv,
  openAppBox,
  openPluginWindow,
  openHostAppName,
  listHostApps,
  pickHostFiles,
  pluginSpriteFile,
  setPluginRun
} from "./pluginContrib";
import {
  capNotify,
  setCapShortcutFire
} from "./pluginCaps";
import { configureIsolatedExecute, isolatedPluginRun } from "./pluginExecuteHost";
import { augmentedPath } from "./envPath";
import { createForkedAgentHost } from "./agentFork";
import { allowRendererReload } from "./rendererCrash";
import { reapMcpPids } from "./mcpReap";
import { startCrashSupervisor, stopCrashSupervisor } from "./crashSupervisor";
import { configureRemindToast, relayoutRemindToast, setRemindToastContentProtection, showNoticeToast } from "./remindToast";
import { capturePetScreen, isPetScreenExcluded, reviveTransparentPetWindow, setPetScreenExcluded } from "./screenCapture";
import { onScheduleEventsChanged, startScheduleReminders, stopScheduleReminders } from "./scheduleRemind";
import {
  configureWechatTodoSync,
  restartWechatTodoSync,
  startWechatTodoSync,
  stopWechatTodoSync,
  syncWechatTodosNow
} from "./wechatTodoSync";
import {
  createSandboxPlugin,
  uninstallPlugin,
  listSandboxPluginEntries,
  listLivePlugins,
  migrateSandboxMcp,
  readSandboxPluginForm,
  patchSandboxPluginForm,
  publishSandboxPlugin,
  seedWorkbenchSandbox,
  watchPublishQueue,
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
  lockLiveTemplates,
  setTemplateMetaRoot,
  type SandboxPluginKind
} from "./workbenchSandbox";

app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
// macOS 26 上 ScreenCaptureKit 截图路径首次调用必返回空缩略图，换回旧快照路径。
const disabledFeatures = app.commandLine.getSwitchValue("disable-features");
app.commandLine.appendSwitch(
  "disable-features",
  disabledFeatures ? `${disabledFeatures},ScreenCaptureKitForSnapshots` : "ScreenCaptureKitForSnapshots"
);

let mainWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let workbenchWindow: BrowserWindow | null = null;
const WINDOW_SIZE = petWindowSize(1);
const SETTINGS_WINDOW_SIZE = { width: 760, height: 520 };
const WORKBENCH_WINDOW_SIZE = { width: 1100, height: 720 };
const bootAt = Date.now();
let telemetry: ReturnType<typeof createTelemetry> | null = null;

async function bootstrap() {
  const repoRoot = resolve(__dirname, "../../../..");

  const personaPath = app.isPackaged
    ? join(__dirname, "../resources/personas/default/persona.json")
    : resolve(repoRoot, "personas/default/persona.json");

  const userDataDir = app.getPath("userData");
  const databasePath = join(userDataDir, "hoshi.db");
  if (app.isPackaged && supervisorPid === 0) {
    supervisorUserData = userDataDir;
    supervisorPid =
      startCrashSupervisor({
        execPath: process.execPath,
        resourcesPath: process.resourcesPath,
        userDataDir,
        pid: process.pid
      }) ?? 0;
  }
  let settings = loadHoshiSettings(userDataDir);
  telemetry = createTelemetry({
    dir: userDataDir,
    version: app.getVersion(),
    os: `${process.platform} ${release()}`,
    arch: process.arch,
    locale: app.getLocale(),
    getSettings: () => ({
      enabled: settings.telemetry.enabled,
      shareScenes: settings.telemetry.shareScenes,
      endpoint: TELEMETRY_ENDPOINT,
      token: TELEMETRY_TOKEN
    })
  });
  setTelemetrySink(telemetry.sink);
  telemetry.start();
  telemetry.recordAppStart({
    voice: settings.voice.ttsEnabled,
    knowledge: settings.knowledge.enabled,
    screen: settings.screen.enabled,
    wechat: settings.wechat.enabled,
    wake: settings.wake.enabled,
    pluginCount: settings.plugins.enabled.length
  });
  setPetScreenExcluded(settings.screen.enabled);
  const pluginsDir = join(userDataDir, "plugins");
  const pluginStorageRoot = join(userDataDir, "plugin-storage");
  const pluginStorageDir = join(pluginStorageRoot, "live");
  mkdirSync(pluginsDir, { recursive: true });
  mkdirSync(pluginStorageDir, { recursive: true });
  if (existsSync(pluginStorageRoot)) {
    for (const name of readdirSync(pluginStorageRoot)) {
      if (!name.endsWith(".json")) {
        continue;
      }
      const from = join(pluginStorageRoot, name);
      const to = join(pluginStorageDir, name);
      if (statSync(from).isFile() && !existsSync(to)) {
        renameSync(from, to);
      }
    }
  }
  const sandboxDir = join(userDataDir, "workbench-sandbox");
  mkdirSync(join(sandboxDir, ".storage"), { recursive: true });
  const templateMetaDir = join(userDataDir, "plugin-meta");
  setTemplateMetaRoot(templateMetaDir);
  const oldMeta = join(sandboxDir, ".plugin-meta");
  if (existsSync(oldMeta)) {
    for (const name of readdirSync(oldMeta)) {
      const from = join(oldMeta, name);
      const to = join(templateMetaDir, name);
      if (statSync(from).isFile() && !existsSync(to)) {
        renameSync(from, to);
      }
    }
  }
  const workbenchSrc = join(__dirname, "../../resources/workbench");
  const workbenchPacked = join(__dirname, "../resources/workbench");
  const workbenchTemplateDir =
    !app.isPackaged && existsSync(join(workbenchSrc, "plugins", "_template_theme", "theme.json"))
      ? workbenchSrc
      : workbenchPacked;
  seedWorkbenchSandbox(workbenchTemplateDir, sandboxDir);
  lockLiveTemplates(pluginsDir);
  configurePluginHost({
    storageDir: pluginStorageDir,
    getMainWindow: () => mainWindow,
    windowSize: WINDOW_SIZE,
    getTheme: () => resolveActiveTheme(pluginsDir, settings.plugins.enabled),
    getPluginsDir: () => pluginsDir,
    getEnabled: () => settings.plugins.enabled,
    onPanelLayout: () => relayoutRemindToast(),
    onHostKvSet: onScheduleEventsChanged
  });
  configureRemindToast({
    getPluginsDir: () => pluginsDir,
    getEnabled: () => settings.plugins.enabled,
    getTheme: () => resolveActiveTheme(pluginsDir, settings.plugins.enabled)
  });
  configureIsolatedExecute({
    storageDir: pluginStorageDir,
    pluginsDir,
    openExternal: openHostAppName,
    listApps: listHostApps,
    pick: (opts) => pickHostFiles(opts as Parameters<typeof pickHostFiles>[0], mainWindow)
  });

  const mcpPath = join(userDataDir, "mcp.json");
  if (!existsSync(mcpPath)) {
    writeFileSync(mcpPath, `${JSON.stringify({ servers: [] }, null, 2)}\n`);
  }
  migrateSandboxMcp(sandboxDir, mcpPath);
  const pushSettings = (): void => {
    for (const win of [mainWindow, settingsWindow, workbenchWindow]) {
      if (win && !win.isDestroyed()) {
        win.webContents.send("hoshi:settings-updated", settings);
      }
    }
    notifyAppsChanged();
  };
  let agentBaseUrl = "";
  let authToken = "";
  const mcpPidFile = join(userDataDir, "mcp.pids");
  await reapMcpPids(mcpPidFile);
  const host = createForkedAgentHost({
    beforeOpen: () => reapMcpPids(mcpPidFile),
    config: {
      personaPath,
      apiKey: settings.model.apiKey,
      baseUrl: settings.model.baseUrl,
      model: settings.model.model,
      databasePath,
      pluginsDir,
      mcpPath,
      pathEnv: augmentedPath(),
      storageDir: pluginStorageDir,
      mcpOwner: randomUUID()
    },
    hostCall: async (method, args) => {
      if (method === "openExternal") return openHostAppName(args);
      if (method === "listApps") return listHostApps();
      if (method === "pickFiles") return pickHostFiles(args as Parameters<typeof pickHostFiles>[0], mainWindow);
      if (method === "isolatedRun") {
        const body = (args ?? {}) as {
          pluginId?: string;
          mainPath?: string;
          args?: Record<string, unknown>;
          config?: Record<string, string>;
        };
        return isolatedPluginRun(String(body.pluginId ?? ""), String(body.mainPath ?? ""), body.args ?? {}, body.config ?? {});
      }
      if (method === "kv") {
        const body = (args ?? {}) as { pluginId?: string; key?: string; value?: string };
        const pluginId = String(body.pluginId ?? "");
        const key = String(body.key ?? "");
        notifyPluginKv(pluginId, key, String(body.value ?? ""));
        onScheduleEventsChanged(pluginId, key);
        return null;
      }
      if (method === "notify") {
        const body = (args ?? {}) as { title?: unknown; body?: unknown };
        capNotify(body.title, body.body);
        return null;
      }
      throw new Error(`未知宿主调用 ${method}`);
    },
    onPublished: (url, token) => {
      agentBaseUrl = url;
      authToken = token;
      for (const win of [mainWindow, settingsWindow, workbenchWindow]) {
        if (win && !win.isDestroyed()) {
          win.webContents.send("hoshi:agent-ready");
        }
      }
    }
  });
  host.start();
  const applySettings = (next: HoshiSettings): void => {
    void host.applySettings(next);
    restartWechatTodoSync();
  };
  setPluginRun((pluginId, args) => host.executeByPluginId(pluginId, args) as Promise<string>);
  setCapShortcutFire((pluginId, args) => {
    void host.executeByPluginId(pluginId, args);
  });
  applySettings({ ...settings, voice: resolveWhisperVoice(settings.voice) });

  const characterStore = new CharacterStore({
    userDataDir,
    builtinPersonaPath: personaPath,
    dataOps: {
      stats: async (id) => (await host.characterDataStats(id)) as { sessions: number; memories: number },
      remove: async (id) => (await host.deleteCharacterData(id)) as { sessions: number; memories: number }
    }
  });
  characterStore.ensureInitial(settings.appearance, settings.voice);
  let persona: PersonaConfig = characterStore.toPersona(characterStore.active());

  const applyCharacter = (profile: CharacterProfile): void => {
    const synced = characterStore.syncAppearance(profile);
    const sortedDirs = Array.from(
      new Set(
        characterStore
          .list()
          .map((item) => item.assets.live2d?.dir ?? "")
          .filter((dir) => dir.length > 0)
      )
    );
    settings = {
      ...settings,
      appearance: {
        ...settings.appearance,
        ...synced,
        live2dLibrary: sortedDirs,
        live2dAppearance: { ...settings.appearance.live2dAppearance, ...synced.live2dAppearance },
        // 全局是各角色开关的合并视图，且 set-live2d-auto 是直接写全局的：以全局为准。
        live2dAuto: { ...synced.live2dAuto, ...settings.appearance.live2dAuto }
      }
    };
    saveHoshiSettings(userDataDir, settings);
    persona = characterStore.toPersona(profile);
    void host.setPersona(persona);
    void host.setActiveCharacter(characterStore.toActive(profile));
    // 这里必须再走一次 resolveWhisperVoice：未解析的 voice 会把内置 whisper 路径清空。
    void host.setVoice(resolveWhisperVoice(mergeVoice(settings.voice, profile.voice)));
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitle(profile.name);
    }
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.setTitle(`${profile.name}设置`);
    }
    if (workbenchWindow && !workbenchWindow.isDestroyed()) {
      workbenchWindow.setTitle(`${profile.name}工作台`);
    }
    pushSettings();
  };

  const activateCharacter = async (id: string): Promise<CharacterProfile> => {
    const profile = characterStore.setActive(id);
    applyCharacter(profile);
    scalePetWindow(mainWindow, profile.avatarScale);
    relayoutRemindToast();
    return profile;
  };

  applyCharacter(characterStore.active());
  host.release();

  const publishWatch = watchPublishQueue(sandboxDir, async (dirName) => {
    const result = await publishSandboxPlugin({
      sandboxDir,
      pluginsDir,
      mcpPath,
      dirName,
      settings
    });
    // 等待期间 applyCharacter 可能换掉了 settings：把启用状态合并进当前对象再保存。
    const current = settings;
    settings = {
      ...current,
      plugins: { ...current.plugins, enabled: result.enabled }
    };
    saveHoshiSettings(userDataDir, settings);
    applySettings({ ...settings, voice: resolveWhisperVoice(settings.voice) });
    pushSettings();
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission, _origin, details) => {
    if (permission !== "media") {
      return true;
    }
    return details.mediaType !== "video";
  });
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    if (permission !== "media") {
      callback(true);
      return;
    }
    const types =
      "mediaTypes" in details && Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
    callback(!types.includes("video"));
  });

  configureWechatTodoSync({
    storageDir: pluginStorageDir,
    getSettings: () => settings,
    getAgentBaseUrl: () => agentBaseUrl,
    getAuthToken: () => authToken,
    notifyNotice: (item) => showNoticeToast(item)
  });
  configureWechatAppApi({
    getBaseUrl: () => agentBaseUrl,
    getToken: () => authToken,
    sync: (force) => syncWechatTodosNow(force)
  });

  const openSettingsWindow = async (): Promise<void> => {
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.show();
      settingsWindow.focus();
      return;
    }
    settingsWindow = new BrowserWindow({
      width: SETTINGS_WINDOW_SIZE.width,
      height: SETTINGS_WINDOW_SIZE.height,
      minWidth: 640,
      minHeight: 420,
      title: `${characterStore.active().name}设置`,
      autoHideMenuBar: true,
      alwaysOnTop: true,
      webPreferences: {
        preload: join(__dirname, "../preload/index.js"),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    settingsWindow.setContentProtection(isPetScreenExcluded());
    settingsWindow.on("closed", () => {
      settingsWindow = null;
    });
    await settingsWindow.loadFile(join(__dirname, "../renderer/settings.html"));
    settingsWindow.show();
    settingsWindow.focus();
  };

  const pokePetMouse = (): void => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("hoshi:pet-mouse-reset");
    }
  };

  const parkPet = (): void => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    mainWindow.setVisibleOnAllWorkspaces(false);
    mainWindow.setFocusable(false);
    mainWindow.showInactive();
    mainWindow.setAlwaysOnTop(true, "floating");
    mainWindow.setIgnoreMouseEvents(true, { forward: true });
    pokePetMouse();
  };

  const restorePet = (): void => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    mainWindow.setVisibleOnAllWorkspaces(false);
    mainWindow.setFocusable(true);
    mainWindow.show();
    mainWindow.setAlwaysOnTop(true, "floating");
    mainWindow.setIgnoreMouseEvents(true, { forward: true });
    pokePetMouse();
  };


  let themePreview: { bg: string; font: string; dialog: string; menu: string } | null = null;
  const pushThemePreview = (): void => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("hoshi:theme-preview", themePreview);
    }
  };

  const openWorkbenchWindow = async (): Promise<void> => {
    seedWorkbenchSandbox(workbenchTemplateDir, sandboxDir);
    if (workbenchWindow && !workbenchWindow.isDestroyed()) {
      workbenchWindow.setAlwaysOnTop(false);
      workbenchWindow.show();
      workbenchWindow.focus();
      parkPet();
      return;
    }
    workbenchWindow = new BrowserWindow({
      width: WORKBENCH_WINDOW_SIZE.width,
      height: WORKBENCH_WINDOW_SIZE.height,
      minWidth: 800,
      minHeight: 520,
      title: `${characterStore.active().name}工作台`,
      autoHideMenuBar: true,
      alwaysOnTop: false,
      focusable: true,
      webPreferences: {
        preload: join(__dirname, "../preload/index.js"),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    workbenchWindow.setAlwaysOnTop(false);
    workbenchWindow.on("closed", () => {
      workbenchWindow = null;
      if (themePreview) {
        themePreview = null;
        pushThemePreview();
      }
      restorePet();
    });
    await workbenchWindow.loadFile(join(__dirname, "../renderer/workbench.html"));
    workbenchWindow.show();
    workbenchWindow.setAlwaysOnTop(false);
    workbenchWindow.focus();
    parkPet();
  };

  const wake = new WakeService();
  const vad = new VadService();

  registerMainIpc({
    getSettings: () => settings,
    setSettings: (next) => {
      settings = next;
    },
    getMainWindow: () => mainWindow,
    getSettingsWindow: () => settingsWindow,
    getWorkbenchWindow: () => workbenchWindow,
    userDataDir,
    pluginsDir,
    sandboxDir,
    pluginStorageDir,
    mcpPath,
    databasePath,
    getAgentBaseUrl: () => agentBaseUrl,
    getAuthToken: () => authToken,
    getPersona: () => persona,
    characters: characterStore,
    getActiveCharacter: () => characterStore.active(),
    applyCharacter,
    activateCharacter,
    pushSettings,
    applySettings,
    openSettingsWindow,
    openWorkbenchWindow,
    getThemePreview: () => themePreview,
    setThemePreview: (next) => {
      themePreview = next;
    },
    pushThemePreview,
    listMcpServers: () => host.listMcpServers() as Promise<Array<{ name: string; enabled?: boolean; connected?: boolean }>>,
    reloadMcp: () => host.reloadMcp(),
    wake,
    vad
  });


  const petSize = petWindowSize(settings.appearance.avatarScale);
  setAvatarScale(settings.appearance.avatarScale);
  const workArea = petWorkArea();
  mainWindow = new BrowserWindow({
    width: petSize.width,
    height: petSize.height,
    x: workArea.x + workArea.width - petSize.width,
    y: workArea.y + workArea.height - petSize.height,
    frame: false,
    transparent: true,
    hasShadow: false,
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: true,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      autoplayPolicy: "no-user-gesture-required",
      backgroundThrottling: false
    }
  });
  mainWindow.setContentProtection(isPetScreenExcluded());
  mainWindow.setTitle(characterStore.active().name);
  reviveTransparentPetWindow(mainWindow);
  mainWindow.webContents.setBackgroundThrottling(false);
  mainWindow.webContents.setAudioMuted(false);
  bindLive2dMedia(mainWindow.webContents.session, () => [
    settings.appearance.live2dDir,
    ...settings.appearance.live2dLibrary,
    ...characterStore.list().map((item) => item.assets.live2d?.dir ?? "")
  ]);

  await mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  // 拖文件到窗口外缘时 Chromium 默认会导航到该文件，桌宠页会被整个替换掉。
  mainWindow.webContents.on("will-navigate", (event) => {
    event.preventDefault();
  });
  reviveTransparentPetWindow(mainWindow);
  mainWindow.setIgnoreMouseEvents(true, { forward: true });
  startScheduleReminders({
    storageDir: pluginStorageDir
  });
  startWechatTodoSync();
  mainWindow.on("closed", () => {
    mainWindow = null;
    stopScheduleReminders();
    stopWechatTodoSync();
    void wake.stop();
    void vad.close();
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.close();
    }
    if (workbenchWindow && !workbenchWindow.isDestroyed()) {
      workbenchWindow.close();
    }
    closePluginWindows();
    void host.close();
    publishWatch.close();
    app.quit();
  });
}

function applyAppIcon(): void {
  const icon = nativeImage.createFromPath(join(__dirname, "../resources/icon.png"));
  if (icon.isEmpty()) return;
  if (process.platform === "darwin") app.dock?.setIcon(icon);
}

let supervisorPid = 0;
let supervisorUserData = "";

if (app.isPackaged && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  if (app.isPackaged) {
    app.on("second-instance", () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) {
          mainWindow.restore();
        }
        mainWindow.show();
      }
    });
  }
  app.whenReady().then(() => {
    applyAppIcon();
    void bootstrap();
  });
}

let appQuitting = false;
const rendererCrashTimes: number[] = [];

app.on("before-quit", () => {
  appQuitting = true;
  if (supervisorUserData) {
    stopCrashSupervisor(supervisorUserData, supervisorPid);
    supervisorPid = 0;
  }
  telemetry?.recordExit(Date.now() - bootAt);
  void telemetry?.flush();
});

app.on("render-process-gone", (_event, contents, details) => {
  const reason = details.reason === "oom" ? "oom" : details.reason === "killed" ? "killed" : "crashed";
  telemetry?.recordCrash({
    process: "renderer",
    reason,
    stack: scrubStack(`${details.reason}\n${details.exitCode}`)
  });
  const win =
    [mainWindow, settingsWindow, workbenchWindow].find(
      (item) => item && !item.isDestroyed() && item.webContents.id === contents.id
    ) ?? null;
  if (!allowRendererReload(rendererCrashTimes, Date.now(), details.reason, appQuitting, Boolean(win))) {
    return;
  }
  if (!win || win.isDestroyed()) return;
  if (win === mainWindow) {
    win.webContents.once("did-finish-load", () => {
      if (!win.isDestroyed()) reviveTransparentPetWindow(win);
    });
  }
  win.webContents.reload();
});

process.on("uncaughtException", (error) => {
  telemetry?.recordCrash({
    process: "main",
    reason: "exception",
    stack: scrubStack(error.stack || error.message)
  });
});

app.on("window-all-closed", () => {
  app.quit();
});
