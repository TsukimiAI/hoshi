import { protocol } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { isPluginId } from "@hoshi/shared";

const PLUGIN_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; media-src 'self'; connect-src 'self'";

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8"
};

function mimeFor(path: string): string {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return "application/octet-stream";
  return MIME_BY_EXT[path.slice(dot).toLowerCase()] ?? "application/octet-stream";
}

function insideDir(root: string, target: string): boolean {
  const absRoot = resolve(root);
  const absTarget = resolve(target);
  return absTarget === absRoot || absTarget.startsWith(absRoot + sep);
}

function isSafeRelPath(value: string): boolean {
  if (!value || value.length > 400 || value.startsWith("/") || value.includes("\\")) return false;
  const parts = value.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return false;
  return /^[A-Za-z0-9._\-/]+$/.test(value);
}

function plain(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Security-Policy": PLUGIN_CSP,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store"
    }
  });
}

export function setupPluginProtocol(input: {
  pluginsDir: string;
  isEnabled: (pluginId: string) => boolean;
}): void {
  protocol.handle("hoshi-plugin", async (request) => {
    if (request.method !== "GET") {
      return plain(405, "Method Not Allowed");
    }
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return plain(400, "Bad Request");
    }
    const pluginId = url.hostname.toLowerCase();
    if (!isPluginId(pluginId) || !input.isEnabled(pluginId)) {
      return plain(403, "Plugin Unavailable");
    }
    let relPath: string;
    try {
      relPath = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    } catch {
      return plain(400, "Bad Request");
    }
    if (!relPath) {
      relPath = "index.html";
    }
    if (!isSafeRelPath(relPath)) {
      return plain(400, "Bad Request");
    }
    const pluginDir = resolve(input.pluginsDir, pluginId);
    if (!insideDir(input.pluginsDir, pluginDir)) {
      return plain(403, "Plugin Unavailable");
    }
    const filePath = resolve(pluginDir, relPath);
    if (!insideDir(pluginDir, filePath) || !existsSync(filePath)) {
      return plain(404, "Not Found");
    }
    try {
      const data = readFileSync(filePath);
      return new Response(new Uint8Array(data), {
        status: 200,
        headers: {
          "Content-Type": mimeFor(filePath),
          "Content-Security-Policy": PLUGIN_CSP,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store"
        }
      });
    } catch {
      return plain(500, "Read Failed");
    }
  });
}
