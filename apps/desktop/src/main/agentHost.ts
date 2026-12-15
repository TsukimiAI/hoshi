export type AgentStartConfig = {
  personaPath: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  databasePath: string;
  pluginsDir: string;
  mcpPath: string;
  pathEnv: string;
  appVersion?: string;
  mcpOwner?: string;
};

export type AgentCallName =
  | "applySettings"
  | "setPersona"
  | "setVoice"
  | "setActiveCharacter"
  | "characterDataStats"
  | "deleteCharacterData"
  | "executePluginTool"
  | "listMcpServers"
  | "reloadMcp"
  | "close";

export type AgentTransport = {
  post(message: unknown): void;
  onMessage(handler: (message: unknown) => void): void;
  onExit(handler: () => void): void;
  kill(): void;
};

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

type Job = {
  method: AgentCallName;
  args: unknown;
  pending: Pending;
};

const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 30_000;

export type AgentHost = {
  start(): void;
  release(): void;
  applySettings(settings: unknown): Promise<unknown>;
  setPersona(persona: unknown): Promise<unknown>;
  setVoice(voice: unknown): Promise<unknown>;
  setActiveCharacter(info: unknown): Promise<unknown>;
  characterDataStats(id: string): Promise<unknown>;
  deleteCharacterData(id: string): Promise<unknown>;
  executePluginTool(pluginId: string, toolId: string, args: Record<string, unknown>): Promise<unknown>;
  listMcpServers(): Promise<unknown>;
  reloadMcp(): Promise<unknown>;
  close(): Promise<void>;
  getBaseUrl(): string;
  getToken(): string;
};

