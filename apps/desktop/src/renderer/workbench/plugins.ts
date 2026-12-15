import { applyChrome, currentEl, pluginPanelEl, pluginRailEl, s, wb } from "./ctx.js";
import { refreshDesk } from "./desk.js";
import type { UiPluginItem } from "./types.js";

let plugins: UiPluginItem[] = [];
let active: UiPluginItem | null = null;
let activeIframe: HTMLIFrameElement | null = null;
let subscribed = new Set<string>();
let eventBound = false;

function railKey(item: UiPluginItem): string {
  return `plugin:${item.pluginId}:${item.id}`;
}

function originFor(item: UiPluginItem): string {
  return `hoshi-plugin://${item.pluginId}`;
}

function destroyIframe(): void {
  active = null;
  activeIframe = null;
  subscribed = new Set();
  pluginPanelEl.replaceChildren();
}

export function closePluginPanel(): void {
  if (s.rail.startsWith("plugin:")) {
    destroyIframe();
  }
}

function mountPlugin(item: UiPluginItem): void {
  destroyIframe();
  active = item;
  const iframe = document.createElement("iframe");
  iframe.className = "plugin-frame";
  iframe.setAttribute("sandbox", "allow-scripts allow-same-origin");
  iframe.title = item.title;
  iframe.src = item.src;
  pluginPanelEl.replaceChildren(iframe);
  activeIframe = iframe;
}

function bindMessageBridge(): void {
  if (eventBound) return;
  eventBound = true;
  window.addEventListener("message", (event) => {
    const item = active;
    const iframe = activeIframe;
    if (!item || !iframe || event.source !== iframe.contentWindow) return;
    const expectedOrigin = originFor(item);
    if (event.origin !== expectedOrigin) return;
    const data = event.data as
      | { type?: string; id?: string; method?: string; params?: Record<string, unknown> }
      | null;
    if (!data || typeof data !== "object" || data.type !== "hoshi:request") return;
    const id = typeof data.id === "string" ? data.id : "";
    const method = typeof data.method === "string" ? data.method : "";
    if (!id || !method || !wb) return;
    void (async () => {
      try {
        const result = await wb.pluginUiRequest(item.pluginId, method, data.params ?? {});
        if (method === "events.subscribe" && Array.isArray(result)) {
          subscribed = new Set(result.map(String));
        }
        iframe.contentWindow?.postMessage(
          { type: "hoshi:response", id, ok: true, result },
          expectedOrigin
        );
      } catch (error) {
        iframe.contentWindow?.postMessage(
          {
            type: "hoshi:response",
            id,
            ok: false,
            error: error instanceof Error ? error.message : "插件请求失败"
          },
          expectedOrigin
        );
      }
    })();
  });
  if (wb?.onPluginEvent) {
    wb.onPluginEvent((data) => {
      const item = active;
      const iframe = activeIframe;
      if (!item || !iframe || data.pluginId !== item.pluginId) return;
      if (!subscribed.has(data.event)) return;
      iframe.contentWindow?.postMessage(
        { type: "hoshi:event", event: data.event, payload: data.payload },
        originFor(item)
      );
    });
  }
}

function renderRail(): void {
  pluginRailEl.replaceChildren();
  pluginRailEl.className = "plugin-rail";
  for (const item of plugins) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "rail-btn plugin-rail-btn";
    button.dataset.rail = railKey(item);
    button.title = `${item.name} · ${item.title}`;
    const icon = document.createElement("span");
    icon.className = "rail-ico";
    icon.textContent = "🧩";
    const label = document.createElement("span");
    label.className = "rail-label";
    label.textContent = item.title;
    button.append(icon, label);
    if (s.rail === railKey(item)) {
      button.classList.add("active");
    }
    button.addEventListener("click", () => {
      s.rail = railKey(item);
      s.currentId = "";
      currentEl.textContent = item.title;
      document.querySelectorAll("[data-rail]").forEach((node) => {
        node.classList.toggle("active", (node as HTMLElement).dataset.rail === s.rail);
      });
      applyChrome();
      mountPlugin(item);
    });
    pluginRailEl.appendChild(button);
  }
}

export async function refreshWorkbenchPlugins(): Promise<void> {
  bindMessageBridge();
  if (!wb?.listUiPlugins) return;
  try {
    plugins = await wb.listUiPlugins("workbench.rail");
  } catch {
    plugins = [];
  }
  renderRail();
  if (s.rail.startsWith("plugin:")) {
    const current = plugins.find((item) => railKey(item) === s.rail) ?? null;
    if (!current) {
      destroyIframe();
      s.rail = "desk";
      document.querySelectorAll("[data-rail]").forEach((node) => {
        node.classList.toggle("active", (node as HTMLElement).dataset.rail === "desk");
      });
      currentEl.textContent = "共享画布";
      applyChrome();
      void refreshDesk();
    } else if (!active || railKey(active) !== s.rail) {
      mountPlugin(current);
    }
  }
}
