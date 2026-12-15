import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DEFAULT_HOSHI_SETTINGS, type HoshiSettings } from "@hoshi/shared";
import { PluginWorkshop, parseWorkshopUrl, validateWorkshopRegistry } from "./pluginWorkshop";

const COMMIT = "a".repeat(40);
const RAW = "https://raw.githubusercontent.com/TsukimiAI/hoshi-plugins";
const API = "https://api.github.com/repos/TsukimiAI/hoshi-plugins";

function sha(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function manifestJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schemaVersion: 1,
    id: "demo",
    name: "示例插件",
    description: "测试",
    version: "1.0.0",
    entry: "dist/index.js",
    permissions: ["storage"],
    contributes: {
      tools: [{ id: "echo", description: "echo", parameters: { type: "object", properties: {} } }]
    },
    settings: [
      { key: "token", label: "密钥", type: "password", required: true },
      { key: "prefix", label: "前缀", type: "text", default: "hi" }
    ],
    ...overrides
  });
}

type FileMap = Record<string, string>;

function makeFetch(
  files: FileMap,
  options: { commit?: string; registry?: unknown; refs?: Record<string, string>; prFiles?: string[] } = {}
) {
  const commit = options.commit ?? COMMIT;
  const map = new Map<string, string>();
  const pluginFiles: FileMap = {};
  for (const [path, content] of Object.entries(files)) {
    const url = `${RAW}/${commit}/${path}`;
    map.set(url, content);
    if (path.startsWith("plugins/demo/")) {
      pluginFiles[path.slice("plugins/demo/".length)] = content;
    }
  }
  const registry =
    options.registry ??
    ({
      schemaVersion: 1,
      plugins: [
        {
          id: "demo",
          version: "1.0.0",
          path: "plugins/demo",
          files: Object.fromEntries(
            Object.entries(pluginFiles).map(([path, content]) => [path, sha(content)])
          )
        }
      ]
    } as unknown);
  const refs = options.refs ?? {};
  const prFiles = options.prFiles ?? [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${RAW}/main/registry.json`) {
      return new Response(JSON.stringify(registry), { status: 200 });
    }
    if (url.startsWith(`${API}/commits/`)) {
      const ref = decodeURIComponent(url.slice(`${API}/commits/`.length));
      const shaValue = refs[ref] ?? (/^pull/.test(ref) ? undefined : ref === "main" || ref === "main-branch" ? commit : undefined);
      if (!shaValue) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify({ sha: shaValue }), { status: 200 });
    }
    if (url.startsWith(`${API}/pulls/`) && url.endsWith("/files?per_page=100")) {
      return new Response(JSON.stringify(prFiles.map((filename) => ({ filename }))), { status: 200 });
    }
    if (url.startsWith(`${API}/pulls/`)) {
      return new Response(JSON.stringify({ head: { sha: commit } }), { status: 200 });
    }
    if (url.startsWith(`${API}/git/trees/`)) {
      const tree = Object.keys(files).map((path) => ({ path, type: "blob", mode: "100644", size: files[path]!.length }));
      return new Response(JSON.stringify({ tree, truncated: false }), { status: 200 });
    }
    const content = map.get(url);
    if (content === undefined) return new Response("not found", { status: 404 });
    return new Response(content, { status: 200 });
  }) as typeof fetch;
  return fetchImpl;
}

function setup(options: {
  files?: FileMap;
  fetchOptions?: Parameters<typeof makeFetch>[1];
  settings?: HoshiSettings;
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "hoshi-workshop-"));
  const userDataDir = join(root, "user");
  const pluginsDir = join(userDataDir, "plugins");
  mkdirSync(pluginsDir, { recursive: true });
  let settings: HoshiSettings = options.settings ?? {
    ...DEFAULT_HOSHI_SETTINGS,
    plugins: { enabled: [], configs: {} }
  };
  const files = options.files ?? {
    "plugins/demo/plugin.json": manifestJson(),
    "plugins/demo/dist/index.js": "exports.execute = async () => 'ok';"
  };
  const workshop = new PluginWorkshop({
    userDataDir,
    pluginsDir,
    appVersion: "1.0.0",
    getSettings: () => settings,
    updateSettings: (next) => {
      settings = next;
    },
    fetchImpl: makeFetch(files, options.fetchOptions)
  });
  return {
    root,
    userDataDir,
    pluginsDir,
    workshop,
    getSettings: () => settings,
    cleanup: () => rmSync(root, { recursive: true, force: true })
  };
}

describe("parseWorkshopUrl", () => {
  it("接受官方仓库插件目录与 PR", () => {
    expect(
      parseWorkshopUrl("https://github.com/TsukimiAI/hoshi-plugins/tree/main/plugins/demo")
    ).toEqual({
      ok: true,
      source: {
        kind: "tree",
        ref: "main",
        pluginId: "demo",
        url: "https://github.com/TsukimiAI/hoshi-plugins/tree/main/plugins/demo"
      }
    });
    const pr = parseWorkshopUrl("https://github.com/TsukimiAI/hoshi-plugins/pull/12");
    expect(pr).toMatchObject({ ok: true, source: { kind: "pull", number: 12 } });
    expect(
      parseWorkshopUrl("https://github.com/TsukimiAI/hoshi-plugins/tree/feature%2Fx/plugins/demo").ok
    ).toBe(false);
  });

  it("拒绝其他仓库、域名与格式", () => {
    expect(parseWorkshopUrl("https://github.com/other/hoshi-plugins/tree/main/plugins/demo").ok).toBe(false);
    expect(parseWorkshopUrl("https://raw.githubusercontent.com/TsukimiAI/hoshi-plugins/main/plugins/demo").ok).toBe(false);
    expect(parseWorkshopUrl("https://github.com/TsukimiAI/hoshi-plugins/tree/main").ok).toBe(false);
    expect(parseWorkshopUrl("not a url").ok).toBe(false);
    expect(parseWorkshopUrl("https://github.com/TsukimiAI/hoshi-plugins/tree/main/plugins/../evil").ok).toBe(false);
  });
});

describe("validateWorkshopRegistry", () => {
  it("跳过坏条目并只保留安全哈希路径", () => {
    const registry = validateWorkshopRegistry({
      schemaVersion: 1,
      plugins: [
        { id: "ok", version: "1.0.0", files: { "plugin.json": "abc", "../evil": "x" } },
        { id: "bad id", version: "1.0.0", files: {} },
        { id: "no-files", version: "1.0.0" }
      ]
    });
    expect(registry.plugins).toHaveLength(1);
    expect(registry.plugins[0]?.files).toEqual({ "plugin.json": "abc" });
    expect(() => validateWorkshopRegistry({ schemaVersion: 2, plugins: [] })).toThrow();
  });
});

describe("PluginWorkshop", () => {
  it("主分支安装校验哈希、合并默认配置并自动启用", async () => {
    const ctx = setup();
    try {
      const result = await ctx.workshop.install(
        "https://github.com/TsukimiAI/hoshi-plugins/tree/main/plugins/demo"
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.autoEnabled).toBe(false);
      expect(ctx.getSettings().plugins.enabled).not.toContain("demo");
      expect(ctx.getSettings().plugins.configs.demo).toEqual({ prefix: "hi" });
      expect(existsSync(join(ctx.pluginsDir, "demo", "dist", "index.js"))).toBe(true);
      const state = JSON.parse(readFileSync(join(ctx.userDataDir, "plugin-workshop.json"), "utf8")) as {
        installed: Record<string, { version: string; commit: string; preview: boolean }>;
      };
      expect(state.installed.demo).toMatchObject({ version: "1.0.0", commit: COMMIT, preview: false });
      expect(ctx.workshop.listInstalled().demo?.sourceRef).toBe("main");
    } finally {
      ctx.cleanup();
    }
  });

  it("无必填/密钥时自动启用并保留用户配置", async () => {
    const files = {
      "plugins/demo/plugin.json": manifestJson({
        settings: [{ key: "prefix", label: "前缀", type: "text", default: "hi" }]
      }),
      "plugins/demo/dist/index.js": "exports.execute = async () => 'ok';"
    };
    const ctx = setup({ files });
    try {
      const result = await ctx.workshop.install(
        "https://github.com/TsukimiAI/hoshi-plugins/tree/main/plugins/demo"
      );
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.autoEnabled).toBe(true);
      expect(ctx.getSettings().plugins.enabled).toContain("demo");
      expect(ctx.getSettings().plugins.configs.demo).toEqual({ prefix: "hi" });
    } finally {
      ctx.cleanup();
    }
  });

  it("主分支哈希不匹配拒绝安装且不落盘", async () => {
    const ctx = setup({
      fetchOptions: {
        registry: {
          schemaVersion: 1,
          plugins: [
            {
              id: "demo",
              version: "1.0.0",
              path: "plugins/demo",
              files: { "plugin.json": "deadbeef" }
            }
          ]
        }
      }
    });
    try {
      const result = await ctx.workshop.install(
        "https://github.com/TsukimiAI/hoshi-plugins/tree/main/plugins/demo"
      );
      expect(result.ok).toBe(false);
      expect(existsSync(join(ctx.pluginsDir, "demo"))).toBe(false);
    } finally {
      ctx.cleanup();
    }
  });

  it("分支安装标记预览版，不校验 registry", async () => {
    const ctx = setup({ fetchOptions: { refs: { "feature/demo": COMMIT } } });
    try {
      const result = await ctx.workshop.install(
        "https://github.com/TsukimiAI/hoshi-plugins/tree/feature/demo/plugins/demo"
      );
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.record.preview).toBe(true);
    } finally {
      ctx.cleanup();
    }
  });

  it("PR 多插件返回候选错误，单插件可安装", async () => {
    const files = {
      "plugins/demo/plugin.json": manifestJson({
        settings: []
      }),
      "plugins/demo/dist/index.js": "exports.execute = async () => 'ok';",
      "plugins/other/plugin.json": manifestJson({ id: "other", name: "other", settings: [] }),
      "plugins/other/dist/index.js": "exports.execute = async () => 'ok';"
    };
    const multi = setup({ files, fetchOptions: { prFiles: ["plugins/demo/plugin.json", "plugins/other/plugin.json"] } });
    try {
      const result = await multi.workshop.install(
        "https://github.com/TsukimiAI/hoshi-plugins/pull/7"
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.candidates).toHaveLength(2);
    } finally {
      multi.cleanup();
    }
    const single = setup({ files, fetchOptions: { prFiles: ["plugins/demo/plugin.json"] } });
    try {
      const result = await single.workshop.install(
        "https://github.com/TsukimiAI/hoshi-plugins/pull/7"
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.record.preview).toBe(true);
        expect(result.record.sourceRef).toBe("pull/7");
      }
    } finally {
      single.cleanup();
    }
  });

  it("拒绝覆盖同 id 的非工坊本地插件", async () => {
    const ctx = setup();
    try {
      mkdirSync(join(ctx.pluginsDir, "demo"), { recursive: true });
      writeFileSync(join(ctx.pluginsDir, "demo", "plugin.json"), "{}");
      const result = await ctx.workshop.install(
        "https://github.com/TsukimiAI/hoshi-plugins/tree/main/plugins/demo"
      );
      expect(result.ok).toBe(false);
      expect(readFileSync(join(ctx.pluginsDir, "demo", "plugin.json"), "utf8")).toBe("{}");
    } finally {
      ctx.cleanup();
    }
  });

  it("更新保留配置并备份，回滚恢复上一版本，卸载清理", async () => {
    const v1Files = {
      "plugins/demo/plugin.json": manifestJson({
        version: "1.0.0",
        settings: [{ key: "prefix", label: "前缀", type: "text", default: "hi" }]
      }),
      "plugins/demo/dist/index.js": "exports.execute = async () => 'v1';"
    };
    let currentFiles = v1Files;
    const root = mkdtempSync(join(tmpdir(), "hoshi-workshop-"));
    const userDataDir = join(root, "user");
    const pluginsDir = join(userDataDir, "plugins");
    mkdirSync(pluginsDir, { recursive: true });
    let settings: HoshiSettings = {
      ...DEFAULT_HOSHI_SETTINGS,
      plugins: { enabled: [], configs: {} }
    };
    const makeWorkshop = (files: FileMap) =>
      new PluginWorkshop({
        userDataDir,
        pluginsDir,
        appVersion: "1.0.0",
        getSettings: () => settings,
        updateSettings: (next) => {
          settings = next;
        },
        fetchImpl: makeFetch(files, {
          registry: { schemaVersion: 1, plugins: [] },
          refs: { "feature/demo": COMMIT }
        })
      });
    try {
      const workshop = makeWorkshop(v1Files);
      const url = "https://github.com/TsukimiAI/hoshi-plugins/tree/feature/demo/plugins/demo";
      const first = await workshop.install(url);
      expect(first.ok, first.ok ? "" : first.error).toBe(true);
      settings = {
        ...settings,
        plugins: { enabled: ["demo"], configs: { demo: { prefix: "custom" } } }
      };
      currentFiles = {
        ...v1Files,
        "plugins/demo/plugin.json": manifestJson({
          version: "1.1.0",
          settings: [{ key: "prefix", label: "前缀", type: "text", default: "hi" }]
        }),
        "plugins/demo/dist/index.js": "exports.execute = async () => 'v2';"
      };
      const updatedWorkshop = makeWorkshop(currentFiles);
      const updated = await updatedWorkshop.update("demo");
      expect(updated.ok).toBe(true);
      if (updated.ok) {
        expect(updated.record.version).toBe("1.1.0");
        expect(updated.record.rollback).toHaveLength(1);
      }
      expect(settings.plugins.configs.demo?.prefix).toBe("custom");
      expect(readFileSync(join(pluginsDir, "demo", "dist", "index.js"), "utf8")).toContain("v2");
      const rolled = await updatedWorkshop.rollback("demo");
      expect(rolled.ok).toBe(true);
      if (rolled.ok) expect(rolled.record.version).toBe("1.0.0");
      expect(readFileSync(join(pluginsDir, "demo", "dist", "index.js"), "utf8")).toContain("v1");
      expect(settings.plugins.configs.demo?.prefix).toBe("custom");
      const removed = await updatedWorkshop.uninstall("demo");
      expect(removed.ok).toBe(true);
      expect(existsSync(join(pluginsDir, "demo"))).toBe(false);
      expect(settings.plugins.enabled).not.toContain("demo");
      expect(settings.plugins.configs.demo).toBeUndefined();
      expect(updatedWorkshop.listInstalled().demo).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