export function createAgentHost(input: {
  open: () => AgentTransport;
  config: AgentStartConfig;
  hostCall: (method: string, args: unknown) => Promise<unknown>;
  onPublished: (url: string, token: string) => void;
  beforeOpen?: () => Promise<void>;
}): AgentHost {
  let generation = 0;
  let seq = 0;
  let transport: AgentTransport | null = null;
  let queue: Job[] = [];
  let inflight: { id: string; job: Job; generation: number } | null = null;
  let phase: "down" | "boot" | "flush" | "live" = "down";
  let ready: { url: string; token: string } | null = null;
  let baseUrl = "";
  let token = "";
  let allowRestart = true;
  let released = false;
  let openedOnce = false;
  const restartTimes: number[] = [];
  let lastSettings: unknown;
  let lastPersona: unknown;
  let lastVoice: unknown;
  let lastVoiceSet = false;
  let lastCharacter: unknown;

  function rejectAll(error: Error): void {
    const current = inflight;
    inflight = null;
    current?.job.pending.reject(error);
    const pending = queue;
    queue = [];
    for (const job of pending) {
      job.pending.reject(error);
    }
  }

  function clearEndpoint(): void {
    baseUrl = "";
    token = "";
  }

  function maybePublish(): void {
    if (!released || phase !== "flush" || inflight || queue.length > 0 || !ready) {
      return;
    }
    baseUrl = ready.url;
    token = ready.token;
    phase = "live";
    input.onPublished(baseUrl, token);
  }

  function pump(): void {
    if ((phase !== "flush" && phase !== "live") || inflight || !transport) {
      return;
    }
    const job = queue.shift();
    if (!job) {
      maybePublish();
      return;
    }
    const id = `${generation}:${++seq}`;
    inflight = { id, job, generation };
    transport.post({ type: "call", id, generation, method: job.method, args: job.args });
  }

  function enqueue(method: AgentCallName, args: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      queue.push({ method, args, pending: { resolve, reject } });
      pump();
    });
  }

  function remember(method: AgentCallName, args: unknown): void {
    if (method === "applySettings") lastSettings = args;
    if (method === "setPersona") lastPersona = args;
    if (method === "setVoice") {
      lastVoice = args;
      lastVoiceSet = true;
    }
    if (method === "setActiveCharacter") lastCharacter = args;
  }

  function prependSnapshot(): void {
    const jobs: Array<{ method: AgentCallName; args: unknown }> = [];
    if (lastSettings !== undefined) jobs.push({ method: "applySettings", args: lastSettings });
    if (lastPersona !== undefined) jobs.push({ method: "setPersona", args: lastPersona });
    if (lastCharacter !== undefined) jobs.push({ method: "setActiveCharacter", args: lastCharacter });
    if (lastVoiceSet) jobs.push({ method: "setVoice", args: lastVoice });
    for (const job of jobs) {
      queue.push({
        method: job.method,
        args: job.args,
        pending: { resolve: () => undefined, reject: () => undefined }
      });
    }
  }

  function attach(child: AgentTransport, gen: number): void {
    child.onMessage((raw) => {
      if (gen !== generation) return;
      const msg = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      if (msg.type === "ready") {
        ready = { url: `http://127.0.0.1:${Number(msg.port)}`, token: String(msg.token ?? "") };
        phase = "flush";
        if (openedOnce && queue.length === 0) prependSnapshot();
        openedOnce = true;
        pump();
        return;
      }
      if (msg.type === "result") {
        const id = String(msg.id ?? "");
        if (!inflight || inflight.id !== id || inflight.generation !== gen) return;
        const job = inflight.job;
        inflight = null;
        if (msg.ok === true) job.pending.resolve(msg.value);
        else job.pending.reject(new Error(String(msg.error ?? "agent 调用失败")));
        pump();
        return;
      }
      if (msg.type !== "host") return;
      const id = String(msg.id ?? "");
      void input.hostCall(String(msg.method ?? ""), msg.args).then(
        (value) => {
          if (gen !== generation || transport !== child) return;
          child.post({ type: "host-result", id, generation: gen, ok: true, value });
        },
        (error: unknown) => {
          if (gen !== generation || transport !== child) return;
          child.post({
            type: "host-result",
            id,
            generation: gen,
            ok: false,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      );
    });
    child.onExit(() => {
      if (gen !== generation) return;
      transport = null;
      ready = null;
      phase = "down";
      clearEndpoint();
      rejectAll(new Error("agent 进程已退出"));
      const restart = (): void => {
        if (!allowRestart) return;
        const now = Date.now();
        while (restartTimes.length > 0 && now - restartTimes[0] > RESTART_WINDOW_MS) restartTimes.shift();
        if (restartTimes.length >= MAX_RESTARTS) return;
        restartTimes.push(now);
        openChild();
      };
      if (!input.beforeOpen) {
        restart();
        return;
      }
      void input.beforeOpen().finally(restart);
    });
  }

  function openChild(): void {
    if (transport) return;
    generation += 1;
    const gen = generation;
    const child = input.open();
    transport = child;
    phase = "boot";
    ready = null;
    attach(child, gen);
    child.post({ type: "start", generation: gen, config: input.config });
  }

  function call(method: AgentCallName, args: unknown): Promise<unknown> {
    remember(method, args);
    return enqueue(method, args);
  }

  return {
    start() {
      allowRestart = true;
      if (!transport) openChild();
    },
    release() {
      released = true;
      maybePublish();
    },
    applySettings: (settings) => call("applySettings", settings),
    setPersona: (persona) => call("setPersona", persona),
    setVoice: (voice) => call("setVoice", voice),
    setActiveCharacter: (info) => call("setActiveCharacter", info),
    characterDataStats: (id) => call("characterDataStats", id),
    deleteCharacterData: (id) => call("deleteCharacterData", id),
    executePluginTool: (pluginId, toolId, args) => call("executePluginTool", { pluginId, toolId, args }),
    listMcpServers: () => call("listMcpServers", null),
    reloadMcp: () => call("reloadMcp", null),
    async close() {
      allowRestart = false;
      if (!transport) return;
      try {
        await call("close", null);
      } catch {
        /* 进程先退出了 */
      }
      transport?.kill();
    },
    getBaseUrl: () => baseUrl,
    getToken: () => token
  };
}
