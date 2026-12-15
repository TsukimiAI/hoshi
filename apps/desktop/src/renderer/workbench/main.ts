import {
  applyChrome,
  bindIme,
  currentEl,
  deskAttachBtn,
  deskBoardEl,
  deskChatForm,
  deskFile,
  deskInput,
  deskLiveBtn,
  deskNewBtn,
  deskResetBtn,
  deskStop,
  kbExportBtn,
  kbFile,
  kbFileBtn,
  kbImportForm,
  kbImportText,
  kbImportTitle,
  kbNewBtn,
  kbNewInput,
  kbNewOk,
  kbNewRow,
  kbRefreshBtn,
  kbReindexBtn,
  kbSearchBtn,
  kbSearchInput,
  kbUrlBtn,
  listEl,
  mcpForm,
  mcpFormErr,
  mcpProbeBtn,
  mcpProbeOut,
  mcpRevealBtn,
  s,
  showNote,
  wb as workbenchApi
} from "./ctx.js";
import {
  addDeskFiles,
  bindDeskScope,
  loadDeskBoard,
  paintDeskActivity,
  paintDeskSessions,
  refreshDesk,
  sendDeskChat,
  showDeskBoard
} from "./desk.js";
import { exportDb, handleKbFile, importKbUrl, refreshKb, renderKbPanel, runKbSearch } from "./kb.js";
import { parseMcpForm, refreshConnect, runMcpProbe } from "./connect.js";
import { closePluginPanel, refreshWorkbenchPlugins } from "./plugins.js";

const wb = workbenchApi;

async function paintTheme(): Promise<void> {
  if (!wb?.getSettings) return;
  const settings = await wb.getSettings();
  const appearance = (settings as { appearance?: { wallpaper?: boolean } }).appearance;
  const root = document.documentElement;
  const wallpaper = appearance?.wallpaper && wb.getWallpaper ? await wb.getWallpaper() : "";
  root.style.setProperty("--hoshi-wallpaper", wallpaper ? `url("${wallpaper}")` : "none");
}

async function refreshList(): Promise<void> {
  if (!wb) {
    return;
  }
  applyChrome();
  listEl.replaceChildren();
  if (s.rail === "desk") {
    await refreshDesk();
    return;
  }
  if (s.rail === "kb") {
    await refreshKb();
    return;
  }
  if (s.rail === "connect") {
    await refreshConnect();
    return;
  }
  if (s.rail.startsWith("plugin:")) {
    return;
  }
}

