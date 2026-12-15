import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import {
  isPluginId,
  parsePluginManifest,
  satisfiesHoshiVersion,
  type HoshiSettings,
  type PluginContributes,
  type PluginManifest,
  type PluginPermission
} from "@hoshi/shared";

const REPO_OWNER = "TsukimiAI";
const REPO_NAME = "hoshi-plugins";
const REPO_BASE = `https://github.com/${REPO_OWNER}/${REPO_NAME}`;
const API_BASE = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}`;
const RAW_BASE = `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}`;
const MAX_FILES = 200;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 12 * 1024 * 1024;
const ROLLBACK_LIMIT = 5;

export type WorkshopUrlSource =
  | { kind: "tree"; ref: string; pluginId: string; url: string }
  | { kind: "pull"; number: number; url: string };

export function parseWorkshopUrl(raw: string): { ok: true; source: WorkshopUrlSource } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, error: "地址无效，请粘贴 hoshi-plugins 仓库的插件地址" };
  }
  if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "github.com") {
    return { ok: false, error: "只支持 https://github.com/TsukimiAI/hoshi-plugins 的地址" };
  }
  const basePath = `/${REPO_OWNER}/${REPO_NAME}`;
  const pathname = url.pathname.replace(/\/+$/, "");
  if (!pathname.startsWith(`${basePath}/`)) {
    return { ok: false, error: "只支持 TsukimiAI/hoshi-plugins 仓库的插件地址" };
  }
  const rest = pathname.slice(basePath.length + 1);
  const pullMatch = /^pull\/(\d+)$/.exec(rest);
  if (pullMatch) {
    const number = Number(pullMatch[1]);
    if (!Number.isSafeInteger(number) || number <= 0) {
      return { ok: false, error: "PR 编号无效" };
    }
    return {
      ok: true,
      source: { kind: "pull", number, url: `${REPO_BASE}/pull/${number}` }
    };
  }
  if (rest.startsWith("tree/")) {
    const tail = rest.slice("tree/".length);
    const marker = tail.lastIndexOf("/plugins/");
    if (marker <= 0) {
      return { ok: false, error: "请粘贴具体插件目录地址：/tree/<分支>/plugins/<插件id>" };
    }
    const ref = tail.slice(0, marker).trim();
    const pluginId = tail.slice(marker + "/plugins/".length).trim();
    if (!ref || ref.includes("..") || /[%\\\s]/.test(ref)) {
      return { ok: false, error: "分支或标签无效" };
    }
    if (!isPluginId(pluginId) || pluginId.includes("/")) {
      return { ok: false, error: "插件 id 无效" };
    }
    return {
      ok: true,
      source: {
        kind: "tree",
        ref,
        pluginId,
        url: `${REPO_BASE}/tree/${ref}/plugins/${pluginId}`
      }
    };
  }
  return {
    ok: false,
    error: "支持格式：/tree/<分支或标签>/plugins/<id> 或 /pull/<编号>"
  };
}

export interface RegistryPluginEntry {
  id: string;
  name?: string;
  description?: string;
  author?: string;
  version: string;
  path?: string;
  hoshi?: string;
  permissions?: PluginPermission[];
  contributes?: Partial<PluginContributes>;
  files: Record<string, string>;
}

export interface WorkshopRegistry {
  schemaVersion: number;
  generatedAt?: string;
  plugins: RegistryPluginEntry[];
}

export interface WorkshopCandidate {
  id: string;
  path: string;
  manifest: PluginManifest;
  commit: string;
  sourceRef: string;
  preview: boolean;
  hashes: Record<string, string>;
  registryVersion?: string;
}

export interface WorkshopPreview {
  url: string;
  commit: string;
  sourceRef: string;
  preview: boolean;
  candidates: WorkshopCandidate[];
  registryVersion?: string;
}

export interface WorkshopInstalledRecord {
  id: string;
  name: string;
  version: string;
  sourceUrl: string;
  sourceRef: string;
  commit: string;
  preview: boolean;
  installedAt: number;
  permissions: PluginPermission[];
  hoshi?: string;
  hashes: Record<string, string>;
  rollback: WorkshopRollbackEntry[];
}

export interface WorkshopRollbackEntry {
  id: string;
  name: string;
  version: string;
  sourceUrl: string;
  sourceRef: string;
  commit: string;
  preview: boolean;
  installedAt: number;
  permissions: PluginPermission[];
  hoshi?: string;
  hashes: Record<string, string>;
  backupDir: string;
}

interface WorkshopState {
  schemaVersion: number;
  installed: Record<string, WorkshopInstalledRecord>;
}

type FetchedFile = { content: Buffer; sha256: string; size: number };

type TreeFile = { path: string; size: number; mode: string };

type CandidateResolved = {
  id: string;
  path: string;
  manifest: PluginManifest;
  commit: string;
  sourceRef: string;
  preview: boolean;
  registryVersion?: string;
  files?: Map<string, FetchedFile>;
  hashes?: Record<string, string>;
};

export interface WorkshopDeps {
  userDataDir: string;
  pluginsDir: string;
  appVersion: string;
  getSettings: () => HoshiSettings;
  updateSettings: (next: HoshiSettings) => void;
  disposePlugin?: (pluginId: string) => void;
  fetchImpl?: typeof fetch;
}

export type WorkshopActionResult =
  | { ok: true; record: WorkshopInstalledRecord; autoEnabled: boolean }
  | { ok: false; error: string; candidates?: WorkshopCandidate[] };

function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function isSafeRelPath(value: string): boolean {
  if (!value || value.length > 300 || value.startsWith("/") || value.includes("\\")) return false;
  const parts = value.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return false;
  return /^[A-Za-z0-9._\-/]+$/.test(value);
}

function insideDir(root: string, target: string): boolean {
  const absRoot = resolve(root);
  const absTarget = resolve(target);
  return absTarget === absRoot || absTarget.startsWith(absRoot + sep);
}

function encodeCommitPath(commit: string, path: string): string {
  return `${RAW_BASE}/${encodeURIComponent(commit)}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

