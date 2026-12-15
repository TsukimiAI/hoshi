import { BrowserWindow, dialog } from "electron";
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export const HOST_TODO_ID = "hoshi_todo";

export type HostAppInfo = { name: string; path: string; names: string[] };
export type PluginPickOpts = {
  multiple?: boolean;
  directories?: boolean;
  filters?: { name: string; extensions: string[] }[];
};

let getMainWindowFn: () => BrowserWindow | null = () => null;

export function setMainWindowGetter(fn: () => BrowserWindow | null): void {
  getMainWindowFn = fn;
}

export function getMainWindow(): BrowserWindow | null {
  return getMainWindowFn();
}

function runMacOpen(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/open", args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr?.on("data", (chunk) => {
      err += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(err.trim() || "启动失败"));
    });
  });
}

function mdfind(expr: string): Promise<string[]> {
  return new Promise((resolve) => {
    const child = spawn("/usr/bin/mdfind", [expr], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    child.stdout?.on("data", (chunk) => {
      out += String(chunk);
    });
    child.on("error", () => resolve([]));
    child.on("close", () => {
      resolve(
        out
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
      );
    });
  });
}

function listMacApps(): string[] {
  const roots = [
    "/Applications",
    join(homedir(), "Applications"),
    "/System/Applications",
    "/System/Applications/Utilities"
  ];
  const apps: string[] = [];
  for (const root of roots) {
    let names: string[] = [];
    try {
      names = readdirSync(root);
    } catch {
      continue;
    }
    for (const name of names) {
      if (name.endsWith(".app")) apps.push(join(root, name));
    }
  }
  return apps;
}

function mdlsRaw(appPath: string, key: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn("/usr/bin/mdls", ["-name", key, "-raw", appPath], {
      stdio: ["ignore", "pipe", "ignore"]
    });
    let out = "";
    child.stdout?.on("data", (chunk) => {
      out += String(chunk);
    });
    child.on("error", () => resolve(""));
    child.on("close", () => {
      const text = out.replace(/\0/g, "").trim();
      resolve(!text || text === "(null)" ? "" : text);
    });
  });
}

export async function listHostApps(): Promise<HostAppInfo[]> {
  if (process.platform !== "darwin") return [];
  const apps = listMacApps();
  return Promise.all(
    apps.map(async (appPath) => {
      const stem = basename(appPath, ".app");
      const display = await mdlsRaw(appPath, "kMDItemDisplayName");
      const names = [...new Set([stem, display].filter(Boolean))];
      return { name: display || stem, path: appPath, names };
    })
  );
}

export async function pickHostFiles(opts?: PluginPickOpts, parent?: BrowserWindow | null): Promise<string[]> {
  const properties: Array<"openFile" | "openDirectory" | "multiSelections"> = [];
  if (opts?.directories) properties.push("openDirectory");
  else properties.push("openFile");
  if (opts?.multiple !== false) properties.push("multiSelections");
  const filters = Array.isArray(opts?.filters)
    ? opts.filters.filter(
        (item) => item && typeof item.name === "string" && Array.isArray(item.extensions) && item.extensions.length > 0
      )
    : [];
  if (!opts?.directories && filters.length === 0) {
    throw new Error("pick 必须带 filters");
  }
  const dialogOpts = {
    properties,
    ...(filters.length > 0 ? { filters } : {})
  };
  const picked = parent
    ? await dialog.showOpenDialog(parent, dialogOpts)
    : await dialog.showOpenDialog(dialogOpts);
  return picked.canceled ? [] : picked.filePaths;
}

async function resolveMacApp(target: string): Promise<string | null> {
  if (existsSync(target)) return target;
  const name = basename(target).replace(/\.app$/i, "");
  if (!name) return null;
  const safe = name.replace(/["\\]/g, "");
  const hits = await mdfind(
    `kMDItemContentType == "com.apple.application-bundle" && kMDItemDisplayName == "${safe}"`
  );
  const fromMd = hits.find((path) => path.endsWith(".app") && existsSync(path));
  if (fromMd) return fromMd;
  const needle = name.toLowerCase();
  return listMacApps().find((path) => basename(path, ".app").toLowerCase() === needle) ?? null;
}

export async function openHostAppName(raw: unknown): Promise<string> {
  const name = String(raw ?? "").trim();
  if (
    !name ||
    name.length > 256 ||
    /[/\\]/.test(name) ||
    name.startsWith("~") ||
    /^file:/i.test(name) ||
    /^(https?:|mailto:)/i.test(name)
  ) {
    throw new Error("只许应用名");
  }
  if (process.platform === "darwin") {
    const resolved = await resolveMacApp(name);
    if (resolved) {
      await runMacOpen([resolved]);
      return "已打开";
    }
    if (/^[A-Za-z0-9][A-Za-z0-9-]*(\.[A-Za-z0-9][A-Za-z0-9-]*){2,}$/.test(name)) {
      await runMacOpen(["-b", name]);
      return "已打开";
    }
    await runMacOpen(["-a", name.replace(/\.app$/i, "")]);
    return "已打开";
  }
  throw new Error("只许应用名");
}