if (wb) {
  bindIme(deskInput);
  wb.onSettingsUpdated(() => {
    void paintTheme();
    void refreshWorkbenchPlugins();
    if (s.rail === "connect") void refreshList();
    if (s.rail === "desk") {
      void (async () => {
        const config = await wb?.getConfig?.().catch(() => null);
        const nextId = config?.characterId ?? "";
        if (nextId && nextId !== s.currentCharacterId) {
          s.currentCharacterId = nextId;
          s.deskScope = "character";
          s.deskSessionId = "";
          s.deskReadonly = false;
          void refreshDesk();
        }
      })();
    }
  });
  mcpRevealBtn.addEventListener("click", () => {
    void wb.revealMcpConfig().catch((error) => {
      showNote(error instanceof Error ? error.message : "无法打开配置");
    });
  });
  mcpProbeBtn.addEventListener("click", () => {
    const server = parseMcpForm();
    if (!server.name || !server.command) {
      mcpFormErr.textContent = "填写 id 与 command";
      return;
    }
    mcpFormErr.textContent = "";
    void runMcpProbe(server);
  });
  mcpForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const server = parseMcpForm();
    if (!server.name || !server.command) {
      mcpFormErr.textContent = "填写 id 与 command";
      return;
    }
    mcpFormErr.textContent = "";
    void (async () => {
      const result = await wb.upsertMcpServer(server);
      mcpProbeOut.hidden = false;
      if (result.ok && result.server) {
        mcpProbeOut.textContent = `已连接\n${result.server.toolNames.join("\n") || "（无工具）"}`;
      } else {
        mcpProbeOut.textContent = `连接失败\n${result.server?.lastError || "未知错误"}`;
      }
      await refreshConnect();
    })().catch((error) => {
      mcpFormErr.textContent = error instanceof Error ? error.message : "连接失败";
    });
  });
  for (const btn of Array.from(document.querySelectorAll("[data-rail]"))) {
    btn.addEventListener("click", () => {
      const next = (btn as HTMLButtonElement).dataset.rail;
      if (next !== "desk" && next !== "connect" && next !== "kb") return;
      if (next === s.rail) return;
      closePluginPanel();
      void (async () => {
        s.rail = next;
        document.querySelectorAll("[data-rail]").forEach((node) => {
          node.classList.toggle("active", (node as HTMLElement).dataset.rail === s.rail);
        });
        s.currentId = "";
        currentEl.textContent = next === "kb" ? "知识库" : next === "desk" ? "共享画布" : "连接";
        applyChrome();
        await refreshList();
      })();
    });
  }
  kbNewBtn.addEventListener("click", () => {
    kbNewRow.hidden = false;
    kbNewInput.value = "";
    kbNewInput.focus();
  });
  const createKb = async (): Promise<void> => {
    const name = kbNewInput.value.trim();
    if (!name || !wb) return;
    kbNewRow.hidden = true;
    try {
      await wb.createKbCollection(name);
      await refreshKb();
    } catch (error) {
      showNote(error instanceof Error ? error.message : "创建失败");
    }
  };
  kbNewOk.addEventListener("click", () => {
    void createKb();
  });
  kbNewInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void createKb();
    }
  });
  kbRefreshBtn.addEventListener("click", () => {
    void refreshKb();
  });
  kbReindexBtn.addEventListener("click", () => {
    if (!wb) return;
    void (async () => {
      try {
        const { chunks } = await wb.reindexKb();
        showNote(`已重建 ${chunks} 个分块的索引`);
      } catch (error) {
        showNote(error instanceof Error ? error.message : "重建失败");
      }
    })();
  });
  kbFileBtn.addEventListener("click", () => {
    kbFile.value = "";
    kbFile.click();
  });
  kbFile.addEventListener("change", () => {
    const file = kbFile.files?.[0];
    if (file) void handleKbFile(file);
  });
  kbUrlBtn.addEventListener("click", () => {
    void importKbUrl();
  });
  kbExportBtn.addEventListener("click", () => {
    void exportDb();
  });
  kbImportForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!wb || !s.kbCollectionId) return;
    const title = kbImportTitle.value.trim();
    const text = kbImportText.value.trim();
    if (!text) return;
    void (async () => {
      try {
        const result = await wb.importKbDocument(s.kbCollectionId, { title: title || "未命名文档", text, sourceName: s.kbSourceName });
        s.kbSourceName = "";
        kbImportText.value = "";
        kbImportTitle.value = "";
        if (result.action === "skipped") {
          showNote("内容未变化，已跳过（去重）");
        } else if (result.action === "updated") {
          showNote("已覆盖更新，后台重新处理中");
        } else {
          showNote("已导入，后台处理中");
        }
        window.setTimeout(() => {
          void renderKbPanel();
        }, 1500);
      } catch (error) {
        showNote(error instanceof Error ? error.message : "导入失败");
      }
    })();
  });
  kbSearchBtn.addEventListener("click", () => {
    void runKbSearch();
  });
  kbSearchInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void runKbSearch();
    }
  });
  deskNewBtn.addEventListener("click", () => {
    if (s.deskScope !== "character" || s.deskReadonly) {
      showNote("只读模式，切回当前角色才能新建会话");
      return;
    }
    void (async () => {
      const created = await wb.createSession("新会话", "desk");
      s.deskSessionId = created.id;
      await refreshDesk();
    })();
  });
  deskResetBtn.addEventListener("click", () => {
    if (s.deskScope !== "character" || s.deskReadonly) {
      showNote("只读模式，切回当前角色才能新建会话");
      return;
    }
    void (async () => {
      const created = await wb.createSession("新会话", "desk");
      s.deskSessionId = created.id;
      s.deskViewingTurnId = null;
      s.deskTurns = [];
      paintDeskActivity();
      s.deskSessions = await wb.listSessions("desk", s.deskScope);
      paintDeskSessions();
      currentEl.textContent = created.title || "共享画布";
      await loadDeskBoard();
    })();
  });
  bindDeskScope();
  deskLiveBtn.addEventListener("click", () => {
    s.deskViewingTurnId = null;
    showDeskBoard(s.deskLiveItems, false);
    paintDeskActivity();
  });
  deskAttachBtn.addEventListener("click", () => {
    deskFile.click();
  });
  deskFile.addEventListener("change", () => {
    if (deskFile.files) void addDeskFiles(deskFile.files);
    deskFile.value = "";
  });
  deskInput.addEventListener("paste", (event) => {
    const files = event.clipboardData?.files;
    if (files && files.length) {
      event.preventDefault();
      void addDeskFiles(files);
    }
  });
  deskBoardEl.addEventListener("paste", (event) => {
    const files = event.clipboardData?.files;
    if (files && files.length) {
      event.preventDefault();
      void addDeskFiles(files);
    }
  });
  const bindFileDrop = (target: HTMLElement): void => {
    let depth = 0;
    const hasFiles = (drag: DragEvent): boolean => Boolean(drag.dataTransfer?.types.includes("Files"));
    const clear = (): void => {
      depth = 0;
      target.classList.remove("is-file-drop");
    };
    target.addEventListener("dragenter", (event) => {
      const drag = event as DragEvent;
      if (!hasFiles(drag)) {
        return;
      }
      drag.preventDefault();
      depth += 1;
      target.classList.add("is-file-drop");
    });
    target.addEventListener("dragover", (event) => {
      const drag = event as DragEvent;
      if (!hasFiles(drag)) {
        return;
      }
      drag.preventDefault();
      if (drag.dataTransfer) {
        drag.dataTransfer.dropEffect = "copy";
      }
      target.classList.add("is-file-drop");
    });
    target.addEventListener("dragleave", () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        target.classList.remove("is-file-drop");
      }
    });
    target.addEventListener("drop", (event) => {
      const drag = event as DragEvent;
      const files = drag.dataTransfer?.files;
      clear();
      if (!files || files.length === 0) {
        return;
      }
      drag.preventDefault();
      void addDeskFiles(files);
    });
    window.addEventListener("dragend", clear);
  };
  bindFileDrop(deskChatForm);
  bindFileDrop(deskBoardEl);
  deskChatForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void sendDeskChat();
  });
  deskStop.addEventListener("click", () => {
    wb?.abortChat();
  });
  void paintTheme();
  void refreshWorkbenchPlugins();
  void refreshList();
}
