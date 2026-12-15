import type {
  KbCollection,
  KbDocument,
  DeskSession,
  DeskCanvasItem,
  DeskTurn,
  Rail,
  WorkbenchApi
} from "./types.js";
export const wb = (window as Window & { hoshi?: WorkbenchApi }).hoshi;

export const s = {
  deskImageCache: new Map<string, string>(),
  rail: "desk" as Rail,
  currentId: "",
  kbCollections: [] as KbCollection[],
  kbCollectionId: "",
  kbDocuments: [] as KbDocument[],
  kbSourceName: "",
  deskSessions: [] as DeskSession[],
  deskSessionId: "",
  deskReadonly: false,
  deskScope: "character" as "character" | "all",
  currentCharacterId: "",
  deskItems: [] as DeskCanvasItem[],
  deskLiveItems: [] as DeskCanvasItem[],
  deskViewingTurnId: null as string | null,
  deskPendingImages: [] as Array<{ mime: string; data: string; preview: string }>,
  deskSending: false,
  deskTurns: [] as DeskTurn[]
};

export const listEl = document.getElementById("plugin-list") as HTMLUListElement;
export const pluginRailEl = document.getElementById("plugin-rail") as HTMLDivElement;
export const pluginPanelEl = document.getElementById("plugin-panel") as HTMLDivElement;
export const sideTitle = document.getElementById("side-title") as HTMLSpanElement;
export const connectPanel = document.getElementById("connect-panel") as HTMLDivElement;
export const mcpListEl = document.getElementById("mcp-list") as HTMLUListElement;
export const mcpTemplatesEl = document.getElementById("mcp-templates") as HTMLDivElement;
export const mcpNote = document.getElementById("mcp-note") as HTMLParagraphElement;
export const mcpForm = document.getElementById("mcp-form") as HTMLFormElement;
export const mcpIdInput = document.getElementById("mcp-id") as HTMLInputElement;
export const mcpCommandInput = document.getElementById("mcp-command") as HTMLInputElement;
export const mcpArgsInput = document.getElementById("mcp-args") as HTMLTextAreaElement;
export const mcpEnvInput = document.getElementById("mcp-env") as HTMLTextAreaElement;
export const mcpFormErr = document.getElementById("mcp-form-err") as HTMLParagraphElement;
export const mcpProbeBtn = document.getElementById("mcp-probe-btn") as HTMLButtonElement;
export const mcpRevealBtn = document.getElementById("mcp-reveal-btn") as HTMLButtonElement;
export const mcpProbeOut = document.getElementById("mcp-probe-out") as HTMLPreElement;
export const sidebarEl = document.getElementById("sidebar") as HTMLElement;
export const currentEl = document.getElementById("current-id") as HTMLSpanElement;
export const wbNote = document.getElementById("wb-note") as HTMLParagraphElement;
export const kbPanel = document.getElementById("kb-panel") as HTMLDivElement;
export const kbCollectionName = document.getElementById("kb-collection-name") as HTMLSpanElement;
export const kbNewBtn = document.getElementById("kb-new-btn") as HTMLButtonElement;
export const kbNewRow = document.getElementById("kb-new-row") as HTMLDivElement;
export const kbNewInput = document.getElementById("kb-new-input") as HTMLInputElement;
export const kbNewOk = document.getElementById("kb-new-ok") as HTMLButtonElement;
export const kbRefreshBtn = document.getElementById("kb-refresh-btn") as HTMLButtonElement;
export const kbReindexBtn = document.getElementById("kb-reindex-btn") as HTMLButtonElement;
export const kbCapHint = document.getElementById("kb-cap-hint") as HTMLParagraphElement;
export const kbStatus = document.getElementById("kb-status") as HTMLDivElement;
export const kbDocList = document.getElementById("kb-doc-list") as HTMLUListElement;
export const kbImportForm = document.getElementById("kb-import-form") as HTMLFormElement;
export const kbImportTitle = document.getElementById("kb-import-title") as HTMLInputElement;
export const kbImportText = document.getElementById("kb-import-text") as HTMLTextAreaElement;
export const kbSearchInput = document.getElementById("kb-search-input") as HTMLInputElement;
export const kbSearchBtn = document.getElementById("kb-search-btn") as HTMLButtonElement;
export const kbSearchResults = document.getElementById("kb-search-results") as HTMLDivElement;
export const kbSearchBox = document.getElementById("kb-search-box") as HTMLDivElement;
export const deskPanel = document.getElementById("desk-panel") as HTMLDivElement;
export const deskBoardEl = document.getElementById("desk-board") as HTMLDivElement;
export const deskHistoryList = document.getElementById("desk-activity-list") as HTMLDivElement;
export const deskResetBtn = document.getElementById("desk-reset-btn") as HTMLButtonElement;
export const deskLiveBtn = document.getElementById("desk-live-btn") as HTMLButtonElement;
export const deskChatForm = document.getElementById("desk-chat") as HTMLFormElement;
export const deskInput = document.getElementById("desk-input") as HTMLInputElement;
export const deskStop = document.getElementById("desk-stop") as HTMLButtonElement;
export const deskSend = document.getElementById("desk-send") as HTMLButtonElement;
export const deskAttachBtn = document.getElementById("desk-attach-btn") as HTMLButtonElement;
export const deskFile = document.getElementById("desk-file") as HTMLInputElement;
export const deskAttachRow = document.getElementById("desk-attach-row") as HTMLDivElement;
export const deskStatus = document.getElementById("desk-status") as HTMLParagraphElement;
export const deskNewBtn = document.getElementById("desk-new-btn") as HTMLButtonElement;
export const deskScopeRow = document.getElementById("desk-scope-row") as HTMLDivElement;
export const kbFileBtn = document.getElementById("kb-file-btn") as HTMLButtonElement;
export const kbFile = document.getElementById("kb-file") as HTMLInputElement;
export const kbUrl = document.getElementById("kb-url") as HTMLInputElement;
export const kbUrlBtn = document.getElementById("kb-url-btn") as HTMLButtonElement;
export const kbExportBtn = document.getElementById("kb-export-btn") as HTMLButtonElement;