function apiContentPath(path: string, ref: string): string {
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  return `${API_BASE}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`;
}

function cdnContentUrls(ref: string, path: string): string[] {
  const encodedRef = ref.split("/").map(encodeURIComponent).join("/");
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const repoPath = `${REPO_OWNER}/${REPO_NAME}@${encodedRef}/${encodedPath}`;
  return [
    `https://gcore.jsdelivr.net/gh/${repoPath}`,
    `https://fastly.jsdelivr.net/gh/${repoPath}`,
    `https://gh-proxy.com/https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${encodedRef}/${encodedPath}`
  ];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function fetchTextWithFallback(
  fetchImpl: typeof fetch,
  url: string,
  fallbackUrls: string[],
  what: string
): Promise<string> {
  const urls = [url, ...fallbackUrls];
  let primaryError: unknown;
  for (let i = 0; i < urls.length; i += 1) {
    try {
      const accept = i === 0 ? "application/vnd.github+json" : "application/vnd.github.raw+json";
      const response = await fetchGithubResponse(fetchImpl, urls[i], accept, what);
      return await response.text();
    } catch (error) {
      if (i === 0) primaryError = error;
    }
  }
  throw primaryError;
}

async function fetchText(fetchImpl: typeof fetch, url: string, what: string): Promise<string> {
  return fetchTextWithFallback(fetchImpl, url, [], what);
}

async function fetchJson<T>(fetchImpl: typeof fetch, url: string, what: string): Promise<T> {
  const text = await fetchText(fetchImpl, url, what);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${what}失败：返回不是合法 JSON`);
  }
}

async function readBinaryResponse(response: Response): Promise<Buffer> {
  const contentLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_FILE_BYTES) {
    throw new Error("插件文件超过大小限制");
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_FILE_BYTES) {
    throw new Error("插件文件超过大小限制");
  }
  return buffer;
}

async function fetchBinary(
  fetchImpl: typeof fetch,
  url: string,
  fallbackUrls: string[] = []
): Promise<Buffer> {
  const urls = [url, ...fallbackUrls];
  let primaryError: unknown;
  for (let i = 0; i < urls.length; i += 1) {
    try {
      const accept = i === 0 ? "application/octet-stream" : "application/vnd.github.raw+json";
      const response = await fetchGithubResponse(fetchImpl, urls[i], accept, "下载插件文件");
      return await readBinaryResponse(response);
    } catch (error) {
      if (i === 0) primaryError = error;
    }
  }
  throw primaryError;
}

const FETCH_TIMEOUT_MS = 4000;
const HOST_COOLDOWN_MS = 120_000;
const deadHosts = new Map<string, number>();

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

async function fetchGithubResponse(
  fetchImpl: typeof fetch,
  url: string,
  accept: string,
  what: string
): Promise<Response> {
  const host = hostOf(url);
  const deadUntil = deadHosts.get(host) ?? 0;
  if (deadUntil > Date.now()) {
    throw new Error(`${what}失败：网络不可用（跳过 ${host}）`);
  }
  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers: { Accept: accept, "User-Agent": "hoshi-plugin-workshop" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
  } catch (error) {
    deadHosts.set(host, Date.now() + HOST_COOLDOWN_MS);
    throw new Error(`${what}失败：${errorMessage(error)}`);
  }
  deadHosts.delete(host);
  if (!response.ok) {
    throw new Error(`${what}失败：HTTP ${response.status}`);
  }
  return response;
}

export function validateWorkshopRegistry(raw: unknown): WorkshopRegistry {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("官方目录格式无效");
  }
  const record = raw as Record<string, unknown>;
  if (record.schemaVersion !== 1 || !Array.isArray(record.plugins)) {
    throw new Error("官方目录格式无效");
  }
  const plugins: RegistryPluginEntry[] = [];
  for (const item of record.plugins) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    if (typeof entry.id !== "string" || !isPluginId(entry.id)) continue;
    if (typeof entry.version !== "string" || !entry.version) continue;
    if (!entry.files || typeof entry.files !== "object" || Array.isArray(entry.files)) continue;
    const files: Record<string, string> = {};
    for (const [file, hash] of Object.entries(entry.files as Record<string, unknown>)) {
      if (typeof hash === "string" && isSafeRelPath(file)) files[file] = hash;
    }
    plugins.push({
      id: entry.id,
      ...(typeof entry.name === "string" ? { name: entry.name } : {}),
      ...(typeof entry.description === "string" ? { description: entry.description } : {}),
      ...(typeof entry.author === "string" ? { author: entry.author } : {}),
      version: entry.version,
      ...(typeof entry.path === "string" ? { path: entry.path } : {}),
      ...(typeof entry.hoshi === "string" ? { hoshi: entry.hoshi } : {}),
      ...(Array.isArray(entry.permissions)
        ? { permissions: entry.permissions.filter((p): p is PluginPermission => typeof p === "string") }
        : {}),
      ...(entry.contributes && typeof entry.contributes === "object"
        ? { contributes: entry.contributes as Partial<PluginContributes> }
        : {}),
      files
    });
  }
  return {
    schemaVersion: 1,
    ...(typeof record.generatedAt === "string" ? { generatedAt: record.generatedAt } : {}),
    plugins
  };
}

export class PluginWorkshop {
  private queue: Promise<unknown> = Promise.resolve();
  private pending = new Map<string, Promise<unknown>>();
  private readonly fetchImpl: typeof fetch;
  private state: WorkshopState;

  constructor(private readonly deps: WorkshopDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.state = this.readState();
  }

  private get workshopRoot(): string {
    return join(this.deps.userDataDir, "plugin-workshop");
  }

  private get statePath(): string {
    return join(this.deps.userDataDir, "plugin-workshop.json");
  }

  private get cachePath(): string {
    return join(this.workshopRoot, "registry-cache.json");
  }

  private readState(): WorkshopState {
    if (!existsSync(this.statePath)) {
      return { schemaVersion: 1, installed: {} };
    }
    try {
      const raw = JSON.parse(readFileSync(this.statePath, "utf8")) as Partial<WorkshopState>;
      if (raw.schemaVersion !== 1 || !raw.installed || typeof raw.installed !== "object") {
        return { schemaVersion: 1, installed: {} };
      }
      return { schemaVersion: 1, installed: raw.installed };
    } catch {
      return { schemaVersion: 1, installed: {} };
    }
  }

  private writeState(): void {
    mkdirSync(this.deps.userDataDir, { recursive: true });
    const tmp = `${this.statePath}.${randomUUID()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`);
    renameSync(tmp, this.statePath);
  }

  private enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const existing = this.pending.get(key);
    if (existing) return existing as Promise<T>;
    const run = this.queue.then(task, task).finally(() => {
      this.pending.delete(key);
    });
    this.pending.set(key, run);
    this.queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async fetchRegistry(): Promise<WorkshopRegistry> {
    const text = await fetchTextWithFallback(
      this.fetchImpl,
      `${RAW_BASE}/main/registry.json`,
      [apiContentPath("registry.json", "main"), ...cdnContentUrls("main", "registry.json")],
      "读取官方目录"
    );
    let raw: unknown;
    try {
      raw = JSON.parse(text) as unknown;
    } catch {
      throw new Error("官方目录格式无效");
    }
    const registry = validateWorkshopRegistry(raw);
    try {
      mkdirSync(this.workshopRoot, { recursive: true });
      writeFileSync(this.cachePath, `${JSON.stringify({ fetchedAt: Date.now(), registry })}\n`);
    } catch {
      /* 缓存写失败不影响本次读取 */
    }
    return registry;
  }

  async listCatalog(): Promise<{ plugins: RegistryPluginEntry[]; fetchedAt: number; fromCache: boolean }> {
    try {
      const registry = await this.fetchRegistry();
      return { plugins: registry.plugins, fetchedAt: Date.now(), fromCache: false };
    } catch (error) {
      if (existsSync(this.cachePath)) {
        try {
          const cached = JSON.parse(readFileSync(this.cachePath, "utf8")) as {
            fetchedAt?: number;
            registry?: unknown;
          };
          const registry = validateWorkshopRegistry(cached.registry);
          return {
            plugins: registry.plugins,
            fetchedAt: typeof cached.fetchedAt === "number" ? cached.fetchedAt : 0,
            fromCache: true
          };
        } catch {
          /* 缓存也坏了，报原始错误 */
        }
      }
      throw error;
    }
  }

  listInstalled(): Record<string, WorkshopInstalledRecord> {
    return this.state.installed;
  }

  getInstalled(pluginId: string): WorkshopInstalledRecord | undefined {
    return this.state.installed[pluginId];
  }

  private async resolveRef(ref: string): Promise<string> {
    const encoded = encodeURIComponent(ref);
    const commit = await fetchJson<{ sha?: string }>(
      this.fetchImpl,
      `${API_BASE}/commits/${encoded}`,
      "解析分支或标签"
    );
    if (!commit.sha || !/^[0-9a-f]{40}$/i.test(commit.sha)) {
      throw new Error("无法解析分支或标签");
    }
    return commit.sha;
  }

  private async resolvePull(number: number): Promise<{ sha: string; ref: string; pluginIds: string[] }> {
    const pull = await fetchJson<{
      head?: { sha?: string; ref?: string };
      files?: number;
    }>(this.fetchImpl, `${API_BASE}/pulls/${number}`, "读取 PR 信息");
    const sha = pull.head?.sha ?? "";
    if (!sha || !/^[0-9a-f]{40}$/i.test(sha)) {
      throw new Error("无法解析 PR 提交");
    }
    const files = await fetchJson<Array<{ filename?: string; status?: string }>>(
      this.fetchImpl,
      `${API_BASE}/pulls/${number}/files?per_page=100`,
      "读取 PR 文件列表"
    );
    const ids = new Set<string>();
    for (const file of files) {
      const filename = String(file.filename ?? "");
      const match = /^plugins\/([^/]+)\//.exec(filename);
      if (match && isPluginId(match[1])) ids.add(match[1]);
    }
    return { sha, ref: `pull/${number}`, pluginIds: [...ids] };
  }

  private async fetchTree(commit: string): Promise<TreeFile[]> {
    const tree = await fetchJson<{
      truncated?: boolean;
      tree?: Array<{ path?: string; type?: string; mode?: string; size?: number }>;
    }>(this.fetchImpl, `${API_BASE}/git/trees/${commit}?recursive=1`, "读取仓库文件树");
    if (tree.truncated) {
      throw new Error("仓库文件树过大");
    }
    const files: TreeFile[] = [];
    for (const item of tree.tree ?? []) {
      if (item.type !== "blob") continue;
      const mode = String(item.mode ?? "");
      if (mode !== "100644" && mode !== "100755") {
        throw new Error("插件包含不允许的文件类型（符号链接或子模块）");
      }
      const path = String(item.path ?? "");
      if (!isSafeRelPath(path)) {
        throw new Error(`插件包含异常路径：${path}`);
      }
      files.push({ path, size: typeof item.size === "number" ? item.size : 0, mode });
    }
    return files;
  }

  private async fetchTreeViaCdn(ref: string, pluginId: string): Promise<TreeFile[]> {
    if (ref === "main") {
      const registry = await this.fetchRegistry();
      const entry = registry.plugins.find((item) => item.id === pluginId);
      if (entry) {
        return Object.keys(entry.files)
          .filter((file) => isSafeRelPath(file))
          .map((file) => ({ path: `plugins/${pluginId}/${file}`, size: 0, mode: "100644" }));
      }
    }
    const encodedRef = ref.split("/").map(encodeURIComponent).join("/");
    const data = await fetchJson<{
      files?: Array<{ type?: string; name?: string; files?: unknown[] }>;
    }>(
      this.fetchImpl,
      `https://data.jsdelivr.com/v1/package/gh/${REPO_OWNER}/${REPO_NAME}@${encodedRef}`,
      "读取仓库文件树"
    );
    const prefix = `plugins/${pluginId}/`;
    const out: TreeFile[] = [];
    const walk = (items: unknown[] | undefined, base: string): void => {
      for (const raw of items ?? []) {
        if (!raw || typeof raw !== "object") continue;
        const item = raw as { type?: string; name?: string; files?: unknown[] };
        const name = String(item.name ?? "");
        if (!name) continue;
        const full = base ? `${base}/${name}` : name;
        if (item.type === "directory") walk(item.files, full);
        else if (full.startsWith(prefix)) out.push({ path: full, size: 0, mode: "100644" });
      }
    };
    walk(data.files, "");
    if (out.length === 0) throw new Error(`仓库中找不到插件 ${pluginId}`);
    return out;
  }

  private collectPluginFiles(tree: TreeFile[], pluginId: string): TreeFile[] {
    const prefix = `plugins/${pluginId}/`;
    const files = tree
      .filter((item) => item.path.startsWith(prefix))
      .map((item) => ({ ...item, path: item.path.slice(prefix.length) }))
      .filter((item) => item.path.length > 0);
    if (files.length === 0) {
      throw new Error(`仓库中找不到插件 ${pluginId}`);
    }
    if (files.length > MAX_FILES) {
      throw new Error("插件文件数量超过限制");
    }
    let total = 0;
    for (const file of files) {
      if (!isSafeRelPath(file.path)) {
        throw new Error(`插件包含异常路径：${file.path}`);
      }
      if (file.size > MAX_FILE_BYTES) {
        throw new Error(`插件文件超过大小限制：${file.path}`);
      }
      total += file.size;
    }
    if (total > MAX_TOTAL_BYTES) {
      throw new Error("插件总大小超过限制");
    }
    return files;
  }

  private validateManifestFiles(manifest: PluginManifest, relPaths: Set<string>): void {
    if (manifest.entry && !relPaths.has(manifest.entry)) {
      throw new Error(`入口文件不存在：${manifest.entry}`);
    }
    for (const ui of manifest.contributes.ui) {
      if (!relPaths.has(ui.entry)) {
        throw new Error(`界面入口不存在：${ui.entry}`);
      }
      if (ui.icon && !relPaths.has(ui.icon)) {
        throw new Error(`界面图标不存在：${ui.icon}`);
      }
    }
  }

  private parseManifestBuffer(buffer: Buffer): PluginManifest {
    let raw: unknown;
    try {
      raw = JSON.parse(buffer.toString("utf8")) as unknown;
    } catch {
      throw new Error("plugin.json 不是合法 JSON");
    }
    const parsed = parsePluginManifest(raw);
    if (!parsed.ok) {
      throw new Error(`plugin.json 无效：${parsed.error}`);
    }
    if (!satisfiesHoshiVersion(parsed.manifest.hoshi, this.deps.appVersion)) {
      throw new Error(`插件需要 Hoshi ${parsed.manifest.hoshi}，当前版本 ${this.deps.appVersion}`);
    }
    return parsed.manifest;
  }

  private async readManifestAt(
    commit: string,
    pluginId: string,
    tree: TreeFile[]
  ): Promise<{ manifest: PluginManifest; relPaths: Set<string> }> {
    const files = this.collectPluginFiles(tree, pluginId);
    const relPaths = new Set(files.map((file) => file.path));
    if (!relPaths.has("plugin.json")) {
      throw new Error("插件缺少 plugin.json");
    }
    const manifestPath = `plugins/${pluginId}/plugin.json`;
    const buffer = await fetchBinary(
      this.fetchImpl,
      encodeCommitPath(commit, manifestPath),
      [apiContentPath(manifestPath, commit), ...cdnContentUrls(commit, manifestPath)]
    );
    const manifest = this.parseManifestBuffer(buffer);
    if (manifest.id !== pluginId) {
      throw new Error(`plugin.json 的 id（${manifest.id}）与目录（${pluginId}）不一致`);
    }
    this.validateManifestFiles(manifest, relPaths);
    return { manifest, relPaths };
  }

  private async resolveSource(
    source: WorkshopUrlSource,
    loadFiles: boolean
  ): Promise<{ commit: string; sourceRef: string; preview: boolean; candidates: CandidateResolved[] }> {
    let commit: string;
    let sourceRef: string;
    let preview: boolean;
    let pluginIds: string[];
    let tree: TreeFile[];
    if (source.kind === "pull") {
      const pull = await this.resolvePull(source.number);
      commit = pull.sha;
      sourceRef = pull.ref;
      preview = true;
      pluginIds = pull.pluginIds;
      if (pluginIds.length === 0) {
        throw new Error("该 PR 没有修改任何插件目录");
      }
      tree = await this.fetchTree(commit);
    } else {
      sourceRef = source.ref;
      preview = source.ref !== "main";
      pluginIds = [source.pluginId];
      try {
        commit = await this.resolveRef(source.ref);
        tree = await this.fetchTree(commit);
      } catch {
        commit = source.ref;
        tree = await this.fetchTreeViaCdn(source.ref, source.pluginId);
      }
    }
    let registry: WorkshopRegistry | undefined;
    let registryEntry: RegistryPluginEntry | undefined;
    if (!preview) {
      registry = await this.fetchRegistry();
    }
    const candidates: CandidateResolved[] = [];
    for (const pluginId of pluginIds) {
      try {
        const { manifest, relPaths } = await this.readManifestAt(commit, pluginId, tree);
        if (registry) {
          registryEntry = registry.plugins.find((item) => item.id === pluginId);
          if (!registryEntry) {
            throw new Error(`官方目录没有收录插件 ${pluginId}`);
          }
          if (registryEntry.version !== manifest.version) {
            throw new Error(`插件版本 ${manifest.version} 与官方目录 ${registryEntry.version} 不一致`);
          }
          if (registryEntry.path && registryEntry.path !== `plugins/${pluginId}`) {
            throw new Error("官方目录路径与插件目录不一致");
          }
        }
        const resolved: CandidateResolved = {
          id: pluginId,
          path: `plugins/${pluginId}`,
          manifest,
          commit,
          sourceRef,
          preview,
          ...(registryEntry ? { registryVersion: registryEntry.version } : {})
        };
        if (loadFiles) {
          const files = this.collectPluginFiles(tree, pluginId);
          const downloaded = new Map<string, FetchedFile>();
          const hashes: Record<string, string> = {};
          let total = 0;
          for (const file of files) {
            const filePath = `plugins/${pluginId}/${file.path}`;
            const content = await fetchBinary(
              this.fetchImpl,
              encodeCommitPath(commit, filePath),
              [apiContentPath(filePath, commit), ...cdnContentUrls(commit, filePath)]
            );
            total += content.length;
            if (total > MAX_TOTAL_BYTES) {
              throw new Error("插件总大小超过限制");
            }
            const hash = sha256Hex(content);
            downloaded.set(file.path, { content, sha256: hash, size: content.length });
            hashes[file.path] = hash;
          }
          if (registryEntry) {
            const expected = registryEntry.files;
            for (const [file, hash] of Object.entries(expected)) {
              if (!downloaded.has(file)) {
                throw new Error(`插件缺少官方目录要求的文件：${file}`);
              }
              if (hashes[file] !== hash) {
                throw new Error(`文件校验失败：${file}`);
              }
            }
            for (const file of downloaded.keys()) {
              if (!(file in expected)) {
                throw new Error(`插件包含官方目录未登记的文件：${file}`);
              }
            }
          }
          this.validateManifestFiles(manifest, new Set(downloaded.keys()));
          resolved.files = downloaded;
          resolved.hashes = hashes;
        }
        candidates.push(resolved);
      } catch (error) {
        if (source.kind === "pull" && loadFiles) {
          continue;
        }
        throw error;
      }
    }
    if (source.kind === "pull" && candidates.length === 0) {
      throw new Error("PR 中的插件无法解析");
    }
    return { commit, sourceRef, preview, candidates };
  }

  private toCandidatePublic(candidate: CandidateResolved): WorkshopCandidate {
    return {
      id: candidate.id,
      path: candidate.path,
      manifest: candidate.manifest,
      commit: candidate.commit,
      sourceRef: candidate.sourceRef,
      preview: candidate.preview,
      hashes: candidate.hashes ?? {},
      ...(candidate.registryVersion ? { registryVersion: candidate.registryVersion } : {})
    };
  }

  async preview(rawUrl: string): Promise<{ ok: true; preview: WorkshopPreview } | { ok: false; error: string }> {
    const parsed = parseWorkshopUrl(rawUrl);
    if (!parsed.ok) return parsed;
    try {
      const resolved = await this.resolveSource(parsed.source, false);
      return {
        ok: true,
        preview: {
          url: parsed.source.url,
          commit: resolved.commit,
          sourceRef: resolved.sourceRef,
          preview: resolved.preview,
          candidates: resolved.candidates.map((item) => this.toCandidatePublic(item))
        }
      };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  install(rawUrl: string): Promise<WorkshopActionResult> {
    const parsed = parseWorkshopUrl(rawUrl);
    if (!parsed.ok) return Promise.resolve(parsed);
    return this.enqueue(`install:${parsed.source.url}`, async () => {
      try {
        return await this.installSource(parsed.source);
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    });
  }

  private async installSource(source: WorkshopUrlSource): Promise<WorkshopActionResult> {
    const resolved = await this.resolveSource(source, true);
    if (resolved.candidates.length > 1) {
      return {
        ok: false,
        error: "该 PR 涉及多个插件，请分别安装",
        candidates: resolved.candidates.map((item) => this.toCandidatePublic(item))
      };
    }
    const candidate = resolved.candidates[0];
    if (!candidate.files || !candidate.hashes) {
      throw new Error("插件文件未加载");
    }
    const manifest = candidate.manifest;
    const pluginId = manifest.id;
    const targetDir = join(this.deps.pluginsDir, pluginId);
    const existingRecord = this.state.installed[pluginId];
    if (existsSync(targetDir) && !existingRecord) {
      throw new Error(`已存在同 id 的非工坊插件（${pluginId}），不会覆盖`);
    }
    if (manifest.entry && !candidate.files.has(manifest.entry)) {
      throw new Error(`入口文件不存在：${manifest.entry}`);
    }
    mkdirSync(this.workshopRoot, { recursive: true });
    const stagingDir = join(this.workshopRoot, "staging", `${pluginId}-${randomUUID()}`);
    mkdirSync(stagingDir, { recursive: true });
    try {
      for (const [relPath, file] of candidate.files) {
        const dest = resolve(stagingDir, relPath);
        if (!insideDir(stagingDir, dest) || !isSafeRelPath(relPath)) {
          throw new Error(`插件包含异常路径：${relPath}`);
        }
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, file.content);
      }
      mkdirSync(this.deps.pluginsDir, { recursive: true });
      this.deps.disposePlugin?.(pluginId);
      let backupDir: string | undefined;
      if (existsSync(targetDir)) {
        backupDir = join(
          this.workshopRoot,
          "backups",
          pluginId,
          `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        );
        mkdirSync(dirname(backupDir), { recursive: true });
        renameSync(targetDir, backupDir);
      }
      try {
        renameSync(stagingDir, targetDir);
      } catch (error) {
        if (backupDir && existsSync(backupDir)) {
          try {
            renameSync(backupDir, targetDir);
          } catch {
            /* 回滚已失败，保留原始错误 */
          }
        }
        throw error;
      }
      const snapshot = (prev: WorkshopInstalledRecord, dir: string): WorkshopRollbackEntry => ({
        id: prev.id,
        name: prev.name,
        version: prev.version,
        sourceUrl: prev.sourceUrl,
        sourceRef: prev.sourceRef,
        commit: prev.commit,
        preview: prev.preview,
        installedAt: prev.installedAt,
        permissions: prev.permissions,
        ...(prev.hoshi ? { hoshi: prev.hoshi } : {}),
        hashes: prev.hashes,
        backupDir: dir
      });
      const rollback = existingRecord && backupDir
        ? [snapshot(existingRecord, backupDir), ...existingRecord.rollback].slice(0, ROLLBACK_LIMIT)
        : existingRecord
          ? existingRecord.rollback
          : [];
      const record: WorkshopInstalledRecord = {
        id: pluginId,
        name: manifest.name,
        version: manifest.version,
        sourceUrl: source.url,
        sourceRef: resolved.sourceRef,
        commit: candidate.commit,
        preview: candidate.preview,
        installedAt: Date.now(),
        permissions: manifest.permissions,
        ...(manifest.hoshi ? { hoshi: manifest.hoshi } : {}),
        hashes: candidate.hashes,
        rollback
      };
      this.state.installed[pluginId] = record;
      this.writeState();
      const autoEnabled = this.applyPluginSettings(manifest, !existingRecord);
      return { ok: true, record, autoEnabled };
    } catch (error) {
      rmSync(stagingDir, { recursive: true, force: true });
      throw error;
    }
  }

  private applyPluginSettings(manifest: PluginManifest, freshInstall: boolean): boolean {
    const settings = this.deps.getSettings();
    const configs: Record<string, Record<string, string>> = { ...settings.plugins.configs };
    const current = { ...(configs[manifest.id] ?? {}) };
    for (const field of manifest.settings) {
      if (current[field.key] === undefined && field.default !== undefined) {
        current[field.key] = field.default;
      }
    }
    configs[manifest.id] = current;
    const missingRequired = manifest.settings.some((field) => {
      if (!field.required && !field.secret) return false;
      return !(current[field.key] ?? "").trim();
    });
    const enabled = [...settings.plugins.enabled];
    let autoEnabled = false;
    if (freshInstall) {
      if (!missingRequired && !enabled.includes(manifest.id)) {
        enabled.push(manifest.id);
        autoEnabled = true;
      }
    } else if (enabled.includes(manifest.id) && missingRequired) {
      const next = enabled.filter((id) => id !== manifest.id);
      this.deps.updateSettings({
        ...settings,
        plugins: { enabled: next, configs }
      });
      return false;
    }
    this.deps.updateSettings({
      ...settings,
      plugins: { enabled, configs }
    });
    return autoEnabled;
  }

  rollback(pluginId: string): Promise<WorkshopActionResult> {
    return this.enqueue(`rollback:${pluginId}`, async () => {
      try {
        const record = this.state.installed[pluginId];
        if (!record) {
          return { ok: false, error: "插件未安装" };
        }
        const previous = record.rollback[0];
        if (!previous) {
          return { ok: false, error: "没有可回滚的版本" };
        }
        if (!existsSync(previous.backupDir)) {
          return { ok: false, error: "回滚备份不存在" };
        }
        const targetDir = join(this.deps.pluginsDir, pluginId);
        if (!insideDir(this.deps.pluginsDir, targetDir)) {
          return { ok: false, error: "插件路径异常" };
        }
        this.deps.disposePlugin?.(pluginId);
        const currentTemp = join(
          this.workshopRoot,
          "staging",
          `${pluginId}-rollback-${randomUUID()}`
        );
        mkdirSync(dirname(currentTemp), { recursive: true });
        if (existsSync(targetDir)) {
          renameSync(targetDir, currentTemp);
        }
        try {
          renameSync(previous.backupDir, targetDir);
        } catch (error) {
          if (existsSync(currentTemp)) {
            try {
              renameSync(currentTemp, targetDir);
            } catch {
              /* 保留原始错误 */
            }
          }
          throw error;
        }
        rmSync(currentTemp, { recursive: true, force: true });
        const { backupDir: _removed, ...restored } = previous;
        const nextRecord: WorkshopInstalledRecord = {
          ...restored,
          rollback: record.rollback.slice(1)
        };
        this.state.installed[pluginId] = nextRecord;
        this.writeState();
        const settings = this.deps.getSettings();
        const enabledNow = settings.plugins.enabled.includes(pluginId);
        return { ok: true, record: nextRecord, autoEnabled: enabledNow };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    });
  }

  uninstall(pluginId: string): Promise<{ ok: true } | { ok: false; error: string }> {
    return this.enqueue(`uninstall:${pluginId}`, async () => {
      try {
        const record = this.state.installed[pluginId];
        if (!record) {
          return { ok: false, error: "插件未安装" };
        }
        this.deps.disposePlugin?.(pluginId);
        const targetDir = join(this.deps.pluginsDir, pluginId);
        if (insideDir(this.deps.pluginsDir, targetDir)) {
          rmSync(targetDir, { recursive: true, force: true });
        }
        rmSync(join(this.workshopRoot, "backups", pluginId), { recursive: true, force: true });
        delete this.state.installed[pluginId];
        this.writeState();
        const settings = this.deps.getSettings();
        const configs = { ...settings.plugins.configs };
        delete configs[pluginId];
        this.deps.updateSettings({
          ...settings,
          plugins: {
            enabled: settings.plugins.enabled.filter((id) => id !== pluginId),
            configs
          }
        });
        return { ok: true };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    });
  }

  update(pluginId: string): Promise<WorkshopActionResult> {
    const record = this.state.installed[pluginId];
    if (!record) return Promise.resolve({ ok: false, error: "插件未安装" });
    return this.enqueue(`update:${pluginId}`, async () => {
      try {
        const parsed = parseWorkshopUrl(record.sourceUrl);
        if (!parsed.ok) return parsed;
        const result = await this.installSource(parsed.source);
        return result;
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    });
  }

  listBackupPluginIds(): string[] {
    const backupsRoot = join(this.workshopRoot, "backups");
    if (!existsSync(backupsRoot)) return [];
    try {
      return readdirSync(backupsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch {
      return [];
    }
  }
}
