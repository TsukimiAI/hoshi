import { contextBridge, ipcRenderer } from "electron";
import type {
  AgentEvent,
  CanvasItem,
  CanvasSnapshotListResponse,
  CharacterProfile,
  CharacterSummary,
  Emotion,
  PetScreenShot,
  HoshiSettings,
  Live2dManifestResult,
  KnowledgeChunkItem,
  KnowledgeCollection,
  KnowledgeCollectionsResponse,
  KnowledgeDocument,
  KnowledgeDocumentsResponse,
  KnowledgeJob,
  KnowledgeSearchHit,
  KnowledgeSearchTraceResponse,
  MemoryItem,
  WechatDiagnostic,
  WechatTodoMeta,
  MemoryListResponse,
  PresentationSettings,
  SessionItem,
  SessionKind,
  SessionMessagesResponse,
  PluginListResponse,
  SearchTrace,
  UsageSummaryResponse
} from "@hoshi/shared";

interface RendererConfig {
  agentBaseUrl: string;
  agentToken: string;
  defaultEmotion: Emotion;
  thinkingEmotion: Emotion;
  characterId: string;
  charName: string;
  userTitle: string;
  avatar: "sprite" | "live2d";
  wakeKeyword: string;
  presentation: PresentationSettings;
}

let activeController: AbortController | null = null;
let glanceController: AbortController | null = null;
let transcribeController: AbortController | null = null;
let configCache: RendererConfig | null = null;

function agentHeaders(config: RendererConfig, extra?: Record<string, string>): Record<string, string> {
  return { Authorization: `Bearer ${config.agentToken}`, ...extra };
}

function parseSseChunk(chunk: string): AgentEvent[] {
  const blocks = chunk.split("\n\n");
  const events: AgentEvent[] = [];
  for (const block of blocks) {
    const lines = block.split("\n");
    const eventLine = lines.find((line) => line.startsWith("event: "));
    const dataLine = lines.find((line) => line.startsWith("data: "));
    if (!eventLine || !dataLine) {
      continue;
    }
    const event = eventLine.slice(7).trim();
    const dataRaw = dataLine.slice(6).trim();
    try {
      const data = JSON.parse(dataRaw) as AgentEvent["data"];
      if (
        event === "emotion" ||
        event === "sentence" ||
        event === "done" ||
        event === "error" ||
        event === "citation" ||
        event === "canvas" ||
        event === "turn" ||
        event === "progress"
      ) {
        events.push({ event, data } as AgentEvent);
      }
    } catch {
      continue;
    }
  }
  return events;
}