export function showNote(text: string): void {
  if (!kbPanel.hidden) {
    kbStatus.textContent = text;
    return;
  }
  wbNote.hidden = !text;
  wbNote.textContent = text;
}

export function bindIme(el: HTMLElement): void {
  el.addEventListener("focus", () => {
    void wb?.workbenchIme(true);
  });
  el.addEventListener("blur", () => {
    void wb?.workbenchIme(false);
  });
}

export function applyChrome(): void {
  const kb = s.rail === "kb";
  const connect = s.rail === "connect";
  const desk = s.rail === "desk";
  const plugin = s.rail.startsWith("plugin:");
  sideTitle.textContent = desk ? "会话" : kb ? "知识库" : connect ? "连接" : "插件";
  sidebarEl.classList.toggle("rail-hidden", connect || plugin);
  sidebarEl.classList.toggle("desk-wide", desk);
  kbNewBtn.hidden = !kb;
  deskNewBtn.hidden = !desk;
  deskScopeRow.hidden = !desk;
  kbNewRow.hidden = true;
  connectPanel.hidden = !connect;
  kbPanel.hidden = !kb;
  deskPanel.hidden = !desk;
  pluginPanelEl.hidden = !plugin;
}

export function noteEl(text: string): HTMLParagraphElement {
  const el = document.createElement("p");
  el.className = "preview-hint";
  el.textContent = text;
  return el;
}

export function emptyStateEl(icon: string, text: string): HTMLDivElement {
  const el = document.createElement("div");
  el.className = "empty-state";
  const i = document.createElement("div");
  i.className = "empty-icon";
  i.textContent = icon;
  const p = document.createElement("p");
  p.textContent = text;
  el.append(i, p);
  return el;
}
