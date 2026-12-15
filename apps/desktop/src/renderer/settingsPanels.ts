function memoryAckBadge(ackedAt: string | null | undefined): string {
  return ackedAt ? "" : "未确认";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderUsageTotals(el: HTMLElement, totals: UsageTotals): void {
  el.innerHTML = `
    <div class="usage-card"><span>输入</span><strong>${totals.promptTokens}</strong></div>
    <div class="usage-card"><span>输出</span><strong>${totals.completionTokens}</strong></div>
    <div class="usage-card"><span>缓存</span><strong>${totals.cachedTokens}</strong></div>
    <div class="usage-card"><span>合计</span><strong>${totals.totalTokens}</strong></div>
    <div class="usage-card"><span>轮次</span><strong>${totals.turns}</strong></div>
  `;
}

function renderUsageSessions(el: HTMLElement, sessions: UsageSummary["sessions"]): void {
  if (sessions.length === 0) {
    el.innerHTML = `<p class="field-hint">暂无用量记录</p>`;
    return;
  }
  el.innerHTML = sessions
    .map(
      (item) =>
        `<div class="usage-session"><span class="usage-session-title">${escapeHtml(item.title)}</span><span>↑${item.promptTokens} ↓${item.completionTokens} · ${item.totalTokens}</span></div>`
    )
    .join("");
}

function usagePurposeLabel(purpose: string): string {
  if (purpose === "chat") {
    return "对话";
  }
  if (purpose === "tool") {
    return "工具";
  }
  if (purpose === "compact") {
    return "压缩";
  }
  if (purpose === "extract") {
    return "记忆";
  }
  if (purpose === "asr") {
    return "语音识别";
  }
  if (purpose === "vision") {
    return "识图";
  }
  if (purpose === "sync") {
    return "待办同步";
  }
  return purpose;
}

function renderUsagePurpose(
  el: HTMLElement,
  byPurpose: UsageSummary["byPurpose"] | undefined
): void {
  const order = ["chat", "tool", "compact", "extract", "asr", "vision", "sync"];
  if (!byPurpose) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML = order
    .map((purpose) => {
      const item = byPurpose[purpose];
      const all = item?.all;
      if (!all) {
        return "";
      }
      return `<div class="usage-session"><span class="usage-session-title">${usagePurposeLabel(purpose)}</span><span>↑${all.promptTokens} ↓${all.completionTokens} · ${all.totalTokens}（今日 ${item.today.totalTokens}）</span></div>`;
    })
    .join("");
}

function memoryKindLabel(kind: string): string {
  if (kind === "identity") {
    return "身份";
  }
  if (kind === "preference") {
    return "偏好";
  }
  if (kind === "habit") {
    return "习惯";
  }
  if (kind === "agreement") {
    return "约定";
  }
  return "其他";
}

function renderMemoryTitle(text: string, userTitle: string): string {
  const title = (userTitle || "").trim();
  if (!title || title === "老师") {
    return text;
  }
  return text.replace(/(^|[\s，。！？、；：,.!?;:（）()「」『』“”"'…—\-])(老师)/g, (_match, lead: string) => `${lead}${title}`);
}

function renderMemories(memories: MemoryItem[], userTitle = "老师"): void {
  const list = document.getElementById("memory-list") as HTMLDivElement;
  if (memories.length === 0) {
    list.innerHTML = `<p class="memory-empty">暂无长期记忆</p>`;
    return;
  }
  const groups = ["identity", "agreement", "preference", "habit", "other"];
  const activeHtml = groups
    .map((kind) => {
      const items = memories.filter((item) => item.kind === kind);
      if (items.length === 0) {
        return "";
      }
      const cards = items
        .map(
          (item) => {
            const source = item.meta?.source === "knowledge" && item.meta.documentTitle
              ? `<div class="memory-source">📄 来自《${escapeHtml(item.meta.documentTitle)}》</div>`
              : "";
            const ack = memoryAckBadge(item.ackedAt);
            const ackHtml = ack ? `<span class="memory-ack">${escapeHtml(ack)}</span>` : "";
            const scope = item.scope === "user" ? "共享" : "本角色";
            const rendered = renderMemoryTitle(item.text, userTitle);
            const preview = rendered !== item.text
              ? `<div class="memory-preview">${escapeHtml(rendered)}</div>`
              : "";
            return `<article class="memory-card" data-memory-id="${escapeHtml(item.id)}">
        <div class="memory-card-body">
          <div class="memory-kind">${escapeHtml(memoryKindLabel(item.kind))}<span class="memory-scope">${scope}</span>${ackHtml}</div>
          <input data-memory-text="${escapeHtml(item.id)}" value="${escapeHtml(item.text)}" />
          ${preview}
          ${source}
        </div>
        <div class="memory-card-actions">
          <button type="button" data-memory-save="${escapeHtml(item.id)}">保存</button>
          <button type="button" class="memory-delete" data-memory-delete="${escapeHtml(item.id)}">删除</button>
        </div>
      </article>`;
          }
        )
        .join("");
      return `<h2 class="memory-group">${escapeHtml(memoryKindLabel(kind))}</h2>${cards}`;
    })
    .join("");
  list.innerHTML = activeHtml;
}

const PLUGIN_PERMISSION_LABELS: Record<string, string> = {
  storage: "存储",
  notify: "通知",
  openExternal: "打开外部链接",
  pickFiles: "选择文件",
  listApps: "读取应用列表",
  events: "事件钩子",
  ui: "界面",
  network: "网络"
};

const PLUGIN_EVENT_LABELS: Record<string, string> = {
  "app.ready": "应用就绪",
  "chat.user_message": "用户消息",
  "chat.assistant_reply": "助手回复",
  "memory.written": "写入记忆"
};

function pluginPermissionTags(permissions: string[]): string {
  if (!permissions || permissions.length === 0) {
    return `<span class="plugin-tag plugin-tag-muted">无权限</span>`;
  }
  return permissions
    .map(
      (permission) =>
        `<span class="plugin-tag">${escapeHtml(PLUGIN_PERMISSION_LABELS[permission] ?? permission)}</span>`
    )
    .join("");
}

function pluginContributesSummary(contributes: Partial<PluginContributesView> | undefined): string {
  const parts: string[] = [];
  const tools = contributes?.tools ?? [];
  const ui = contributes?.ui ?? [];
  const events = contributes?.events ?? [];
  if (tools.length > 0) {
    parts.push(`工具：${tools.map((tool) => tool.id).join("、")}`);
  }
  if (ui.length > 0) {
    parts.push(`界面：${ui.map((item) => item.title || item.id).join("、")}`);
  }
  if (events.length > 0) {
    parts.push(`事件：${events.map((event) => PLUGIN_EVENT_LABELS[event] ?? event).join("、")}`);
  }
  return parts.join(" · ");
}

function pluginSourceLabel(plugin: PluginMarketItem, installed: WorkshopInstalledRecord | undefined): string {
  if (plugin.source === "workshop" || installed) {
    const preview = plugin.preview ?? installed?.preview;
    return preview ? "工坊 · 预览版" : "工坊";
  }
  return plugin.source === "builtin" ? "内置" : "本地";
}

function renderPlugins(
  plugins: PluginMarketItem[],
  installed: Record<string, WorkshopInstalledRecord>
): void {
  const list = document.getElementById("plugin-list") as HTMLDivElement;
  if (plugins.length === 0) {
    list.innerHTML = `<p class="plugin-empty">暂无插件</p>`;
    return;
  }
  list.innerHTML = plugins
    .map((plugin) => {
      const record = installed[plugin.id];
      const source = pluginSourceLabel(plugin, record);
      const fieldId = plugin.error ? plugin.key : plugin.id;
      const fields =
        plugin.settingsFields.length > 0
          ? plugin.settingsFields
              .map((field) => {
                const value = escapeHtml(plugin.config[field.key] ?? field.default ?? "");
                const placeholder = field.placeholder
                  ? ` placeholder="${escapeHtml(field.placeholder)}"`
                  : "";
                const label = `${escapeHtml(field.label)}${field.required ? "（必填）" : ""}`;
                if (field.type === "textarea") {
                  return `<label>${label}<textarea data-plugin-id="${escapeHtml(fieldId)}" data-field-key="${escapeHtml(field.key)}">${value}</textarea></label>`;
                }
                const inputType = field.type === "password" || field.secret ? "password" : "text";
                return `<label>${label}<input type="${inputType}" data-plugin-id="${escapeHtml(fieldId)}" data-field-key="${escapeHtml(field.key)}" value="${value}"${placeholder} /></label>`;
              })
              .join("")
          : "";
      const error = plugin.error ? `<p class="plugin-error">${escapeHtml(plugin.error)}</p>` : "";
      const disabled = plugin.error ? " disabled" : "";
      const checked = plugin.enabled ? " checked" : "";
      const ref = plugin.installRef ?? record?.sourceRef;
      const commit = plugin.installedCommit ?? record?.commit;
      const metaParts = [source, plugin.version];
      if (plugin.author) metaParts.push(plugin.author);
      if (commit) metaParts.push(`commit ${commit.slice(0, 7)}`);
      const refLine = ref ? `<div class="plugin-meta">来源：${escapeHtml(ref)}</div>` : "";
      const summary = pluginContributesSummary(plugin.contributes);
      const summaryLine = summary ? `<div class="plugin-meta">${escapeHtml(summary)}</div>` : "";
      const perms = `<div class="plugin-tags">${pluginPermissionTags(plugin.permissions ?? [])}</div>`;
      const actions: string[] = [];
      if (plugin.source === "workshop" || record) {
        actions.push(
          `<button type="button" data-plugin-update="${escapeHtml(plugin.id)}">更新</button>`
        );
        if (plugin.canRollback || (record && record.rollback.length > 0)) {
          const prev = record?.rollback[0]?.version;
          actions.push(
            `<button type="button" data-plugin-rollback="${escapeHtml(plugin.id)}">回滚${prev ? `到 ${escapeHtml(prev)}` : ""}</button>`
          );
        }
        actions.push(
          `<button type="button" data-plugin-uninstall="${escapeHtml(plugin.id)}">卸载</button>`
        );
      }
      const actionsLine =
        actions.length > 0 ? `<div class="plugin-actions">${actions.join("")}</div>` : "";
      return `<article class="plugin-card" data-plugin-key="${escapeHtml(plugin.key)}">
        <div class="plugin-card-head">
          <div>
            <h2>${escapeHtml(plugin.name)}</h2>
            <div class="plugin-meta">${metaParts.map(escapeHtml).join(" · ")}</div>
            ${refLine}
            ${summaryLine}
            <p class="plugin-desc">${escapeHtml(plugin.description)}</p>
            ${perms}
            ${error}
          </div>
          <label class="plugin-toggle"><input type="checkbox" data-plugin-enable="${escapeHtml(plugin.id)}"${checked}${disabled} />启用</label>
        </div>
        <div class="plugin-fields">${fields}</div>
        ${actionsLine}
      </article>`;
    })
    .join("");
}

function renderWorkshopCatalog(
  catalog: WorkshopCatalogItem[],
  installed: Record<string, WorkshopInstalledRecord>
): void {
  const list = document.getElementById("workshop-catalog") as HTMLDivElement | null;
  if (!list) return;
  const entries = catalog.filter((item) => !installed[item.id]);
  if (entries.length === 0) {
    list.innerHTML = `<p class="plugin-empty">${catalog.length === 0 ? "目录为空或读取失败" : "目录中的插件均已安装"}</p>`;
    return;
  }
  list.innerHTML = entries
    .map((item) => {
      const url = `https://github.com/TsukimiAI/hoshi-plugins/tree/main/plugins/${item.id}`;
      const summary = pluginContributesSummary(item.contributes);
      const title = item.name || item.id;
      const meta = [item.version, item.author].filter(Boolean).join(" · ");
      return `<article class="plugin-card" data-catalog-id="${escapeHtml(item.id)}">
        <div class="plugin-card-head">
          <div>
            <h2>${escapeHtml(title)}</h2>
            <div class="plugin-meta">${escapeHtml(meta)}</div>
            ${summary ? `<div class="plugin-meta">${escapeHtml(summary)}</div>` : ""}
            <p class="plugin-desc">${escapeHtml(item.description || "")}</p>
            <div class="plugin-tags">${pluginPermissionTags(item.permissions ?? [])}</div>
          </div>
          <button type="button" class="plugin-install-btn" data-workshop-install-url="${escapeHtml(url)}">安装</button>
        </div>
      </article>`;
    })
    .join("");
}

function renderWorkshopPreview(preview: WorkshopPreviewData): void {
  const box = document.getElementById("workshop-preview") as HTMLDivElement | null;
  if (!box) return;
  if (preview.candidates.length === 0) {
    box.innerHTML = `<p class="plugin-error">没有找到可安装的插件</p>`;
    return;
  }
  const multi = preview.candidates.length > 1;
  const cards = preview.candidates
    .map((candidate) => {
      const manifest = candidate.manifest;
      const summary = pluginContributesSummary(manifest.contributes);
      const required = (manifest.settings ?? []).filter((field) => field.required || field.secret);
      const requiredLine =
        required.length > 0
          ? `<div class="plugin-meta">安装后需填写：${required.map((field) => escapeHtml(field.label)).join("、")}</div>`
          : `<div class="plugin-meta">安装后可自动启用</div>`;
      const meta = [manifest.version, manifest.author].filter(Boolean).join(" · ");
      const installButton = multi
        ? ""
        : `<button type="button" class="plugin-install-btn" data-workshop-install-url="${escapeHtml(preview.url)}">安装${candidate.preview ? "预览版" : ""}</button>`;
      return `<article class="plugin-card workshop-preview-card">
        <div class="plugin-card-head">
          <div>
            <h2>${escapeHtml(manifest.name)}</h2>
            <div class="plugin-meta">${escapeHtml(meta)} · ${escapeHtml(candidate.sourceRef)} · ${escapeHtml(candidate.commit.slice(0, 7))}${candidate.preview ? " · 预览版" : ""}</div>
            <p class="plugin-desc">${escapeHtml(manifest.description)}</p>
            ${summary ? `<div class="plugin-meta">${escapeHtml(summary)}</div>` : ""}
            ${requiredLine}
            <div class="plugin-tags">${pluginPermissionTags(manifest.permissions ?? [])}</div>
          </div>
          ${installButton}
        </div>
      </article>`;
    })
    .join("");
  const warning = multi
    ? `<p class="plugin-error">该 PR 涉及多个插件，请分别安装</p>`
    : "";
  box.innerHTML = `${warning}${cards}`;
}

