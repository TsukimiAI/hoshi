import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { AgentRuntime } from "./runtime";
import { loadPersona, type PersonaConfig } from "./persona";
import { OpenAiCompatClient } from "./llm/openai";
import type {
  ChatSettings,
  HoshiSettings,
  PluginListResponse,
  VoiceSettings
} from "@hoshi/shared";
import {
  BUILTIN_CHARACTER_ID,
  DEFAULT_HOSHI_SETTINGS,
  NEUTRAL_USER_TITLE,
  type MemoryListResponse
} from "@hoshi/shared";
import { httpAuthorized } from "./agentAuth";
import { sanitizeFactText } from "./memory/extract";
import { PluginRegistry } from "./plugins/registry";
import { CompositePluginHost } from "./plugins/composite";
import { McpPluginHost } from "./plugins/mcpHost";
import { dirname, join } from "node:path";
import { migrateDb, openDatabase } from "./storage/db";
import { MemoryRepo } from "./storage/memoryRepo";
import { SessionRepo } from "./storage/sessionRepo";
import { ChatImageStore } from "./chatImages";
import { PetScreenSlot, freshPetScreen } from "./petScreen/slot";
import { matchGlanceInterval } from "./petScreen/content";
import { buildSessionContext, type SessionContext } from "./sessionContext";
import { attachVoiceGateway, voiceSessionCount } from "./voice/attach";
import { attachTtsGateway } from "./voice/ttsGateway";
import { warmTts } from "./voice/ttsSession";
import { applyGsvWeights } from "./voice/gptSovits";
import { OpenAiCompatEmbedding } from "./knowledge/embedding";
import { KnowledgeService } from "./knowledge/service";
import { KnowledgeToolHost } from "./knowledge/tool";
import { CanvasRepo } from "./storage/canvasRepo";
import { CanvasToolHost } from "./canvas/tool";
import { WebToolHost, createVisionSearch, resolveDeepseekSearchKey } from "./web/tool";
import { VisionService } from "./vision/service";
import { ExpressionService } from "./expression";
import { DashScopeRerank } from "./knowledge/rerank";
import { rewriteQuery } from "./knowledge/queryRewrite";
import type { AgentRouteCtx } from "./serverHttp";
import { readBody, resolveChatDeskMode, writeJson } from "./serverHttp";
import { handleSessions } from "./serverSessions";
import { handleCharacter } from "./serverCharacter";
import { handleCanvas } from "./serverCanvas";
import { handleKb } from "./serverKb";
import { handlePet } from "./serverPet";
import { handleChat } from "./serverChat";

export { resolveChatDeskMode };

export interface AgentServerConfig {
  personaPath: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  databasePath: string;
  pluginsDir: string;
  mcpPath: string;
  pathEnv: string;
  storageDir?: string;
  onPluginKvSet?: (pluginId: string, key: string, value: string) => void;
  openExternal?: (target: string) => Promise<string>;
  listApps?: () => Promise<import("./plugins/types").HostAppInfo[]>;
  pickFiles?: (opts?: import("./plugins/types").PluginPickOpts) => Promise<string[]>;
  pluginCaps?: import("./plugins/registry").PluginRuntimeCaps;
  isolatedRun?: import("./plugins/registry").IsolatedRunFn;
}

