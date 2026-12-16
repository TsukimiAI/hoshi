import type { Session } from "electron";
import { resolve } from "node:path";
import { patchModel3File, resolveLive2dFile, resolveLive2dRequest } from "./manifest";
import { serveLocalMedia } from "../mediaFile";

const bound = new WeakSet<Session>();

/**
 * 模型 URL 带绝对目录，能力面板才能在库内任意模型之间切换；
 * 协议端只接受设置里登记的目录，避免任意读盘。
 */
export function bindLive2dMedia(ses: Session, getRoots: () => string[]): void {
  if (bound.has(ses)) {
    return;
  }
  bound.add(ses);
  ses.protocol.handle("hoshi-media", (request) => {
    let pathname = "";
    try {
      const url = new URL(request.url);
      if (url.protocol !== "hoshi-media:" || url.hostname !== "live2d") {
        return new Response("forbidden", { status: 403 });
      }
      pathname = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    } catch {
      return new Response("forbidden", { status: 403 });
    }
    const target = resolveLive2dRequest(pathname, getRoots());
    if (!target) {
      return new Response("forbidden", { status: 403 });
    }
    const abs = resolveLive2dFile(target.root, target.rel);
    if (!abs) {
      return new Response("forbidden", { status: 403 });
    }
    if (abs.endsWith(".model3.json")) {
      const body = patchModel3File(abs);
      return new Response(body, {
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(body)),
          "Access-Control-Allow-Origin": "*"
        }
      });
    }
    const response = serveLocalMedia(abs, request);
    const headers = new Headers(response.headers);
    headers.set("Access-Control-Allow-Origin", "*");
    return new Response(response.body, { status: response.status, headers });
  });
}