const hoshiApi = {
  async getConfig() {
    if (configCache?.agentBaseUrl) {
      return configCache;
    }
    const next = (await ipcRenderer.invoke("hoshi:get-config")) as RendererConfig;
    configCache = next.agentBaseUrl ? next : null;
    return next;
  },
  onAgentReady(handler: () => void) {
    ipcRenderer.on("hoshi:agent-ready", () => {
      configCache = null;
      handler();
    });
  },
  async getSpriteData(emotion: Emotion) {
    return (await ipcRenderer.invoke("hoshi:get-sprite-data", emotion)) as string;
  },
  async setIgnoreMouseEvents(ignore: boolean) {
    await ipcRenderer.invoke("hoshi:set-ignore-mouse-events", ignore);
  },
  onPetMouseReset(handler: () => void) {
    ipcRenderer.on("hoshi:pet-mouse-reset", () => handler());
  },
  async moveWindowBy(dx: number, dy: number) {
    return (await ipcRenderer.invoke("hoshi:move-window-by", dx, dy)) as { dx: number; dy: number };
  },
  async fitPetWindow(width: number, height: number, visibleHeight: number) {
    return (await ipcRenderer.invoke(
      "hoshi:fit-pet-window",
      width,
      height,
      visibleHeight
    )) as {
      x: number;
      y: number;
      width: number;
      height: number;
    } | null;
  },
  async whisperModelStatus() {
    return (await ipcRenderer.invoke("hoshi:whisper-model-status")) as {
      ready: boolean;
      partialBytes: number;
      residualBytes: number;
      downloading: boolean;
      loaded: number;
      total: number;
    };
  },
  async downloadWhisperModel() {
    return (await ipcRenderer.invoke("hoshi:download-whisper-model")) as {
      ok: true;
      path: string;
      skipped: boolean;
      stopped: boolean;
      busy: boolean;
    };
  },
  async stopWhisperDownload() {
    return (await ipcRenderer.invoke("hoshi:stop-whisper-download")) as { ok: true };
  },
  async deleteWhisperModel() {
    return (await ipcRenderer.invoke("hoshi:delete-whisper-model")) as { ok: boolean; removed: number };
  },
  onWhisperDownloadProgress(handler: (progress: { loaded: number; total: number }) => void) {
    const listener = (_event: unknown, payload: { loaded?: unknown; total?: unknown }) => {
      handler({
        loaded: Number(payload?.loaded ?? 0),
        total: Number(payload?.total ?? 0)
      });
    };
    ipcRenderer.on("hoshi:whisper-download-progress", listener);
    return () => ipcRenderer.removeListener("hoshi:whisper-download-progress", listener);
  },
  async wakeModelStatus() {
    return (await ipcRenderer.invoke("hoshi:wake-model-status")) as {
      ready: boolean;
      partialBytes: number;
      downloading: boolean;
      loaded: number;
      total: number;
    };
  },
  async downloadWakeModels() {
    return (await ipcRenderer.invoke("hoshi:download-wake-models")) as {
      ok: true;
      skipped: boolean;
      stopped: boolean;
      busy: boolean;
    };
  },
  async stopWakeDownload() {
    return (await ipcRenderer.invoke("hoshi:stop-wake-download")) as { ok: true };
  },
  async deleteWakeModels() {
    return (await ipcRenderer.invoke("hoshi:delete-wake-models")) as { ok: boolean; removed: number };
  },
  onWakeDownloadProgress(handler: (progress: { loaded: number; total: number }) => void) {
    const listener = (_event: unknown, payload: { loaded?: unknown; total?: unknown }) => {
      handler({
        loaded: Number(payload?.loaded ?? 0),
        total: Number(payload?.total ?? 0)
      });
    };
    ipcRenderer.on("hoshi:wake-download-progress", listener);
    return () => ipcRenderer.removeListener("hoshi:wake-download-progress", listener);
  },
  async wakeStart(payload: { keyword: string; sensitivity: "sensitive" | "standard" | "strict" }) {
    return (await ipcRenderer.invoke("hoshi:wake-start", payload)) as { ready: boolean; error?: string };
  },
  async wakeStop() {
    return (await ipcRenderer.invoke("hoshi:wake-stop")) as { ok: true };
  },
  async wakeFeed(samples: Float32Array) {
    return (await ipcRenderer.invoke("hoshi:wake-feed", samples)) as { ok: true };
  },
  onWakeEvent(handler: (event: { type: "keyword"; keyword: string } | { type: "error"; message: string }) => void) {
    const listener = (_event: unknown, payload: unknown) => {
      const rec = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
      if (rec.type === "keyword" && typeof rec.keyword === "string") {
        handler({ type: "keyword", keyword: rec.keyword });
        return;
      }
      if (rec.type === "error") {
        handler({ type: "error", message: String(rec.message ?? "唤醒出错") });
      }
    };
    ipcRenderer.on("hoshi:wake-event", listener);
    return () => ipcRenderer.removeListener("hoshi:wake-event", listener);
  },
  async vadFeed(samples: Float32Array) {
    return (await ipcRenderer.invoke("hoshi:vad-feed", samples)) as { speech: boolean };
  },
  async vadReset() {
    return (await ipcRenderer.invoke("hoshi:vad-reset")) as { ok: true };
  },
  async getSettings() {
    return (await ipcRenderer.invoke("hoshi:get-settings")) as HoshiSettings;
  },
  async saveSettings(settings: HoshiSettings) {
    return (await ipcRenderer.invoke("hoshi:save-settings", settings)) as HoshiSettings;
  },
  async testGsv(baseUrl: string) {
    return (await ipcRenderer.invoke("hoshi:test-gsv", baseUrl)) as { ok: true };
  },
  async wechatProbe(cliPath: string) {
    return (await ipcRenderer.invoke("hoshi:wechat-probe", cliPath)) as { ok: boolean; log: string };
  },
  async wechatSyncStatus() {
    return (await ipcRenderer.invoke("hoshi:wechat-sync-status")) as WechatTodoMeta;
  },
  async wechatChatList(limit = 60) {
    return (await ipcRenderer.invoke("hoshi:wechat-chat-list", limit)) as {
      chat: string;
      username: string;
      isGroup: boolean;
      unread: number;
    }[];
  },
  async wechatInstall() {
    return (await ipcRenderer.invoke("hoshi:wechat-install")) as { ok: boolean; log: string };
  },
  async wechatInit(payload: { cliPath: string; dbDir: string }) {
    return (await ipcRenderer.invoke("hoshi:wechat-init", payload)) as { ok: boolean; log: string };
  },
  async wechatInitAdmin(payload: { cliPath: string; dbDir: string }) {
    return (await ipcRenderer.invoke("hoshi:wechat-init-admin", payload)) as { ok: boolean; log: string };
  },
  async detectWechatDbDirs() {
    return (await ipcRenderer.invoke("hoshi:wechat-detect-dbdir")) as string[];
  },
  async pickWechatDbDir() {
    return (await ipcRenderer.invoke("hoshi:wechat-pick-dbdir")) as string;
  },
  async openWechatWorkdir(workdir: string) {
    return (await ipcRenderer.invoke("hoshi:open-wechat-workdir", workdir)) as { ok: boolean };
  },
  async wechatDiagnose(payload: { cliPath: string; dbDir: string; deep?: boolean }) {
    return (await ipcRenderer.invoke("hoshi:wechat-diagnose", payload)) as WechatDiagnostic;
  },
  async wechatFixOwner() {
    return (await ipcRenderer.invoke("hoshi:wechat-fix-owner")) as { ok: boolean; log: string };
  },
  async saveWechatDbDir(dbDir: string) {
    return (await ipcRenderer.invoke("hoshi:wechat-save-dbdir", dbDir)) as { ok: boolean };
  },
  async openWechatApp() {
    return (await ipcRenderer.invoke("hoshi:wechat-open-app")) as { ok: boolean };
  },
  async copyText(text: string) {
    return (await ipcRenderer.invoke("hoshi:clipboard-write", text)) as { ok: boolean };
  },
  async testCharacterVoice(id: string) {
    return (await ipcRenderer.invoke("hoshi:test-character-voice", id)) as { ok: true };
  },
  async listPlugins() {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/plugins`, {
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`list plugins failed: ${response.status}`);
    }
    const data = (await response.json()) as PluginListResponse;
    try {
      const installed = (await ipcRenderer.invoke("hoshi:plugin-workshop-installed")) as Record<
        string,
        { sourceRef: string; commit: string; preview: boolean; rollback: Array<unknown> }
      >;
      return {
        plugins: data.plugins.map((plugin) => {
          const record = installed[plugin.id];
          if (!record) return plugin;
          return {
            ...plugin,
            source: "workshop" as const,
            preview: record.preview,
            installRef: record.sourceRef,
            installedCommit: record.commit,
            canRollback: record.rollback.length > 0
          };
        })
      };
    } catch {
      return data;
    }
  },
  async openPluginsDir() {
    await ipcRenderer.invoke("hoshi:open-plugins-dir");
  },
  async listWorkshopCatalog() {
    return (await ipcRenderer.invoke("hoshi:plugin-workshop-catalog")) as {
      plugins: Array<{
        id: string;
        name?: string;
        description?: string;
        author?: string;
        version: string;
        hoshi?: string;
        permissions?: string[];
        contributes?: Record<string, unknown>;
      }>;
      fetchedAt: number;
      fromCache: boolean;
    };
  },
  async listWorkshopInstalled() {
    return (await ipcRenderer.invoke("hoshi:plugin-workshop-installed")) as Record<
      string,
      {
        id: string;
        name: string;
        version: string;
        sourceUrl: string;
        sourceRef: string;
        commit: string;
        preview: boolean;
        installedAt: number;
        permissions: string[];
        rollback: Array<{ version: string; installedAt: number; commit: string }>;
      }
    >;
  },
  async previewWorkshopUrl(url: string) {
    return (await ipcRenderer.invoke("hoshi:plugin-workshop-preview", url)) as
      | {
          ok: true;
          preview: {
            url: string;
            commit: string;
            sourceRef: string;
            preview: boolean;
            candidates: Array<{
              id: string;
              manifest: {
                id: string;
                name: string;
                description: string;
                version: string;
                author?: string;
                permissions: string[];
                contributes: { tools: unknown[]; ui: unknown[]; events: string[] };
                settings: Array<{ key: string; label: string; type: string; required?: boolean; secret?: boolean; default?: string }>;
              };
              commit: string;
              sourceRef: string;
              preview: boolean;
            }>;
          };
        }
      | { ok: false; error: string; candidates?: unknown[] };
  },
  async installWorkshopPlugin(url: string) {
    return (await ipcRenderer.invoke("hoshi:plugin-workshop-install", url)) as {
      ok: boolean;
      error?: string;
      autoEnabled?: boolean;
      record?: { id: string; version: string; preview: boolean };
    };
  },
  async updateWorkshopPlugin(pluginId: string) {
    return (await ipcRenderer.invoke("hoshi:plugin-workshop-update", pluginId)) as {
      ok: boolean;
      error?: string;
      autoEnabled?: boolean;
      record?: { id: string; version: string; preview: boolean };
    };
  },
  async rollbackWorkshopPlugin(pluginId: string) {
    return (await ipcRenderer.invoke("hoshi:plugin-workshop-rollback", pluginId)) as {
      ok: boolean;
      error?: string;
      autoEnabled?: boolean;
      record?: { id: string; version: string; preview: boolean };
    };
  },
  async uninstallWorkshopPlugin(pluginId: string) {
    return (await ipcRenderer.invoke("hoshi:plugin-workshop-uninstall", pluginId)) as {
      ok: boolean;
      error?: string;
    };
  },
  async listUiPlugins(slot: "workbench.rail" | "pet.dock") {
    return (await ipcRenderer.invoke("hoshi:plugin-ui-list", slot)) as Array<{
      pluginId: string;
      id: string;
      title: string;
      name: string;
      entry: string;
      icon?: string;
      width?: number;
      height?: number;
      src: string;
    }>;
  },
  async pluginUiRequest(pluginId: string, method: string, params?: Record<string, unknown>) {
    return ipcRenderer.invoke("hoshi:plugin-ui-request", { pluginId, method, params: params ?? {} });
  },
  onPluginEvent(handler: (event: { pluginId: string; event: string; payload: unknown }) => void) {
    const listener = (_event: unknown, data: { pluginId: string; event: string; payload: unknown }) => handler(data);
    ipcRenderer.on("hoshi:plugin-event", listener);
    return () => {
      ipcRenderer.removeListener("hoshi:plugin-event", listener);
    };
  },
  async openSettings() {
    await ipcRenderer.invoke("hoshi:open-settings");
  },
  async openWorkbench() {
    await ipcRenderer.invoke("hoshi:open-workbench");
  },
  async openAppBox() {
    await ipcRenderer.invoke("hoshi:open-app-box");
  },
  async openPluginPanel() {
    await ipcRenderer.invoke("hoshi:open-plugin-panel");
  },
  async listMcpServers() {
    return (await ipcRenderer.invoke("hoshi:list-mcp-servers")) as {
      name: string;
      command: string;
      args: string[];
      env: Record<string, string>;
      enabled: boolean;
      connected: boolean;
      toolNames: string[];
      lastError: string;
    }[];
  },
  async listMcpTemplates() {
    return (await ipcRenderer.invoke("hoshi:list-mcp-templates")) as {
      id: string;
      name: string;
      description: string;
      hints: string;
      command: string;
      args: string[];
      env: Record<string, string>;
    }[];
  },
  async upsertMcpServer(server: {
    name: string;
    command: string;
    args: string[];
    env: Record<string, string>;
    enabled?: boolean;
  }) {
    return (await ipcRenderer.invoke("hoshi:upsert-mcp-server", server)) as {
      ok: boolean;
      server: {
        name: string;
        command: string;
        args: string[];
        env: Record<string, string>;
        enabled: boolean;
        connected: boolean;
        toolNames: string[];
        lastError: string;
      } | null;
    };
  },
  async probeMcpServer(server: { name: string; command: string; args: string[]; env: Record<string, string> }) {
    return (await ipcRenderer.invoke("hoshi:probe-mcp-server", server)) as {
      ok: boolean;
      toolNames: string[];
      error: string;
    };
  },
  async setMcpEnabled(name: string, enabled: boolean) {
    return (await ipcRenderer.invoke("hoshi:set-mcp-enabled", { name, enabled })) as { ok: true };
  },
  async removeMcpServer(name: string) {
    return (await ipcRenderer.invoke("hoshi:remove-mcp-server", name)) as { ok: true };
  },
  async revealMcpConfig() {
    return (await ipcRenderer.invoke("hoshi:reveal-mcp-config")) as { ok: true };
  },
  async getWallpaper() {
    return (await ipcRenderer.invoke("hoshi:get-wallpaper")) as string;
  },
  async setWallpaper(dataUrl: string) {
    return (await ipcRenderer.invoke("hoshi:set-wallpaper", dataUrl)) as { ok: true };
  },
  async clearWallpaper() {
    return (await ipcRenderer.invoke("hoshi:clear-wallpaper")) as { ok: true };
  },
  async getWallpaperHistory() {
    return (await ipcRenderer.invoke("hoshi:get-wallpaper-history")) as Array<{ id: string; url: string }>;
  },
  async useWallpaperHistory(id: string) {
    return (await ipcRenderer.invoke("hoshi:use-wallpaper-history", id)) as { ok: true };
  },
  async setAvatar(mode: "sprite" | "live2d") {
    return (await ipcRenderer.invoke("hoshi:set-avatar", mode)) as HoshiSettings["appearance"];
  },
  async pickLive2dDir() {
    return (await ipcRenderer.invoke("hoshi:pick-live2d-dir")) as { ok: boolean; dir?: string };
  },
  async clearLive2dDir() {
    return (await ipcRenderer.invoke("hoshi:clear-live2d-dir")) as { ok: true };
  },
  async useLive2dDir(dir: string) {
    return (await ipcRenderer.invoke("hoshi:use-live2d-dir", dir)) as { ok: boolean };
  },
  async removeLive2dDir(dir: string) {
    return (await ipcRenderer.invoke("hoshi:remove-live2d-dir", dir)) as { ok: boolean };
  },
  async cursorPoint() {
    return (await ipcRenderer.invoke("hoshi:cursor-point")) as { x: number; y: number };
  },
  async live2dManifest(dir?: string) {
    return (await ipcRenderer.invoke("hoshi:live2d-manifest", dir)) as Live2dManifestResult;
  },
  async setLive2dMode(mode: "auto" | "emotion" | "vts") {
    return (await ipcRenderer.invoke("hoshi:set-live2d-mode", mode)) as HoshiSettings["appearance"];
  },
  async setAvatarScale(scale: number) {
    return (await ipcRenderer.invoke("hoshi:set-avatar-scale", scale)) as HoshiSettings["appearance"];
  },
  async playLive2dPreset(kind: "face" | "pose" | "motion", name: string) {
    return (await ipcRenderer.invoke("hoshi:play-live2d-preset", kind, name)) as { ok: boolean };
  },
  onLive2dPreset(handler: (kind: "face" | "pose" | "motion", name: string) => void) {
    ipcRenderer.on("hoshi:live2d-preset", (_event, kind: "face" | "pose" | "motion", name: string) => {
      handler(kind, name);
    });
  },
  async setLive2dAppearance(dir: string, names: string[]) {
    return (await ipcRenderer.invoke("hoshi:set-live2d-appearance", dir, names)) as {
      ok: boolean;
      appearance?: HoshiSettings["appearance"];
    };
  },
  async setLive2dFraming(mode: "auto" | "full" | "half") {
    return (await ipcRenderer.invoke("hoshi:set-live2d-framing", mode)) as {
      ok: boolean;
      appearance?: HoshiSettings["appearance"];
    };
  },
  async setLive2dAuto(dir: string, toggles: HoshiSettings["appearance"]["live2dAuto"][string]) {
    return (await ipcRenderer.invoke("hoshi:set-live2d-auto", dir, toggles)) as {
      ok: boolean;
      appearance?: HoshiSettings["appearance"];
    };
  },
  async workbenchIme(focused: boolean) {
    await ipcRenderer.invoke("hoshi:workbench-ime", focused);
  },
  onSettingsUpdated(handler: (settings: HoshiSettings) => void) {
    ipcRenderer.on("hoshi:settings-updated", (_event, settings: HoshiSettings) => {
      configCache = null;
      handler(settings);
    });
  },
  async listCharacters() {
    return (await ipcRenderer.invoke("hoshi:characters")) as CharacterSummary[];
  },
  async getCharacter(id: string) {
    return (await ipcRenderer.invoke("hoshi:character-get", id)) as
      | { ok: true; character: CharacterProfile }
      | { ok: false; error: string };
  },
  async updateCharacter(id: string, patch: Partial<CharacterProfile>) {
    return (await ipcRenderer.invoke("hoshi:character-update", id, patch)) as
      | { ok: true; character: CharacterProfile }
      | { ok: false; error: string };
  },
  async activateCharacter(id: string) {
    return (await ipcRenderer.invoke("hoshi:character-activate", id)) as
      | { ok: true; character: CharacterProfile }
      | { ok: false; error: string };
  },
  async createCharacter(name: string) {
    return (await ipcRenderer.invoke("hoshi:character-create", name)) as
      | { ok: true; character: CharacterProfile }
      | { ok: false; error: string };
  },
  async characterEmotions(id: string) {
    return (await ipcRenderer.invoke("hoshi:character-emotions", id)) as Emotion[];
  },
  async polishCharacterPrompt(text: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/character/persona-polish`, {
      method: "POST",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(70000)
    });
    const payload = (await response.json().catch(() => null)) as
      | { text?: string; message?: string }
      | null;
    if (!response.ok || !payload?.text) {
      throw new Error(payload?.message || `润色失败：HTTP ${response.status}`);
    }
    return payload.text;
  },
  async duplicateCharacter(id: string) {
    return (await ipcRenderer.invoke("hoshi:character-duplicate", id)) as
      | { ok: true; character: CharacterProfile }
      | { ok: false; error: string };
  },
  async characterStats(id: string) {
    return (await ipcRenderer.invoke("hoshi:character-stats", id)) as { sessions: number; memories: number };
  },
  async removeCharacter(id: string) {
    return (await ipcRenderer.invoke("hoshi:character-remove", id)) as
      | { ok: true; stats: { sessions: number; memories: number } }
      | { ok: false; error: string };
  },
  async importCharacterSprite() {
    return (await ipcRenderer.invoke("hoshi:character-import-sprite")) as
      | { ok: true; packId: string; missing: Emotion[]; ignored: string[] }
      | { ok: false; error?: string };
  },
  async importCharacterLive2d() {
    return (await ipcRenderer.invoke("hoshi:character-import-live2d")) as
      | { ok: true; pending: { dir: string; fingerprint: string; ownerId: string | null } }
      | { ok: false; error?: string };
  },
  async exportCharacterFile(id: string) {
    return (await ipcRenderer.invoke("hoshi:character-export-file", id)) as
      | { ok: true }
      | { ok: false; error?: string };
  },
  async importCharacterFile() {
    return (await ipcRenderer.invoke("hoshi:character-import-file")) as
      | { ok: true; character: CharacterProfile }
      | { ok: false; error?: string };
  },
  async listKbCollections() {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/kb/collections`, {
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`list kb collections failed: ${response.status}`);
    }
    return (await response.json()) as KnowledgeCollectionsResponse;
  },
  async createKbCollection(name: string, description?: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/kb/collections`, {
      method: "POST",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify({ name, description })
    });
    if (!response.ok) {
      throw new Error(`create kb collection failed: ${response.status}`);
    }
    return (await response.json()) as KnowledgeCollection;
  },
  async deleteKbCollection(id: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/kb/collections/${id}`, {
      method: "DELETE",
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`delete kb collection failed: ${response.status}`);
    }
    return (await response.json()) as { ok: true };
  },
  async patchKbCollection(id: string, patch: { enabled?: boolean }) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/kb/collections/${id}`, {
      method: "PATCH",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify(patch)
    });
    if (!response.ok) {
      throw new Error(`patch kb collection failed: ${response.status}`);
    }
    return (await response.json()) as KnowledgeCollection;
  },
  async listKbDocuments(collectionId: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/kb/collections/${collectionId}/documents`, {
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`list kb documents failed: ${response.status}`);
    }
    return (await response.json()) as KnowledgeDocumentsResponse;
  },
  async importKbDocument(collectionId: string, input: { title: string; text: string; sourceName?: string }) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/kb/collections/${collectionId}/documents`, {
      method: "POST",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify({ title: input.title, text: input.text, sourceName: input.sourceName })
    });
    if (!response.ok) {
      throw new Error(`import kb document failed: ${response.status}`);
    }
    return (await response.json()) as {
      doc: KnowledgeDocument;
      action: "created" | "updated" | "skipped";
    };
  },
  async retryKbDocument(id: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/kb/documents/${id}/retry`, {
      method: "POST",
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`retry kb document failed: ${response.status}`);
    }
    return (await response.json()) as KnowledgeDocument;
  },
  async deleteKbDocument(id: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/kb/documents/${id}`, {
      method: "DELETE",
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`delete kb document failed: ${response.status}`);
    }
    return (await response.json()) as { ok: true };
  },
  async setKbDocumentDisabled(id: string, disabled: boolean) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/kb/documents/${id}`, {
      method: "PATCH",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify({ disabled })
    });
    if (!response.ok) {
      throw new Error(`set kb document disabled failed: ${response.status}`);
    }
    return (await response.json()) as { ok: true };
  },
  async searchKb(query: string, collectionIds?: string[], includeTrace?: boolean) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/kb/search`, {
      method: "POST",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify({ query, collectionIds, includeTrace: includeTrace === true })
    });
    if (!response.ok) {
      throw new Error(`kb search failed: ${response.status}`);
    }
    return (await response.json()) as KnowledgeSearchTraceResponse | { hits: KnowledgeSearchHit[]; trace?: SearchTrace };
  },
  async listKbChunks(documentId: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/kb/documents/${documentId}/chunks?limit=100`, {
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`list kb chunks failed: ${response.status}`);
    }
    return (await response.json()) as { chunks: KnowledgeChunkItem[]; total: number };
  },
  async updateKbChunk(chunkId: string, text: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/kb/chunks/${chunkId}`, {
      method: "PATCH",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify({ text })
    });
    if (!response.ok) {
      throw new Error(`update kb chunk failed: ${response.status}`);
    }
    return (await response.json()) as { ok: true };
  },
  async reindexKb() {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/kb/reindex-all`, {
      method: "POST",
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`reindex kb failed: ${response.status}`);
    }
    return (await response.json()) as { chunks: number };
  },
  async listKbJobs() {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/kb/jobs`, {
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`list kb jobs failed: ${response.status}`);
    }
    return (await response.json()) as { jobs: KnowledgeJob[]; pending: number };
  },
  async rememberKbChunk(chunkId: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/kb/chunks/${encodeURIComponent(chunkId)}/remember`, {
      method: "POST",
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`remember kb chunk failed: ${response.status}`);
    }
    return (await response.json()) as MemoryItem;
  },
  async fetchUrl(url: string) {
    return (await ipcRenderer.invoke("hoshi:fetch-url", url)) as { text: string; contentType: string };
  },
  async fetchImage(url: string) {
    return (await ipcRenderer.invoke("hoshi:fetch-image", url)) as { mime: string; data: string };
  },
  async parseDocx(fileBase64: string) {
    return (await ipcRenderer.invoke("hoshi:parse-docx", fileBase64)) as { text: string };
  },
  async exportDb() {
    return (await ipcRenderer.invoke("hoshi:export-db")) as { ok: boolean; path?: string };
  },
  async captureScreen() {
    return (await ipcRenderer.invoke("hoshi:capture-screen")) as PetScreenShot;
  },
  async setScreenExcluded(on: boolean) {
    return (await ipcRenderer.invoke("hoshi:set-screen-excluded", on)) as { ok: boolean };
  },
  async putPetScreen(payload: { sessionId: string; mime: string; data: string; hash: string }) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/pet/screen`, {
      method: "POST",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify(payload)
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { message?: string } | null;
      throw new Error(body?.message || `screen upload failed: ${response.status}`);
    }
    return (await response.json()) as { ok: true; stored: boolean };
  },
  async glanceWillJoin(sessionId: string, message: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/pet/glance-join`, {
      method: "POST",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify({ sessionId, message })
    });
    if (!response.ok) {
      return false;
    }
    const body = (await response.json()) as { join?: boolean };
    return body.join === true;
  },
  async glance(sessionId: string, onEvent: (event: AgentEvent) => void) {
    const controller = new AbortController();
    glanceController?.abort();
    glanceController = controller;
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/pet/glance`, {
      method: "POST",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify({ sessionId }),
      signal: controller.signal
    });
    if (!response.ok || !response.body) {
      throw new Error(`glance request failed: ${response.status}`);
    }
    const decoder = new TextDecoder();
    const reader = response.body.getReader();
    let pending = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      pending += decoder.decode(value, { stream: true });
      const chunks = pending.split("\n\n");
      pending = chunks.pop() ?? "";
      for (const chunk of chunks) {
        for (const event of parseSseChunk(`${chunk}\n\n`)) {
          onEvent(event);
        }
      }
    }
  },
  async chat(
    payload: {
      message: string;
      sessionId: string;
      workspace?: "desk";
      images?: Array<{ mime: string; data: string }>;
    },
    onEvent: (event: AgentEvent) => void
  ) {
    if (activeController) {
      activeController.abort();
    }
    activeController = new AbortController();

    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/chat`, {
      method: "POST",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
      signal: activeController.signal
    });

    if (!response.ok || !response.body) {
      throw new Error(`chat request failed: ${response.status}`);
    }

    const decoder = new TextDecoder();
    const reader = response.body.getReader();
    let pending = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      pending += decoder.decode(value, { stream: true });
      const chunks = pending.split("\n\n");
      pending = chunks.pop() ?? "";
      for (const chunk of chunks) {
        for (const event of parseSseChunk(`${chunk}\n\n`)) {
          onEvent(event);
        }
      }
    }
  },
  abortGlance() {
    glanceController?.abort();
    glanceController = null;
  },
  async petScreenLimits() {
    return (await ipcRenderer.invoke("hoshi:pet-screen-limits")) as { intervalMs: number; cooldownMs: number };
  },
  abortChat() {
    activeController?.abort();
  },
  async listSessions(
    kind: SessionKind = "chat",
    scope: "character" | "all" = "character",
    offset = 0,
    limit = 30
  ) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(
      `${config.agentBaseUrl}/v1/sessions?kind=${encodeURIComponent(kind)}&scope=${scope}&offset=${offset}&limit=${limit}`,
      {
        headers: agentHeaders(config)
      }
    );
    if (!response.ok) {
      throw new Error(`list sessions failed: ${response.status}`);
    }
    const data = (await response.json()) as { sessions: SessionItem[] };
    return data.sessions;
  },
  async createSession(title?: string, kind: SessionKind = "chat") {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/sessions`, {
      method: "POST",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify({ title, kind })
    });
    if (!response.ok) {
      throw new Error(`create session failed: ${response.status}`);
    }
    return (await response.json()) as SessionItem;
  },
  async deleteSession(sessionId: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/sessions/${sessionId}`, {
      method: "DELETE",
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`delete session failed: ${response.status}`);
    }
  },
  async listSessionMessages(sessionId: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/sessions/${sessionId}/messages`, {
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`list session messages failed: ${response.status}`);
    }
    return (await response.json()) as SessionMessagesResponse;
  },
  async listMessageImages(sessionId: string, messageId: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(
      `${config.agentBaseUrl}/v1/sessions/${sessionId}/messages/${messageId}/images`,
      { headers: agentHeaders(config) }
    );
    if (!response.ok) {
      throw new Error(`list message images failed: ${response.status}`);
    }
    return (await response.json()) as { images: Array<{ mime: string; data: string }> };
  },
  async listCanvas(sessionId: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(
      `${config.agentBaseUrl}/v1/canvas?sessionId=${encodeURIComponent(sessionId)}`,
      { headers: agentHeaders(config) }
    );
    if (!response.ok) {
      throw new Error(`list canvas failed: ${response.status}`);
    }
    return (await response.json()) as { items: CanvasItem[] };
  },
  async listCanvasSnapshots(sessionId: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(
      `${config.agentBaseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/canvas-snapshots`,
      { headers: agentHeaders(config) }
    );
    if (!response.ok) {
      throw new Error(`list canvas snapshots failed: ${response.status}`);
    }
    return (await response.json()) as CanvasSnapshotListResponse;
  },
  async patchCanvas(
    id: string,
    patch: { x?: number; y?: number; w?: number; h?: number; z?: number },
    sessionId?: string
  ) {
    const config = await hoshiApi.getConfig();
    const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
    const response = await fetch(`${config.agentBaseUrl}/v1/canvas/${encodeURIComponent(id)}${qs}`, {
      method: "PATCH",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify(patch)
    });
    if (!response.ok) {
      throw new Error(`patch canvas failed: ${response.status}`);
    }
    return (await response.json()) as CanvasItem;
  },
  async deleteCanvasItem(id: string, sessionId?: string) {
    const config = await hoshiApi.getConfig();
    const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
    const response = await fetch(`${config.agentBaseUrl}/v1/canvas/${encodeURIComponent(id)}${qs}`, {
      method: "DELETE",
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`delete canvas failed: ${response.status}`);
    }
  },
  async restoreCanvas(sessionId: string, turnId: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/canvas/restore`, {
      method: "POST",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify({ sessionId, turnId })
    });
    if (!response.ok) {
      throw new Error(`restore canvas failed: ${response.status}`);
    }
    return (await response.json()) as { items: CanvasItem[] };
  },
  async reorderCanvas(sessionId: string, ids: string[]) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/canvas/reorder`, {
      method: "POST",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify({ sessionId, ids })
    });
    if (!response.ok) {
      throw new Error(`reorder canvas failed: ${response.status}`);
    }
    return (await response.json()) as { items: CanvasItem[] };
  },
  async getUsage() {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/usage`, {
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`get usage failed: ${response.status}`);
    }
    return (await response.json()) as UsageSummaryResponse;
  },
  async listMemories() {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/memories`, {
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`list memories failed: ${response.status}`);
    }
    return (await response.json()) as MemoryListResponse;
  },
  async deleteMemory(id: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/memories/${id}`, {
      method: "DELETE",
      headers: agentHeaders(config)
    });
    if (!response.ok) {
      throw new Error(`delete memory failed: ${response.status}`);
    }
  },
  async updateMemory(id: string, text: string) {
    const config = await hoshiApi.getConfig();
    const response = await fetch(`${config.agentBaseUrl}/v1/memories/${id}`, {
      method: "PATCH",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify({ text })
    });
    if (!response.ok) {
      throw new Error(`update memory failed: ${response.status}`);
    }
    return (await response.json()) as MemoryItem;
  },
  async transcribe(audioWavBase64: string, sessionId?: string) {
    if (transcribeController) {
      transcribeController.abort();
    }
    transcribeController = new AbortController();
    const config = await hoshiApi.getConfig();
    const timeout = AbortSignal.timeout(25000);
    const signal =
      typeof AbortSignal.any === "function"
        ? AbortSignal.any([transcribeController.signal, timeout])
        : transcribeController.signal;
    const response = await fetch(`${config.agentBaseUrl}/v1/transcribe`, {
      method: "POST",
      headers: agentHeaders(config, { "Content-Type": "application/json" }),
      body: JSON.stringify({ audioWavBase64, sessionId }),
      signal
    });
    if (!response.ok) {
      let extra = `${response.status}`;
      try {
        const err = (await response.json()) as { message?: string };
        if (err.message) {
          extra = `${response.status} ${err.message}`;
        }
      } catch {
        // ignore
      }
      throw new Error(`transcribe failed: ${extra}`);
    }
    const data = (await response.json()) as { text?: string };
    return (data.text ?? "").trim();
  }
};

contextBridge.exposeInMainWorld("hoshi", hoshiApi);

export type HoshiApi = typeof hoshiApi;
