"use strict";
function mountHoshiTodo(root) {
  var api = window.acquireHoshiApi();
  root.classList.add("todo-app");
  root.innerHTML =
    '<div class="todo-tabs">' +
    '<button type="button" class="todo-tab is-on" data-tab="list">待办</button>' +
    '<button type="button" class="todo-tab" data-tab="chat">会话</button>' +
    '<span class="todo-tabs-spacer"></span>' +
    '<button type="button" class="todo-sync">同步</button>' +
    "</div>" +
    '<div class="todo-page" data-page="list">' +
    '<div class="todo-meta">还没同步过</div>' +
    '<div class="todo-list"></div>' +
    '<div class="todo-empty">没有待办<br /><span>点右上角「同步」从微信消息里整理</span></div>' +
    "</div>" +
    '<div class="todo-page" data-page="chat" hidden>' +
    '<div class="todo-search">' +
    '<input class="todo-search-input" type="search" placeholder="搜索消息" />' +
    '<label class="todo-scope"><input type="checkbox" class="todo-scope-input" />只搜当前会话</label>' +
    "</div>" +
    '<div class="todo-chat-list"></div>' +
    '<button type="button" class="todo-more" hidden>加载更多会话</button>' +
    '<div class="todo-msg-list" hidden></div>' +
    "</div>";

  var tabs = root.querySelectorAll(".todo-tab");
  var pages = root.querySelectorAll(".todo-page");
  var metaEl = root.querySelector(".todo-meta");
  var listEl = root.querySelector(".todo-list");
  var emptyEl = root.querySelector(".todo-empty");
  var syncBtn = root.querySelector(".todo-sync");
  var chatListEl = root.querySelector(".todo-chat-list");
  var msgListEl = root.querySelector(".todo-msg-list");
  var searchInput = root.querySelector(".todo-search-input");
  var scopeInput = root.querySelector(".todo-scope-input");
  var moreBtn = root.querySelector(".todo-more");

  var todos = [];
  var meta = { lastSyncAt: 0, lastError: "", count: 0 };
  var sessions = [];
  var chatLimit = 40;
  var currentChat = "";
  var syncing = false;

  function pad2(n) {
    return (n < 10 ? "0" : "") + n;
  }

  function stamp(ms) {
    var d = new Date(ms);
    return (
      d.getFullYear() +
      "-" +
      pad2(d.getMonth() + 1) +
      "-" +
      pad2(d.getDate()) +
      " " +
      pad2(d.getHours()) +
      ":" +
      pad2(d.getMinutes())
    );
  }

  function decode(raw, fallback) {
    if (!raw) return fallback;
    try {
      var value = JSON.parse(raw);
      return value == null ? fallback : value;
    } catch {
      return fallback;
    }
  }

  function syncErrorText(result) {
    var r = result || {};
    if (r.error) return r.error;
    var map = {
      parse: "待办格式没解析出来",
      no_model: "没有配置模型",
      cli: "微信读取失败",
      busy: "正在同步",
      disabled: "微信读取未启用",
      empty: "没有可整理的消息"
    };
    return map[r.reason] || r.reason || "未知原因";
  }

  function paintMeta() {
    if (syncing) return;
    if (meta && meta.lastError) {
      metaEl.textContent = "同步失败：" + meta.lastError;
      metaEl.classList.add("is-error");
      return;
    }
    metaEl.classList.remove("is-error");
    metaEl.textContent = meta && meta.lastSyncAt ? "上次同步 " + stamp(meta.lastSyncAt) : "还没同步过";
  }

  function priorityClass(item) {
    return item.priority === "high" ? " is-high" : item.priority === "low" ? " is-low" : "";
  }

  function dayKey(ms) {
    if (!ms) return "";
    var d = new Date(ms);
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function appendRow(item) {
    var row = document.createElement("label");
    row.className = "todo-row" + (item.done ? " is-done" : "") + priorityClass(item);
    var check = document.createElement("input");
    check.type = "checkbox";
    check.checked = item.done === true;
    check.addEventListener("change", function () {
      item.done = check.checked;
      if (item.done) item.doneAt = Date.now();
      else delete item.doneAt;
      persistTodos();
      paintTodos();
    });
    var body = document.createElement("span");
    body.className = "todo-row-body";
    var title = document.createElement("span");
    title.className = "todo-row-title";
    title.textContent = item.title || "";
    body.appendChild(title);
    var sub = [];
    if (item.due) sub.push("截止 " + item.due);
    if (item.chat) sub.push(item.chat);
    if (sub.length) {
      var hint = document.createElement("span");
      hint.className = "todo-row-hint";
      hint.textContent = sub.join(" · ");
      body.appendChild(hint);
    }
    row.appendChild(check);
    row.appendChild(body);
    listEl.appendChild(row);
  }

  function paintTodos() {
    listEl.replaceChildren();
    var open = todos.filter(function (item) { return !item.done; });
    var done = todos.filter(function (item) { return item.done; });
    emptyEl.hidden = todos.length > 0;
    open.forEach(appendRow);
    if (done.length) {
      var head = document.createElement("div");
      head.className = "todo-section";
      head.textContent = "已完成";
      listEl.appendChild(head);
      var groups = {};
      var order = [];
      done.forEach(function (item) {
        var key = dayKey(item.doneAt) || "更早";
        if (!groups[key]) {
          groups[key] = [];
          order.push(key);
        }
        groups[key].push(item);
      });
      order.sort(function (a, b) {
        if (a === "更早") return 1;
        if (b === "更早") return -1;
        return a < b ? 1 : -1;
      });
      order.forEach(function (key) {
        var day = document.createElement("div");
        day.className = "todo-day";
        day.textContent = key;
        listEl.appendChild(day);
        groups[key].sort(function (a, b) { return (b.doneAt || 0) - (a.doneAt || 0); });
        groups[key].forEach(appendRow);
      });
    }
    paintMeta();
  }

  function persistTodos() {
    void api.storage.set("todos", JSON.stringify(todos));
  }

  function normTitle(title) {
    return String(title || "")
      .replace(/（[^）]*）|\([^)]*\)/g, "")
      .replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "")
      .toLowerCase();
  }

  function sameTodo(a, b) {
    var left = normTitle(a.title);
    var right = normTitle(b.title);
    if (!left || !right) return false;
    if (left === right) return true;
    var chatA = String(a.chat || "").trim();
    var chatB = String(b.chat || "").trim();
    var chatLoose = !chatA || !chatB || chatA === chatB;
    var short = left.length <= right.length ? left : right;
    var long = left.length <= right.length ? right : left;
    var contained = short.length >= 6 && long.indexOf(short) >= 0;
    var doneSide = a.done === true || b.done === true;
    function grams(text) {
      var set = {};
      if (text.length < 2) {
        if (text) set[text] = 1;
        return set;
      }
      for (var i = 0; i < text.length - 1; i += 1) set[text.slice(i, i + 2)] = 1;
      return set;
    }
    var aGrams = grams(left);
    var bGrams = grams(right);
    var inter = 0;
    var aSize = 0;
    var bSize = 0;
    for (var key in aGrams) {
      aSize += 1;
      if (bGrams[key]) inter += 1;
    }
    for (var key2 in bGrams) bSize += 1;
    var union = aSize + bSize - inter;
    var score = union > 0 ? inter / union : 0;
    if (doneSide && (contained || score >= (chatLoose ? 0.16 : 0.25))) return true;
    if (!chatLoose) return false;
    return contained || score >= 0.4;
  }

  function absorbTodo(keep, extra) {
    if (!keep.due && extra.due) keep.due = extra.due;
    var rank = { high: 2, normal: 1, low: 0 };
    if ((rank[extra.priority] || 1) > (rank[keep.priority] || 1)) keep.priority = extra.priority;
    if (!keep.source && extra.source) keep.source = extra.source;
    if (extra.done && !keep.done) {
      keep.done = true;
      if (extra.doneAt) keep.doneAt = extra.doneAt;
    }
  }

  function dedupeTodos(list) {
    var out = [];
    list.forEach(function (item) {
      var hit = null;
      for (var i = 0; i < out.length; i += 1) {
        if (sameTodo(out[i], item)) {
          hit = out[i];
          break;
        }
      }
      if (!hit) out.push(item);
      else absorbTodo(hit, item);
    });
    return out;
  }

  function restore() {
    return Promise.all([api.storage.get("todos"), api.storage.get("meta")]).then(function (values) {
      var saved = decode(values[0], []);
      var list = Array.isArray(saved) ? saved : [];
      todos = dedupeTodos(list);
      if (JSON.stringify(todos) !== JSON.stringify(list)) persistTodos();
      var savedMeta = decode(values[1], {});
      meta = savedMeta && typeof savedMeta === "object" ? savedMeta : { lastSyncAt: 0, lastError: "", count: 0 };
      paintTodos();
    });
  }

  function runSync() {
    if (syncing) return;
    syncing = true;
    syncBtn.disabled = true;
    syncBtn.textContent = "同步中";
    metaEl.classList.remove("is-error");
    metaEl.textContent = "正在整理最近的消息…";
    api.wechat
      .request("/v1/wechat/sync", { method: "POST", body: { force: false } })
      .then(function (result) {
        var r = result || {};
        if (r.ok === false) {
          meta.lastError = syncErrorText(r);
        } else {
          meta.lastError = "";
          meta.lastSyncAt = Date.now();
        }
      })
      .catch(function (error) {
        meta.lastError = error && error.message ? error.message : "请求失败";
      })
      .then(function () {
        syncing = false;
        syncBtn.disabled = false;
        syncBtn.textContent = "同步";
        paintMeta();
      });
  }

  function parseSessions(raw) {
    var list = decode(raw, []);
    if (!Array.isArray(list)) return [];
    return list
      .map(function (item) {
        if (!item || typeof item !== "object") return null;
        var chat = String(item.chat || item.username || "");
        if (!chat) return null;
        return {
          chat: chat,
          isGroup: item.is_group === true,
          unread: Number(item.unread) || 0,
          lastMessage: String(item.last_message || ""),
          time: String(item.time || "")
        };
      })
      .filter(Boolean);
  }

  function parseMessages(raw) {
    var data = decode(raw, null);
    var list = Array.isArray(data) ? data : data && Array.isArray(data.messages) ? data.messages : [];
    return list
      .map(function (item) {
        if (typeof item === "string") return { text: item };
        if (!item || typeof item !== "object") return null;
        var text = item.content || item.text || item.message || "";
        return text ? { text: String(text) } : null;
      })
      .filter(Boolean);
  }

  function paintSessions() {
    chatListEl.replaceChildren();
    if (!sessions.length) {
      var tip = document.createElement("div");
      tip.className = "todo-empty";
      tip.textContent = "没有会话，确认微信读取已启用";
      chatListEl.appendChild(tip);
      return;
    }
    sessions.forEach(function (session) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "todo-chat";
      var name = document.createElement("span");
      name.className = "todo-chat-name";
      name.textContent = (session.isGroup ? "群 · " : "") + session.chat;
      var last = document.createElement("span");
      last.className = "todo-chat-last";
      last.textContent = session.lastMessage || "（无消息）";
      var time = document.createElement("span");
      time.className = "todo-chat-time";
      time.textContent = session.unread > 0 ? "未读 " + session.unread : session.time;
      btn.appendChild(name);
      btn.appendChild(last);
      btn.appendChild(time);
      btn.addEventListener("click", function () {
        openChat(session.chat);
      });
      chatListEl.appendChild(btn);
    });
  }

  function paintMessages(messages) {
    msgListEl.replaceChildren();
    if (!messages.length) {
      var tip = document.createElement("div");
      tip.className = "todo-empty";
      tip.textContent = "没有消息";
      msgListEl.appendChild(tip);
      return;
    }
    messages.forEach(function (message) {
      var row = document.createElement("div");
      row.className = "todo-msg";
      row.textContent = message.text;
      msgListEl.appendChild(row);
    });
  }

  function showChatList() {
    currentChat = "";
    msgListEl.hidden = true;
    chatListEl.hidden = false;
    setBackHandler(null);
  }

  function setBackHandler(fn) {
    var chrome = window.hoshiAppsChrome;
    if (chrome && chrome.setBackHandler) chrome.setBackHandler(fn);
  }

  function openChat(chat) {
    currentChat = chat;
    chatListEl.hidden = true;
    msgListEl.hidden = false;
    msgListEl.replaceChildren();
    setBackHandler(function () {
      showChatList();
      return true;
    });
    api.wechat
      .request("/v1/wechat/history?chat=" + encodeURIComponent(chat) + "&limit=50&format=json")
      .then(function (result) {
        var data = result && result.ok ? result.data : null;
        paintMessages(parseMessages(JSON.stringify(data)));
      });
  }

  function loadSessions(limit) {
    var want = limit || chatLimit;
    if (moreBtn) moreBtn.disabled = true;
    return api.wechat.request("/v1/wechat/sessions?limit=" + want).then(function (result) {
      var data = result && result.ok ? result.data : [];
      sessions = parseSessions(JSON.stringify(data));
      chatLimit = want;
      paintSessions();
      if (moreBtn) {
        moreBtn.hidden = sessions.length < want || want >= 500;
        moreBtn.disabled = false;
      }
    });
  }

  function switchTab(name) {
    setBackHandler(null);
    Array.prototype.forEach.call(tabs, function (tab) {
      tab.classList.toggle("is-on", tab.getAttribute("data-tab") === name);
    });
    Array.prototype.forEach.call(pages, function (page) {
      var on = page.getAttribute("data-page") === name;
      page.hidden = !on;
      if (on && name === "chat" && !sessions.length) void loadSessions();
    });
  }

  Array.prototype.forEach.call(tabs, function (tab) {
    tab.addEventListener("click", function () {
      switchTab(tab.getAttribute("data-tab"));
    });
  });

  syncBtn.addEventListener("click", function () {
    runSync();
  });

  if (moreBtn) {
    moreBtn.addEventListener("click", function () {
      void loadSessions(Math.min(chatLimit + 40, 500));
    });
  }

  searchInput.addEventListener("keydown", function (event) {
    if (event.key !== "Enter") return;
    var keyword = searchInput.value.trim();
    if (!keyword) {
      if (currentChat) openChat(currentChat);
      return;
    }
    var route = "/v1/wechat/search?keyword=" + encodeURIComponent(keyword) + "&limit=30";
    if (scopeInput.checked && currentChat) route += "&chat=" + encodeURIComponent(currentChat);
    msgListEl.hidden = false;
    msgListEl.replaceChildren();
    api.wechat.request(route).then(function (result) {
      var data = result && result.ok ? result.data : null;
      paintMessages(parseMessages(JSON.stringify(data)));
    });
  });

  api.storage.subscribe(function (key, value) {
    if (key === "todos") {
      todos = decode(value, []);
      if (!Array.isArray(todos)) todos = [];
      paintTodos();
    } else if (key === "meta") {
      meta = decode(value, meta);
      paintMeta();
    }
  });

  void restore();
}
window.mountHoshiTodo = mountHoshiTodo;