export function createAgentServer(config: AgentServerConfig) {
  const persona = loadPersona(config.personaPath);
  let personaState = persona;
  let activeCharacter = {
    id: BUILTIN_CHARACTER_ID,
    name: persona.name,
    userTitle: NEUTRAL_USER_TITLE
  };
  const plugins = new PluginRegistry(
    config.pluginsDir,
    config.storageDir,
    config.onPluginKvSet,
    config.openExternal,
    config.listApps,
    config.pickFiles,
    config.pluginCaps,
    config.isolatedRun
  );
  const mcp = new McpPluginHost(config.mcpPath, config.pathEnv);
  let lastSettings: HoshiSettings = { ...DEFAULT_HOSHI_SETTINGS };
  plugins.reload(lastSettings);
  const db = openDatabase(config.databasePath);
  migrateDb(db);
  const imageStore =
    config.databasePath === ":memory:"
      ? undefined
      : new ChatImageStore(join(dirname(config.databasePath), "chat-images"));
  const repo = new SessionRepo(db, imageStore);
  const petSlot = new PetScreenSlot();
  const turnWithInterval = async (
    sessionId: string,
    message: string,
    kind: "chat" | "desk",
    ordinary: SessionContext
  ): Promise<{ history: SessionContext["history"]; lookback?: SessionContext["lookback"]; intervalId: string | null }> => {
    const intervalId = matchGlanceInterval({
      enabled: lastSettings.screen.enabled,
      kind,
      sessionId,
      message,
      now: Date.now(),
      open: petSlot.openInterval()
    });
    if (!intervalId) {
      return { history: ordinary.history, lookback: ordinary.lookback, intervalId: null };
    }
    const rows = await repo.listMessages(sessionId, 400);
    if (petSlot.openInterval()?.id !== intervalId) {
      return { history: ordinary.history, lookback: ordinary.lookback, intervalId: null };
    }
    petSlot.touchInterval(Date.now());
    // 区间里的搭话被普通历史挡在外面；接话要看得见那句，所以追加，不替换整段历史。
    const seen = new Set(ordinary.messageIds);
    const joined = rows.filter((row) => row.intervalId === intervalId && !seen.has(row.id));
    return {
      history: [...ordinary.history, ...SessionRepo.toPromptHistory(joined)],
      lookback: ordinary.lookback,
      intervalId
    };
  };
  const ready = Promise.resolve();
  const authToken = randomUUID();
  const llm = new OpenAiCompatClient(
    {
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      model: config.model
    },
    (row) => {
      void ready.then(() => repo.insertUsage(row)).catch((error) => {
        console.error(
          JSON.stringify({
            src: "hoshi.usage",
            ok: false,
            message: error instanceof Error ? error.message : "insert failed"
          })
        );
      });
    }
  );
  const embedding = new OpenAiCompatEmbedding(llm, () => ({
    model: lastSettings.knowledge.embedding.model,
    apiKey: lastSettings.knowledge.embedding.apiKey,
    baseUrl: lastSettings.knowledge.embedding.baseUrl
  }));
  const memoryRepo = new MemoryRepo(db, embedding, () => activeCharacter.id);
  void memoryRepo.backfillEmbeddings().catch(() => undefined);
  const rerankApiKey = lastSettings.knowledge.rerank.apiKey || lastSettings.model.apiKey;
  const rerank = rerankApiKey
    ? new DashScopeRerank(() => ({
        apiKey: rerankApiKey,
        baseUrl: lastSettings.knowledge.rerank.baseUrl,
        model: lastSettings.knowledge.rerank.model
      }))
    : undefined;
  const rewriteQueryFn = (query: string, mode: "rewrite" | "multi"): Promise<string[]> =>
    rewriteQuery(
      (messages) =>
        llm.completeChat(messages, [], { timeoutMs: 15000, enableSearch: false }).then((r) => r.content),
      query,
      mode
    );
  const knowledgeService = new KnowledgeService(db, embedding, lastSettings.knowledge, rerank, rewriteQueryFn);
  const knowledgeHost = new KnowledgeToolHost(knowledgeService);
  const canvasRepo = new CanvasRepo(db);
  const canvasHost = new CanvasToolHost(canvasRepo);
  const webHost = new WebToolHost(
    () =>
      resolveDeepseekSearchKey({
        deepseekApiKey: lastSettings.chat.deepseekApiKey
      }),
    undefined,
    undefined,
    () => ({
      baseUrl: lastSettings.chat.searchBaseUrl,
      model: lastSettings.chat.searchModel
    })
  );
  const pluginHost = new CompositePluginHost([plugins, mcp, knowledgeHost, webHost, canvasHost]);
  const vision = new VisionService({
    llm,
    getSettings: () => lastSettings,
    search: createVisionSearch(webHost)
  });
  const expression = new ExpressionService({
    llm,
    getSettings: () => lastSettings,
    getPersona: () => personaState
  });
  const runtime = new AgentRuntime({
    persona: personaState,
    llm,
    plugins: pluginHost,
    vision,
    expression
  });
  let chatSettings: ChatSettings = { ...DEFAULT_HOSHI_SETTINGS.chat };
  /** 主进程按当前角色合并后的声线；null 表示尚未下发，用全局设置。 */
  let voiceOverride: VoiceSettings | null = null;
  const getVoiceSettings = (): VoiceSettings => voiceOverride ?? lastSettings.voice;

  const applyVoiceProfile = (voice: VoiceSettings): void => {
    if (
      voice.ttsBackend === "gpt-sovits" &&
      voiceSessionCount() === 0 &&
      (voice.gsvGptWeights.trim() || voice.gsvSovitsWeights.trim())
    ) {
      void applyGsvWeights(voice)
        .catch((error) => {
          console.error(
            JSON.stringify({
              src: "hoshi.voice",
              phase: "gsv_weights_save",
              ok: false,
              message: error instanceof Error ? error.message : "gsv weights failed"
            })
          );
        })
        // 换权重后参考音频的 prompt 缓存也变了，顺手重新预热。
        .then(() => {
          if (voiceSessionCount() === 0) {
            void warmTts(voice);
          }
        });
    }
  };

  const setPersona = (next: PersonaConfig): void => {
    personaState = next;
    runtime.setPersona(next);
  };

  const setActiveCharacter = (info: {
    id: string;
    name: string;
    userTitle: string;
  }): void => {
    activeCharacter = {
      id: info.id.trim() || BUILTIN_CHARACTER_ID,
      name: info.name.trim() || info.id,
      userTitle: info.userTitle.trim() || NEUTRAL_USER_TITLE
    };
  };

  const setVoice = (voice: VoiceSettings | null): void => {
    voiceOverride = voice;
    applyVoiceProfile(getVoiceSettings());
  };

  const applySettings = (settings: HoshiSettings): void => {
    llm.updateConfig({
      apiKey: settings.model.apiKey,
      baseUrl: settings.model.baseUrl,
      model: settings.model.model
    });
    chatSettings = { ...settings.chat };
    lastSettings = settings;
    if (!settings.screen.enabled) {
      petSlot.clearPixels();
      petSlot.clearInterval();
    }
    knowledgeService.applySettings(settings.knowledge);
    plugins.reload(settings);
    void mcp.reload();
    runtime.setReferenceSites(settings.chat.referenceSites);
    applyVoiceProfile(getVoiceSettings());
    // 人设输出层是可选链路：这里留一行，配置没生效时不用猜是开关还是模型名的问题。
    console.error(
      JSON.stringify({
        src: "hoshi.expression",
        phase: "settings",
        enabled: settings.expression.enabled,
        model: settings.expression.model.trim() || null
      })
    );
  };

  const routeCtx: AgentRouteCtx = {
    repo,
    memoryRepo,
    knowledgeService,
    knowledgeHost,
    canvasRepo,
    canvasHost,
    webHost,
    runtime,
    llm,
    vision,
    getPersona: () => personaState,
    getActiveCharacter: () => activeCharacter,
    petSlot,
    plugins,
    getSettings: () => lastSettings,
    getChatSettings: () => chatSettings,
    getVoiceSettings,
    turnWithInterval
  };

  const server = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    try {
      await ready;
    } catch (error) {
      const payload = {
        error: "db_migration_failed",
        message: error instanceof Error ? error.message : "unknown error"
      };
      writeJson(res, url.pathname === "/healthz" ? 503 : 500, payload);
      return;
    }

    if (url.pathname === "/healthz") {
      writeJson(res, 200, { ok: true });
      return;
    }

    if (!httpAuthorized(req, authToken)) {
      writeJson(res, 401, { error: "unauthorized" });
      return;
    }

    try {
    if (method === "GET" && url.pathname === "/v1/plugins") {
      plugins.reload(lastSettings);
      const data: PluginListResponse = { plugins: plugins.list() };
      writeJson(res, 200, data);
      return;
    }

    if (method === "GET" && url.pathname === "/v1/memories") {
      const status = url.searchParams.get("status");
      const memories =
        status === "superseded" ? await memoryRepo.listSuperseded() : await memoryRepo.listActive();
      const data: MemoryListResponse = { memories };
      writeJson(res, 200, data);
      return;
    }

    const memoryRestore = url.pathname.match(/^\/v1\/memories\/([0-9a-fA-F-]+)\/restore$/);
    if (method === "POST" && memoryRestore) {
      const restored = await memoryRepo.restore(memoryRestore[1]);
      if (!restored) {
        writeJson(res, 404, { error: "memory_not_found" });
        return;
      }
      writeJson(res, 200, restored);
      return;
    }

    const memoryMatch = url.pathname.match(/^\/v1\/memories\/([0-9a-fA-F-]+)$/);
    if (memoryMatch && (method === "DELETE" || method === "PATCH")) {
      const id = memoryMatch[1];
      if (method === "DELETE") {
        const deleted = await memoryRepo.supersede(id);
        if (!deleted) {
          writeJson(res, 404, { error: "memory_not_found" });
          return;
        }
        writeJson(res, 200, { ok: true });
        return;
      }
      const patch = await readBody<{ text?: string }>(req, res);
      if (!patch) {
        return;
      }
      const text = sanitizeFactText(patch.text ?? "");
      if (!text) {
        writeJson(res, 400, { error: "invalid_memory_text" });
        return;
      }
      const updated = await memoryRepo.updateText(id, text, { acked: true });
      if (!updated) {
        writeJson(res, 404, { error: "memory_not_found" });
        return;
      }
      writeJson(res, 200, updated);
      return;
    }

    if (await handleSessions(routeCtx, req, res, method, url)) {
      return;
    }
    if (await handleCanvas(routeCtx, req, res, method, url)) {
      return;
    }
    if (await handleKb(routeCtx, req, res, method, url)) {
      return;
    }
    if (await handleCharacter(routeCtx, req, res, method, url)) {
      return;
    }
    if (await handlePet(routeCtx, req, res, method, url)) {
      return;
    }
    await handleChat(routeCtx, req, res, method, url);
    } catch (error) {
      if (!res.headersSent) {
        writeJson(res, 500, {
          error: "internal",
          message: error instanceof Error ? error.message : "unknown error"
        });
      }
    }
  });

  attachVoiceGateway(server, {
    ready,
    authToken,
    getLlm: () => llm,
    getRuntime: () => runtime,
    getChatSettings: () => chatSettings,
    getVoiceSettings,
    getSettings: () => lastSettings,
    getActiveCharacter: () => activeCharacter,
    repo,
    memoryRepo,
    buildHistory: (sessionId) => buildSessionContext(repo, sessionId, chatSettings, llm),
    applyGlanceInterval: (sessionId, message, kind, ordinary) =>
      turnWithInterval(sessionId, message, kind, ordinary),
    takeScreen: (sessionId) =>
      freshPetScreen({
        enabled: lastSettings.screen.enabled,
        kind: "chat",
        sessionId,
        now: Date.now(),
        slot: petSlot
      }),
    screenEnabled: () => lastSettings.screen.enabled
  });
  attachTtsGateway(server, {
    authToken,
    getLlm: () => llm,
    getVoiceSettings
  });

  const characterDataStats = async (
    characterId: string
  ): Promise<{ sessions: number; memories: number }> => {
    const sessions = repo.listSessionIdsForCharacter(characterId).length;
    const memories = await memoryRepo.countByCharacter(characterId);
    return { sessions, memories };
  };

  const deleteCharacterData = async (
    characterId: string
  ): Promise<{ sessions: number; memories: number }> => {
    const ids = repo.listSessionIdsForCharacter(characterId);
    for (const sessionId of ids) {
      await repo.deleteSession(sessionId);
      canvasRepo.deleteBySession(sessionId);
      petSlot.clearIfSession(sessionId);
    }
    const memories = await memoryRepo.deleteByCharacter(characterId);
    return { sessions: ids.length, memories };
  };

  return {
    server,
    persona: personaState,
    applySettings,
    setPersona,
    setVoice,
    setActiveCharacter,
    getPersona: () => personaState,
    getActiveCharacter: () => activeCharacter,
    getVoiceSettings,
    characterDataStats,
    deleteCharacterData,
    authToken,
    mcpReady: mcp.reload(),
    close: () => {
      mcp.stop();
    },
    executeByPluginId: (pluginId: string, args: Record<string, unknown>) => plugins.executeByPluginId(pluginId, args),
    listMcpServers: () => mcp.snapshot(),
    reloadMcp: () => mcp.reload()
  };
}
