const CHAT_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const CHAT_IMAGE_MAX_BYTES = 1_350_000;
const CHAT_IMAGE_MAX_DATA_CHARS = 1_800_000;

function normalizePetMime(mime: string): string {
  const value = mime.trim().toLowerCase();
  return value === "image/jpg" ? "image/jpeg" : value;
}

async function readPetImage(
  file: File
): Promise<{ mime: string; data: string; preview: string } | { error: string }> {
  const mime = normalizePetMime(file.type);
  if (!CHAT_IMAGE_MIMES.has(mime)) {
    return { error: "只支持 png、jpeg、webp、gif" };
  }
  if (file.size > CHAT_IMAGE_MAX_BYTES) {
    return { error: "单张图片太大" };
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("读图失败"));
    reader.readAsDataURL(file);
  });
  const comma = dataUrl.indexOf(",");
  const data = dataUrl.slice(comma + 1).replace(/\s+/g, "");
  if (!data || data.length > CHAT_IMAGE_MAX_DATA_CHARS) {
    return { error: "单张图片太大" };
  }
  return { mime, data, preview: dataUrl };
}

async function bootstrap() {
  const pet = document.getElementById("pet") as HTMLImageElement;
  const petAnchor = document.getElementById("pet-anchor") as HTMLButtonElement;
  const scene = document.getElementById("scene") as HTMLElement;
  const fanMenu = document.getElementById("fan-menu") as HTMLDivElement;
  const fanSessionBtn = document.getElementById("fan-session-btn") as HTMLButtonElement;
  const fanAppsBtn = document.getElementById("fan-apps-btn") as HTMLButtonElement;
  const fanWorkbenchBtn = document.getElementById("fan-workbench-btn") as HTMLButtonElement;
  const fanSettingsBtn = document.getElementById("fan-settings-btn") as HTMLButtonElement;
  const dock = document.getElementById("dock") as HTMLDivElement;
  const sessionPanel = document.getElementById("session-panel") as HTMLDivElement;
  const pluginPanel = document.getElementById("plugin-panel") as HTMLDivElement;
  const pluginPanelTitle = document.getElementById("plugin-panel-title") as HTMLSpanElement;
  const pluginPanelBody = document.getElementById("plugin-panel-body") as HTMLDivElement;
  const pluginPanelClose = document.getElementById("plugin-panel-close") as HTMLButtonElement;
  const sessionsList = document.getElementById("sessions-list") as HTMLDivElement;
  const sessionScopeRow = document.getElementById("session-scope-row") as HTMLDivElement;
  const newSessionBtn = document.getElementById("new-session-btn") as HTMLButtonElement;
  const replies = document.getElementById("replies") as HTMLDivElement;
  const form = document.getElementById("chat-form") as HTMLFormElement;
  const input = document.getElementById("chat-input") as HTMLTextAreaElement;
  const petFile = document.getElementById("pet-file") as HTMLInputElement;
  const petAttachBtn = document.getElementById("pet-attach-btn") as HTMLButtonElement;
  const petAttachRow = document.getElementById("pet-attach-row") as HTMLDivElement;
  const status = document.getElementById("status") as HTMLSpanElement;
  const statusRow = document.getElementById("status-row") as HTMLDivElement;
  const screenBadge = document.getElementById("screen-badge") as HTMLDivElement;
  const screenBadgeText = screenBadge.querySelector(".screen-badge-text") as HTMLSpanElement;
  const sendBtn = document.getElementById("send-btn") as HTMLButtonElement;
  const pttBtn = document.getElementById("ptt-btn") as HTMLButtonElement;
  const liveBtn = document.getElementById("live-btn") as HTMLButtonElement;
  const hoshi = (window as Window & { hoshi?: HoshiApi }).hoshi;
  const pendingImages: Array<{ mime: string; data: string; preview: string }> = [];

  if (!hoshi) {
    status.textContent = "错误: preload 未就绪";
    return;
  }
  let handleAgentReady: () => void = () => undefined;
  hoshi.onAgentReady?.(() => handleAgentReady());

  mountPetAvatar({
    anchor: petAnchor,
    img: pet,
    status,
    loadManifest: () =>
      hoshi.live2dManifest
        ? hoshi.live2dManifest()
        : Promise.resolve({ ok: false as const, error: "缺少 Live2D 运行时" })
  });
  let lookFrame = 0;
  let lookBusy = false;
  let lookTargetX = 0;
  let lookTargetY = 0;
  let lookX = 0;
  let lookY = 0;
  let lookReady = false;
  const syncLook = (): void => {
    if (lookFrame !== 0) {
      window.cancelAnimationFrame(lookFrame);
      lookFrame = 0;
    }
    lookReady = false;
    if (!petAvatarLive()) {
      return;
    }
    const frame = (): void => {
      if (!petAvatarLive()) {
        lookFrame = 0;
        return;
      }
      lookFrame = window.requestAnimationFrame(frame);
      if (lookReady) {
        lookX += (lookTargetX - lookX) * 0.45;
        lookY += (lookTargetY - lookY) * 0.45;
        petAvatarLook(lookX, lookY);
      }
      if (lookBusy) {
        return;
      }
      lookBusy = true;
      void hoshi
        .cursorPoint()
        .then((point) => {
          const canvas = petAnchor.querySelector("canvas");
          if (!(canvas instanceof HTMLCanvasElement)) {
            return;
          }
          const rect = canvas.getBoundingClientRect();
          lookTargetX = point.x - rect.left;
          lookTargetY = point.y - rect.top;
          if (!lookReady) {
            lookX = lookTargetX;
            lookY = lookTargetY;
            lookReady = true;
          }
        })
        .catch(() => {})
        .finally(() => {
          lookBusy = false;
        });
    };
    frame();
  };
  const refreshAvatar = async (): Promise<void> => {
    const settings = await hoshi.getSettings();
    const appearance = settings.appearance;
    const avatarScale = (appearance as { avatarScale?: number } | undefined)?.avatarScale;
    stageSetScale(typeof avatarScale === "number" ? avatarScale : 1);
    const framing = (appearance as { live2dFraming?: string } | undefined)?.live2dFraming;
    stageSetFraming(framing === "full" || framing === "half" ? framing : "auto");
    const dir = appearance?.live2dDir ?? "";
    const auto = (appearance as {
      live2dAuto?: Record<string, Partial<Live2dAutoToggles>>;
    } | undefined)?.live2dAuto?.[dir];
    stageSetAuto({
      head: auto?.head ?? true,
      body: auto?.body ?? true,
      blink: auto?.blink ?? true,
      pose: auto?.pose ?? true,
      variety: auto?.variety ?? true,
      sound: auto?.sound ?? true,
      presets: auto?.presets
    });
    const requested: "sprite" | "live2d" = appearance?.avatar === "live2d" ? "live2d" : "sprite";
    await petAvatarApply(requested);
    const nextKind: "sprite" | "live2d" =
      requested === "live2d" && petAvatarLive() ? "live2d" : "sprite";
    syncLook();
    if (avatarKind === nextKind) {
      presenter.clearCache();
      presenter.refreshEmotion();
      return;
    }
    if (avatarKind !== null) {
      interruptSpeech();
    }
    avatarKind = nextKind;
    pet.hidden = nextKind === "live2d";
    if (nextKind === "live2d") {
      spriteAdapter = null;
      presenter.setAdapter(
        createLive2dAdapter({
          setEmotion: (emotion) => stageSetEmotion(emotion),
          setState: (state) => stageSetState(state),
          stopMouth: () => stageMouthStop(),
          attention: () => stageAttention(),
          gesture: (gesture) => stageSetGesture(gesture)
        })
      );
      return;
    }
    const adapter = createSpriteAdapter({
      img: pet,
      load: (emotion) => hoshi.getSpriteData(emotion),
      onError: () => {
        status.textContent = "错误: 立绘加载失败";
        dock.classList.remove("dock-hidden");
      }
    });
    spriteAdapter = adapter;
    presenter.setAdapter(adapter);
  };

  let config = await hoshi.getConfig();
  let characterId = config.characterId;
  if (config.presentation) {
    applyPresentation(config.presentation);
  }
  const gate = createTurnGate();
  let glanceToken: number | null = null;
  let avatarKind: "sprite" | "live2d" | null = null;
  let spriteAdapter: SpriteAdapter | null = null;
  const presenter = createPresentation({
    defaultEmotion: config.defaultEmotion,
    resetDelayMs: () => presentation.fadeDelayMs,
    timer: {
      set: (fn, ms) => window.setTimeout(fn, ms),
      clear: (handle) => window.clearTimeout(handle as number)
    }
  });
  let ttsEnabled = true;
  let initialSettings: HoshiSettings | null = null;
  try {
    initialSettings = await hoshi.getSettings();
    ttsEnabled = initialSettings?.voice?.ttsEnabled !== false;
  } catch {
    ttsEnabled = true;
  }
  const SESSION_PAGE_SIZE = 30;
  const sessionsState = {
    items: [] as SessionItem[],
    activeId: "" as string,
    scope: "character" as "character" | "all",
    readonly: false,
    hasMore: false,
    loadingMore: false
  };
  const FADE_ANIMATION_MS = 1800;
  let currentIgnoreMouse: boolean | null = true;
  let lastMouseX = -1;
  let lastMouseY = -1;
  let activePointerId: number | null = null;
  let activePointerCanToggle = false;
  let dragMoved = false;
  let startPointerX = 0;
  let startPointerY = 0;
  let lastPointerX = 0;
  let lastPointerY = 0;
  const state: RendererState = {
    fadeTimerId: null,
    panelIdleCloseTimerId: null,
    panelOpen: false
  };
  let fadeClearTimerId: number | null = null;
  let fadeGeneration = 0;
  let liveActive = false;
  let pttPointerId: number | null = null;
  let pttMaxTimer: number | null = null;
  let screenEnabled = false;
  let screenArm: number | null = null;
  let screenTimer: number | null = null;
  let screenCaptureBusy = false;
  let screenMemory = { sessionId: "", hash: "" };
  let screenSpokenAt = 0;
  let petLimits: { intervalMs: number; cooldownMs: number } | null = null;
  let glanceBusy = false;
  let glanceSpeechRun = 0;
  /** 本轮句号 -> 气泡，语音高亮用。 */
  let turnBubbles = new Map<number, HTMLDivElement>();
  /** 用户是否跟着看最新一句；上翻回看时不强拉滚动。 */
  let repliesFollow = true;
  replies.addEventListener(
    "scroll",
    () => {
      repliesFollow = nearRepliesBottom(replies);
    },
    { passive: true }
  );

  const displaySentence = async (
    text: string,
    emotion: Emotion,
    alive: () => boolean,
    first: boolean,
    index: number
  ): Promise<void> => {
    if (!alive()) {
      return;
    }
    // 先出字：切表情（拉立绘/动捕）可能耗几十毫秒，不能把气泡拖到声音后面。
    clearFadeTimer();
    const bubble = enqueueTypingBubble(replies, { trim: false, follow: repliesFollow });
    // 首句的淡入会让首字隐约看不到一百多毫秒，和语音对不上。
    if (first) {
      bubble.classList.remove("reply-enter");
    }
    bubble.dataset.turn = String(voice.activeRun());
    bubble.dataset.index = String(index);
    turnBubbles.set(index, bubble);
    setBubbleText(bubble, text);
    if (repliesFollow) {
      replies.scrollTop = replies.scrollHeight;
    }
  };

  const markSpeaking = (index: number): void => {
    for (const node of Array.from(replies.querySelectorAll(".reply-speaking"))) {
      node.classList.remove("reply-speaking");
    }
    const bubble = turnBubbles.get(index);
    if (!bubble) {
      return;
    }
    bubble.classList.add("reply-speaking");
    if (repliesFollow) {
      bubble.scrollIntoView({ block: "nearest" });
    }
  };

  const clearSpeaking = (): void => {
    for (const node of Array.from(replies.querySelectorAll(".reply-speaking"))) {
      node.classList.remove("reply-speaking");
    }
  };

  /** 开轮前补一张即时截图，不然实时语音只能用屏幕循环上一轮（最长 30s）的帧。 */
  const captureScreenForTurn = async (sessionId: string, text: string): Promise<void> => {
    if (!screenEnabled || !text) {
      return;
    }
    try {
      const join = await hoshi.glanceWillJoin(sessionId, text);
      if (!join) {
        return;
      }
      const shot = await hoshi.captureScreen();
      if (!shot.ok) {
        return;
      }
      await hoshi.putPetScreen({
        sessionId,
        mime: shot.mime,
        data: shot.data,
        hash: shot.hash
      });
      screenMemory = commitPetScreenUpload(screenMemory, { ok: true, sessionId, hash: shot.hash });
    } catch {
      /* 截不到就沿用槽里已有的画面 */
    }
  };

  let asrDraft = "";
  const clearOwnedAsrInput = (): void => {
    if (asrDraft && input.value === asrDraft) {
      input.value = "";
      input.style.height = "";
    }
    asrDraft = "";
  };
  const voice = new VoiceClient({
    getSessionId: () => ensureSession(),
    display: displaySentence,
    spoken: markSpeaking,
    spokenEnd: () => clearSpeaking(),
    emotion: (emotion) => {
      presenter.setEmotion(emotion);
    },
    state: (next) => {
      presenter.onVoiceState(next);
      if (next === "idle") {
        maybeStartWake();
      } else {
        void wake.stop();
      }
    },
    sentenceEmotion: (index, emotion, gesture) => {
      presenter.onSentenceStart(index, emotion, gesture);
    },
    speechIdle: () => {
      if (liveActive) {
        return;
      }
      status.textContent = "就绪";
      clearSpeaking();
      presenter.onSpeechIdle();
      fadeAfterSpeech();
      void refreshSessions();
      maybeStartWake();
    },
    status: (text) => {
      status.textContent = text;
    },
    gapMs: () => presentation.sentenceGapMs,
    speakEnabled: () => ttsEnabled,
    transcribe: async (audioWavBase64: string, sessionId: string) => {
      const text = await hoshi.transcribe(audioWavBase64, sessionId);
      return (text ?? "").trim();
    },
    submit: async (text: string) => {
      const shouldSpeak =
        ((await hoshi.getSettings()) as { voice?: { ttsEnabled?: boolean } }).voice?.ttsEnabled !==
        false;
      if (input.value.trim() === "" || input.value === asrDraft) {
        input.value = text;
        fitChatInput();
        input.value = "";
        input.style.height = "";
      }
      asrDraft = "";
      appendUserBubble(replies, text);
      await runAssistantTurn(text, [], shouldSpeak, true);
    },
    live: (active) => {
      liveActive = active;
      liveBtn.classList.toggle("is-live", active);
      if (!active) {
        maybeStartWake();
      }
    },
    pttBusy: (busy) => {
      sendBtn.disabled = busy;
      pttBtn.disabled = busy;
    },
    draftText: (text) => {
      if (input.value.trim() !== "" && input.value !== asrDraft) {
        return;
      }
      asrDraft = text;
      input.value = text;
      fitChatInput();
    },
    finalText: (text) => {
      clearOwnedAsrInput();
      appendUserBubble(replies, text);
    },
    pttAutoStop: () => {
      void finishPtt();
    },
    refreshScreen: (text) => {
      void (async () => {
        const sessionId = sessionsState.activeId;
        if (!sessionId) {
          return;
        }
        await captureScreenForTurn(sessionId, text);
      })();
    }
  });
  /** 用户打断：作废旧回合、中止请求、停语音并让表现层归位。 */
  const interruptSpeech = (): void => {
    gate.cancelCurrent();
    hoshi.abortChat?.();
    clearSpeaking();
    voice.cancelSpeech();
    presenter.reset();
  };
  config = await hoshi.getConfig();
  voice.configure(config.agentBaseUrl, config.agentToken);
  voice.setSilenceMs(initialSettings?.wake?.silenceMs ?? 1200);

  const wake = new hoshiWake.WakeRunner({
    onStatus: (text) => {
      status.textContent = text;
    },
    onWake: (keyword, preRoll) => {
      if (voice.isLive()) {
        return;
      }
      dropPetGlance();
      showChatPanel();
      clearPanelIdleCloseTimer();
      void startLive({ keyword, preRoll });
    }
  });
  wake.configure(initialSettings?.wake ?? { enabled: false, defaultKeyword: "星奈", sensitivity: "standard", silenceMs: 1200 });

  const maybeStartWake = (): void => {
    if (pttPointerId !== null || voice.isLive() || !voice.idle()) {
      return;
    }
    void wake.start();
  };

  hoshi.onSettingsUpdated((next) => {
    applyPresentation(next.presentation);
    const voiceSettings = (next as { voice?: { ttsEnabled?: boolean } }).voice;
    if (voiceSettings) {
      const enabled = voiceSettings.ttsEnabled !== false;
      if (!enabled && ttsEnabled) {
        voice.stopAudio();
        clearSpeaking();
        presenter.onSpeechIdle();
      }
      ttsEnabled = enabled;
    }
    syncPetScreen(next.screen?.enabled === true);
    void refreshPetPlugins();
    const wakeSettings = (next as { wake?: WakeSettingsLite }).wake;
    if (wakeSettings) {
      voice.setSilenceMs(wakeSettings.silenceMs);
      void (async () => {
        try {
          config = await hoshi.getConfig();
        } catch {
          // 配置取不到就沿用旧值
        }
        const effective = (config as { wakeKeyword?: string }).wakeKeyword || wakeSettings.defaultKeyword;
        wake.configure({ ...wakeSettings, defaultKeyword: effective });
        if (!wakeSettings.enabled) {
          await wake.stop();
          return;
        }
        if (wake.isRunning()) {
          await wake.stop();
        }
        maybeStartWake();
      })();
    }
    void (async () => {
      try {
        config = await hoshi.getConfig();
      } catch {
        return;
      }
      input.placeholder = `和${config.charName}说点什么…`;
      if (config.characterId && config.characterId !== characterId) {
        await voice.stopLive();
        interruptSpeech();
        characterId = config.characterId;
        sessionsState.scope = "character";
        sessionsState.activeId = "";
        sessionsState.readonly = false;
        sessionScopeRow.querySelectorAll("button").forEach((button) => {
          button.classList.toggle(
            "active",
            (button as HTMLElement).dataset.sessionScope === "character"
          );
        });
        applyReadonlyState();
        presenter.setDefaultEmotion(config.defaultEmotion);
        try {
          await refreshSessions();
          const first = sessionsState.items[0];
          if (first) {
            await openSession(first.id);
          }
        } catch {
          status.textContent = "错误: 会话列表读取失败";
        }
      }
    })();
  });

  const setIgnoreMouse = (ignore: boolean): void => {
    if (currentIgnoreMouse === ignore) {
      return;
    }
    currentIgnoreMouse = ignore;
    void hoshi.setIgnoreMouseEvents(ignore);
  };
  const syncMouseIgnore = (): void => {
    currentIgnoreMouse = null;
    if (lastMouseX < 0 || lastMouseY < 0) {
      setIgnoreMouse(true);
      return;
    }
    updateMouseIgnoreByTarget(document.elementFromPoint(lastMouseX, lastMouseY));
  };

  const clearFadeTimer = (): void => {
    fadeGeneration += 1;
    if (state.fadeTimerId !== null) {
      window.clearTimeout(state.fadeTimerId);
      state.fadeTimerId = null;
    }
    if (fadeClearTimerId !== null) {
      window.clearTimeout(fadeClearTimerId);
      fadeClearTimerId = null;
    }
    cancelFadeAllBubbles(replies);
  };
  const clearPanelIdleCloseTimer = (): void => {
    if (state.panelIdleCloseTimerId !== null) {
      window.clearTimeout(state.panelIdleCloseTimerId);
      state.panelIdleCloseTimerId = null;
    }
  };
  const dialogHasText = (): boolean => {
    if (sendBtn.disabled || voice.busy()) {
      return true;
    }
    if (!voice.idle()) {
      return true;
    }
    if (input.value.trim()) {
      return true;
    }
    return replies.querySelector(".reply-bubble") !== null;
  };
  const resetPanelIdleCloseTimer = (): void => {
    clearPanelIdleCloseTimer();
    if (!state.panelOpen) {
      return;
    }
    if (isChatVisible() && dialogHasText()) {
      return;
    }
    state.panelIdleCloseTimerId = window.setTimeout(() => {
      if (isChatVisible() && dialogHasText()) {
        return;
      }
      closePanel();
    }, presentation.panelIdleCloseMs);
  };
  type PetUiPlugin = {
    pluginId: string;
    id: string;
    title: string;
    name: string;
    entry: string;
    icon?: string;
    width?: number;
    height?: number;
    src: string;
  };
  let petPlugins: PetUiPlugin[] = [];
  let petActivePlugin: PetUiPlugin | null = null;
  let petPluginIframe: HTMLIFrameElement | null = null;
  let petPluginSubscribed = new Set<string>();
  let petPluginBridgeBound = false;
  const petPluginKey = (item: PetUiPlugin): string => `${item.pluginId}:${item.id}`;
  const petPluginOrigin = (item: PetUiPlugin): string => `hoshi-plugin://${item.pluginId}`;
  const resetPetPluginBody = (): void => {
    petActivePlugin = null;
    petPluginIframe = null;
    petPluginSubscribed = new Set();
    pluginPanelBody.replaceChildren();
  };
  const destroyPetPlugin = (): void => {
    resetPetPluginBody();
    pluginPanel.classList.add("hidden");
  };
  const showPluginPanel = (item: PetUiPlugin): void => {
    state.panelOpen = true;
    retractFanMenu();
    openDock(dock);
    sessionPanel.classList.add("hidden");
    setChatAreaVisible(false);
    pluginPanel.classList.remove("hidden");
    pluginPanelTitle.textContent = item.title;
    resetPetPluginBody();
    petActivePlugin = item;
    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", "allow-scripts allow-same-origin");
    iframe.title = item.title;
    iframe.src = item.src;
    pluginPanelBody.replaceChildren(iframe);
    petPluginIframe = iframe;
    syncMouseIgnore();
    fitPetWindow();
  };
  const bindPetPluginBridge = (): void => {
    if (petPluginBridgeBound || !hoshi) return;
    petPluginBridgeBound = true;
    window.addEventListener("message", (event) => {
      const item = petActivePlugin;
      const iframe = petPluginIframe;
      if (!item || !iframe || event.source !== iframe.contentWindow) return;
      const expectedOrigin = petPluginOrigin(item);
      if (event.origin !== expectedOrigin) return;
      const data = event.data as
        | { type?: string; id?: string; method?: string; params?: Record<string, unknown> }
        | null;
      if (!data || typeof data !== "object" || data.type !== "hoshi:request") return;
      const id = typeof data.id === "string" ? data.id : "";
      const method = typeof data.method === "string" ? data.method : "";
      if (!id || !method || !hoshi.pluginUiRequest) return;
      void (async () => {
        try {
          const result = await hoshi.pluginUiRequest!(item.pluginId, method, data.params ?? {});
          if (method === "events.subscribe" && Array.isArray(result)) {
            petPluginSubscribed = new Set(result.map(String));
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
    hoshi.onPluginEvent?.((data) => {
      const item = petActivePlugin;
      const iframe = petPluginIframe;
      if (!item || !iframe || data.pluginId !== item.pluginId) return;
      if (!petPluginSubscribed.has(data.event)) return;
      iframe.contentWindow?.postMessage(
        { type: "hoshi:event", event: data.event, payload: data.payload },
        petPluginOrigin(item)
      );
    });
  };
  const refreshPetPlugins = async (): Promise<void> => {
    bindPetPluginBridge();
    if (!hoshi?.listUiPlugins) return;
    try {
      petPlugins = await hoshi.listUiPlugins("pet.dock");
    } catch {
      petPlugins = [];
    }
    fanMenu.querySelectorAll("[data-pet-plugin]").forEach((node) => node.remove());
    for (const item of petPlugins) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "fan-btn";
      button.dataset.petPlugin = petPluginKey(item);
      button.textContent = item.title;
      button.addEventListener("click", () => showPluginPanel(item));
      fanMenu.appendChild(button);
    }
    if (petActivePlugin && !petPlugins.some((item) => petPluginKey(item) === petPluginKey(petActivePlugin!))) {
      destroyPetPlugin();
      if (state.panelOpen) closePanel();
    }
  };

  const openPanel = (): void => {
    state.panelOpen = true;
    destroyPetPlugin();
    fanMenu.classList.remove("fan-hidden");
    fanMenu.classList.add("fan-open");
    fanMenu.setAttribute("aria-hidden", "false");
    hideDock(dock);
    sessionPanel.classList.add("hidden");
    setChatAreaVisible(false);
    resetPanelIdleCloseTimer();
    syncMouseIgnore();
    fitPetWindow();
  };
  const closePanel = (): void => {
    if (!state.panelOpen) {
      return;
    }
    clearPanelIdleCloseTimer();
    fanMenu.classList.remove("fan-open");
    fanMenu.classList.add("fan-hidden");
    fanMenu.setAttribute("aria-hidden", "true");
    sessionPanel.classList.add("hidden");
    destroyPetPlugin();
    closeDock(dock, state, fitPetWindow);
    // closeDock 会延迟隐藏，等消失后再按鼠标位置恢复穿透。
    window.setTimeout(() => syncMouseIgnore(), 260);
  };
  const retractFanMenu = (): void => {
    fanMenu.classList.remove("fan-open");
    fanMenu.classList.add("fan-hidden");
    fanMenu.setAttribute("aria-hidden", "true");
  };
  const setChatAreaVisible = (visible: boolean): void => {
    replies.style.display = visible ? "flex" : "none";
    form.style.display = visible ? "flex" : "none";
    statusRow.style.display = visible ? "block" : "none";
  };
  const showSessionPanel = (): void => {
    state.panelOpen = true;
    retractFanMenu();
    openDock(dock);
    destroyPetPlugin();
    setChatAreaVisible(false);
    sessionPanel.classList.remove("hidden");
    syncMouseIgnore();
    fitPetWindow();
  };
  const showChatPanel = (): void => {
    state.panelOpen = true;
    retractFanMenu();
    openDock(dock);
    destroyPetPlugin();
    sessionPanel.classList.add("hidden");
    setChatAreaVisible(true);
    syncMouseIgnore();
    fitPetWindow();
    window.setTimeout(() => input.focus(), 80);
  };
  pluginPanelClose.addEventListener("click", () => {
    closePanel();
  });
  const isDockHidden = (): boolean => dock.classList.contains("dock-hidden");
  const isChatVisible = (): boolean => form.style.display !== "none";
  const isFanVisible = (): boolean => !fanMenu.classList.contains("fan-hidden");
  const runPanelAction = (action: "showChat" | "showFan" | "closeAll"): void => {
    if (action === "showChat") {
      showChatPanel();
      resetPanelIdleCloseTimer();
      return;
    }
    if (action === "showFan") {
      openPanel();
      return;
    }
    closePanel();
  };
  // 窗口只包住立绘：高度始终等于立绘可见高度，聊天框打开时只加宽，不加高。
  let lastFit = { width: 0, height: 0 };
  let fitFrame = 0;
  let petCropTop = 0;
  const fitPetWindow = (): void => {
    if (fitFrame) {
      return;
    }
    fitFrame = window.requestAnimationFrame(() => {
      fitFrame = 0;
      const gap = parseFloat(window.getComputedStyle(scene).columnGap) || 0;
      const dockShown = !dock.classList.contains("dock-hidden");
      const width = Math.ceil(
        dockShown ? petAnchor.offsetWidth + gap + dock.offsetWidth : petAnchor.offsetWidth
      );
      // 画布顶部留白由窗口裁掉，立绘可见高度 = 画布高度 - 顶部空白。
      const petVisibleHeight = Math.max(48, petAnchor.offsetHeight - petCropTop);
      const height = Math.ceil(petVisibleHeight);
      if (width === lastFit.width && height === lastFit.height) {
        return;
      }
      lastFit = { width, height };
      void hoshi.fitPetWindow(width, height, petVisibleHeight);
    });
  };
  const fitObserver = new ResizeObserver(() => fitPetWindow());
  fitObserver.observe(petAnchor);
  fitObserver.observe(dock);
  window.addEventListener("hoshi:pet-crop-top", (event) => {
    const next = (event as CustomEvent<number>).detail;
    if (typeof next !== "number" || next === petCropTop) {
      return;
    }
    petCropTop = next;
    fitPetWindow();
  });
  /** 长回复读完需要时间：按可见字数算停留，最长 12s。 */
  const readingFadeDelayMs = (): number => {
    let chars = 0;
    for (const node of Array.from(replies.querySelectorAll(".reply-bubble:not(.reply-user)"))) {
      chars += (node.textContent ?? "").length;
    }
    return Math.min(12000, Math.max(presentation.fadeDelayMs, chars * presentation.typeCharMs));
  };

  const scheduleFadeAll = (onFadeStart?: () => void): void => {
    // 本轮还没收尾，别让失败/静音路径把文字提前清掉。
    if (presenter.isTurnInFlight()) {
      return;
    }
    clearFadeTimer();
    const currentGeneration = fadeGeneration;
    state.fadeTimerId = window.setTimeout(() => {
      if (currentGeneration !== fadeGeneration) {
        return;
      }
      onFadeStart?.();
      fadeAllBubbles(replies);
      fadeClearTimerId = window.setTimeout(() => {
        if (currentGeneration !== fadeGeneration) {
          return;
        }
        replies.innerHTML = "";
        turnBubbles.clear();
        fadeClearTimerId = null;
        resetPanelIdleCloseTimer();
      }, FADE_ANIMATION_MS);
      state.fadeTimerId = null;
    }, readingFadeDelayMs());
  };
  const fadeAfterSpeech = (): void => {
    scheduleFadeAll();
  };

  const petRegionAt = (clientX: number, clientY: number): boolean => {
    const rect = petAnchor.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) {
      return true;
    }
    if (
      clientX < rect.left ||
      clientX > rect.right ||
      clientY < rect.top ||
      clientY > rect.bottom
    ) {
      return false;
    }
    return petAvatarRegionHit(clientX - rect.left, clientY - rect.top);
  };

  const panelNeedsPointer = (): boolean =>
    !dock.classList.contains("dock-hidden") || !fanMenu.classList.contains("fan-hidden");

  const updateMouseIgnoreByTarget = (
    target: EventTarget | null,
    point?: { x: number; y: number }
  ): void => {
    // 面板打开期间窗口必须一直接收鼠标事件：从 Finder 拖入文件时，dragenter 只在
    // 窗口已经接收事件时才会派发，而拖拽过程中不会产生可用来解锁的 mousemove。
    if (panelNeedsPointer()) {
      setIgnoreMouse(false);
      return;
    }
    if (activePointerId !== null) {
      setIgnoreMouse(false);
      return;
    }
    const node = target instanceof Node ? target : null;
    if (!node) {
      setIgnoreMouse(true);
      return;
    }
    const dockVisible = !dock.classList.contains("dock-hidden");
    const fanVisible = !fanMenu.classList.contains("fan-hidden");
    const overPet = petAnchor.contains(node);
    if (overPet && point && !petRegionAt(point.x, point.y)) {
      setIgnoreMouse(true);
      return;
    }
    if (
      overPet ||
      (dockVisible && dock.contains(node)) ||
      (fanVisible && fanMenu.contains(node))
    ) {
      setIgnoreMouse(false);
      return;
    }
    setIgnoreMouse(true);
  };
  const applyReadonlyState = (): void => {
    const ro = sessionsState.readonly;
    input.disabled = ro;
    sendBtn.disabled = ro;
    pttBtn.disabled = ro;
    liveBtn.disabled = ro;
    petAttachBtn.disabled = ro;
    newSessionBtn.disabled = ro;
    input.placeholder = ro ? "只读会话，切回当前角色才能发言" : `和${config.charName}说点什么…`;
  };

  const openSession = async (sessionId: string): Promise<void> => {
    interruptSpeech();
    dropPetGlance();
    await voice.stopLive();
    sessionsState.activeId = sessionId;
    renderSessions();
    clearFadeTimer();
    replies.innerHTML = "";
    pendingImages.splice(0, pendingImages.length);
    paintPetAttach();
    try {
      const detail = await hoshi.listSessionMessages(sessionId);
      sessionsState.readonly = sessionsState.scope === "all" || detail.readonly === true;
      applyReadonlyState();
      for (const message of detail.messages) {
        if (message.role !== "user" && message.role !== "assistant") {
          continue;
        }
        appendHistoryBubble(replies, message.content, message.role);
      }
      status.textContent = sessionsState.readonly ? "只读会话" : "就绪";
      showChatPanel();
      repliesFollow = true;
      replies.scrollTop = replies.scrollHeight;
    } catch {
      status.textContent = "错误: 会话读取失败";
    }
  };
  const loadMoreSessions = async (): Promise<void> => {
    if (sessionsState.loadingMore || !sessionsState.hasMore) {
      return;
    }
    sessionsState.loadingMore = true;
    renderSessions();
    try {
      const more = await hoshi.listSessions(
        "chat",
        sessionsState.scope,
        sessionsState.items.length,
        SESSION_PAGE_SIZE
      );
      const known = new Set(sessionsState.items.map((item) => item.id));
      for (const session of more) {
        if (!known.has(session.id)) {
          sessionsState.items.push(session);
        }
      }
      sessionsState.hasMore = more.length >= SESSION_PAGE_SIZE;
    } catch {
      status.textContent = "错误: 会话列表读取失败";
    } finally {
      sessionsState.loadingMore = false;
      renderSessions();
    }
  };
  const renderSessions = (): void => {
    sessionsList.innerHTML = "";
    for (const session of sessionsState.items) {
      sessionsList.appendChild(
        createSessionRow({
          title: session.title,
          active: session.id === sessionsState.activeId,
          onOpen: () => {
            void openSession(session.id);
          },
          onDelete: () => {
            void (async () => {
              if (sessionsState.readonly) {
                status.textContent = "只读会话不能删除";
                return;
              }
              if (!confirmDeleteSession()) {
                return;
              }
              try {
                await hoshi.deleteSession(session.id);
                const wasActive = sessionsState.activeId === session.id;
                if (wasActive) {
                  interruptSpeech();
                  dropPetGlance();
                  await voice.stopLive();
                  sessionsState.activeId = "";
                  replies.innerHTML = "";
                }
                await refreshSessions();
                if (wasActive) {
                  const nextId = sessionsState.items[0]?.id;
                  if (nextId) {
                    sessionsState.activeId = nextId;
                    renderSessions();
                  } else {
                    await ensureSession();
                  }
                }
              } catch {
                status.textContent = "错误: 删除会话失败";
              }
            })();
          }
        })
      );
    }
    if (sessionsState.hasMore) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "session-more";
      more.textContent = sessionsState.loadingMore ? "加载中…" : "加载更多";
      more.disabled = sessionsState.loadingMore;
      more.addEventListener("click", () => {
        void loadMoreSessions();
      });
      sessionsList.appendChild(more);
    }
  };
  const refreshSessions = async (): Promise<void> => {
    sessionsState.loadingMore = false;
    sessionsState.items = await hoshi.listSessions("chat", sessionsState.scope, 0, SESSION_PAGE_SIZE);
    sessionsState.hasMore = sessionsState.items.length >= SESSION_PAGE_SIZE;
    if (!sessionsState.activeId && sessionsState.items.length > 0) {
      sessionsState.activeId = sessionsState.items[0].id;
    }
    if (sessionsState.activeId && !sessionsState.items.some((item) => item.id === sessionsState.activeId)) {
      sessionsState.activeId = sessionsState.items[0]?.id ?? "";
      sessionsState.readonly = false;
      applyReadonlyState();
    }
    renderSessions();
  };
  const ensureSession = async (): Promise<string> => {
    if (sessionsState.readonly) {
      return "";
    }
    if (sessionsState.activeId) {
      return sessionsState.activeId;
    }
    const created = await hoshi.createSession("新会话");
    sessionsState.activeId = created.id;
    await refreshSessions();
    return created.id;
  };

  sessionScopeRow.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const scope = target.dataset.sessionScope;
    if (scope !== "character" && scope !== "all") {
      return;
    }
    sessionsState.scope = scope;
    sessionsState.activeId = "";
    sessionsState.readonly = scope === "all";
    applyReadonlyState();
    sessionScopeRow.querySelectorAll("button").forEach((button) => {
      button.classList.toggle("active", (button as HTMLElement).dataset.sessionScope === scope);
    });
    // 切换范围只刷新列表，不替用户点开会话。
    void refreshSessions().catch(() => {
      status.textContent = "错误: 会话列表读取失败";
    });
  });

  document.addEventListener("pointerdown", (event) => {
    if (!state.panelOpen) {
      return;
    }
    const target = event.target as Node | null;
    if (!target || dock.contains(target) || petAnchor.contains(target) || fanMenu.contains(target)) {
      return;
    }
    if (isChatVisible() && dialogHasText()) {
      return;
    }
    closePanel();
  });

  fanSessionBtn.addEventListener("click", async () => {
    showSessionPanel();
    resetPanelIdleCloseTimer();
    try {
      await refreshSessions();
    } catch {
      status.textContent = "错误: 会话列表读取失败";
    }
  });

  fanAppsBtn.addEventListener("click", () => {
    retractFanMenu();
    closePanel();
    void hoshi.openAppBox?.();
  });

  fanWorkbenchBtn.addEventListener("click", () => {
    retractFanMenu();
    closePanel();
    void hoshi.openWorkbench();
  });

  fanSettingsBtn.addEventListener("click", () => {
    retractFanMenu();
    closePanel();
    void hoshi.openSettings();
  });

  hoshi.onSettingsUpdated(() => {
    stageReloadAppearance();
    void (async () => {
      try {
        config = await hoshi.getConfig();
        input.placeholder = `和${config.charName}说点什么…`;
      } catch {
        // 配置取不到就沿用旧值
      }
      presenter.setDefaultEmotion(config.defaultEmotion);
      await refreshAvatar();
    })();
    void refreshPetPlugins();
  });

  hoshi.onLive2dPreset?.((kind, name) => {
    stageApplyPreset(kind, name);
  });

  newSessionBtn.addEventListener("click", async () => {
    if (sessionsState.readonly || sessionsState.scope !== "character") {
      status.textContent = "只读模式，切回当前角色才能新建";
      return;
    }
    try {
      interruptSpeech();
      await voice.stopLive();
      const created = await hoshi.createSession("新会话");
      dropPetGlance();
      sessionsState.activeId = created.id;
      await refreshSessions();
      sessionsState.readonly = false;
      applyReadonlyState();
      replies.innerHTML = "";
      status.textContent = "就绪";
      resetPanelIdleCloseTimer();
    } catch {
      status.textContent = "错误: 新建会话失败";
    }
  });

  document.addEventListener("mousemove", (event) => {
    lastMouseX = event.clientX;
    lastMouseY = event.clientY;
    // 按住左键拖东西经过窗口时先解锁：文件拖拽没有单独的 dragenter 通知，
    // 窗口此时若还在穿透就永远进不来。
    if ((event.buttons & 1) !== 0) {
      setIgnoreMouse(false);
      return;
    }
    updateMouseIgnoreByTarget(event.target, { x: event.clientX, y: event.clientY });
  });
  document.addEventListener("mouseout", (event) => {
    if (event.relatedTarget) {
      return;
    }
    lastMouseX = -1;
    lastMouseY = -1;
    setIgnoreMouse(!panelNeedsPointer());
  });
  hoshi.onPetMouseReset(() => {
    syncMouseIgnore();
  });
  form.addEventListener("pointerdown", () => {
    setIgnoreMouse(false);
    window.setTimeout(() => input.focus(), 0);
  });

  petAnchor.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }
    voice.unlock();
    activePointerId = event.pointerId;
    activePointerCanToggle = true;
    dragMoved = false;
    startPointerX = event.screenX;
    startPointerY = event.screenY;
    lastPointerX = event.screenX;
    lastPointerY = event.screenY;
    petAnchor.classList.add("is-dragging");
    petAnchor.setPointerCapture(event.pointerId);
    setIgnoreMouse(false);
  });

  const finishDrag = (
    pointerId: number | null,
    toggleOnClick: boolean,
    point?: { x: number; y: number }
  ): void => {
    if (pointerId === null) {
      return;
    }
    try {
      if (petAnchor.hasPointerCapture(pointerId)) {
        petAnchor.releasePointerCapture(pointerId);
      }
    } catch {
      // ignore
    }
    petAnchor.classList.remove("is-dragging");
    activePointerId = null;
    const canToggle = activePointerCanToggle;
    activePointerCanToggle = false;

    if (toggleOnClick && canToggle && !dragMoved) {
      if (!point || !petRegionAt(point.x, point.y)) {
        dragMoved = false;
        return;
      }
      let played = false;
      if (point) {
        const canvas = petAnchor.querySelector("canvas");
        if (canvas instanceof HTMLCanvasElement) {
          const rect = canvas.getBoundingClientRect();
          played = petAvatarHit(point.x - rect.left, point.y - rect.top);
        }
      }
      if (!played) {
        petAvatarTap();
      }
      presenter.attention();
      runPanelAction(
        resolveLeftClickAction({
          fanVisible: isFanVisible(),
          dockVisible: !isDockHidden(),
          chatVisible: isChatVisible()
        })
      );
    }
    dragMoved = false;
  };

  // 一次只发一个移动请求，被边界挡住的增量直接丢弃，贴边后反向拖动才不粘滞。
  let movePendingX = 0;
  let movePendingY = 0;
  let moveSending = false;
  const flushWindowMove = async (): Promise<void> => {
    if (moveSending) {
      return;
    }
    moveSending = true;
    while (movePendingX !== 0 || movePendingY !== 0) {
      const dx = movePendingX;
      const dy = movePendingY;
      movePendingX = 0;
      movePendingY = 0;
      try {
        await hoshi.moveWindowBy(dx, dy);
      } catch {
        // 窗口已关闭
      }
    }
    moveSending = false;
  };
  const queueWindowMove = (dx: number, dy: number): void => {
    movePendingX += dx;
    movePendingY += dy;
    void flushWindowMove();
  };

  petAnchor.addEventListener("pointermove", (event) => {
    if (activePointerId !== event.pointerId) {
      return;
    }
    if ((event.buttons & 1) === 0) {
      finishDrag(activePointerId, false);
      updateMouseIgnoreByTarget(event.target);
      return;
    }
    const dx = event.screenX - lastPointerX;
    const dy = event.screenY - lastPointerY;
    if (Math.abs(dx) > 0 || Math.abs(dy) > 0) {
      queueWindowMove(dx, dy);
      if (
        Math.abs(event.screenX - startPointerX) > 4 ||
        Math.abs(event.screenY - startPointerY) > 4
      ) {
        dragMoved = true;
      }
      lastPointerX = event.screenX;
      lastPointerY = event.screenY;
    }
  });

  petAnchor.addEventListener("pointerup", (event) => {
    if (activePointerId !== event.pointerId) {
      return;
    }
    finishDrag(activePointerId, event.button === 0, { x: event.clientX, y: event.clientY });
    updateMouseIgnoreByTarget(event.target);
  });

  petAnchor.addEventListener("pointercancel", (event) => {
    if (activePointerId !== event.pointerId) {
      return;
    }
    finishDrag(activePointerId, false);
    updateMouseIgnoreByTarget(event.target);
  });

  petAnchor.addEventListener("lostpointercapture", () => {
    finishDrag(activePointerId, false);
    setIgnoreMouse(true);
  });

  petAnchor.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    runPanelAction(
      resolveRightClickAction({
        fanVisible: isFanVisible(),
        dockVisible: !isDockHidden(),
        chatVisible: isChatVisible()
      })
    );
  });

  const clearPttTimer = (): void => {
    if (pttMaxTimer !== null) {
      window.clearTimeout(pttMaxTimer);
      pttMaxTimer = null;
    }
  };

  const startPtt = async (pointerId: number): Promise<void> => {
    if (pttPointerId !== null || sendBtn.disabled) {
      return;
    }
    dropPetGlance();
    interruptSpeech();
    if (voice.isLive()) {
      await voice.stopLive();
    }
    await wake.stop();
    dropPetGlance();
    pttPointerId = pointerId;
    pttBtn.setPointerCapture(pointerId);
    pttBtn.classList.add("is-recording");
    clearPanelIdleCloseTimer();
    status.textContent = "录音中";
    presenter.attention();
    presenter.onVoiceState("listening");
    try {
      await voice.startPtt();
      pttMaxTimer = window.setTimeout(() => {
        void finishPtt();
      }, PTT_MAX_SECONDS * 1000);
    } catch (error) {
      pttPointerId = null;
      pttBtn.classList.remove("is-recording");
      try {
        if (pttBtn.hasPointerCapture(pointerId)) {
          pttBtn.releasePointerCapture(pointerId);
        }
      } catch {
        // ignore
      }
      const name = error instanceof DOMException ? error.name : "";
      if (name === "NotAllowedError" || name === "NotFoundError" || name === "SecurityError") {
        status.textContent = "请在系统设置中允许麦克风";
      } else {
        status.textContent = "错误: 无法录音";
      }
      resetPanelIdleCloseTimer();
    }
  };

  const finishPtt = async (): Promise<void> => {
    if (pttPointerId === null && !pttBtn.classList.contains("is-recording") && !voice.pttActive()) {
      return;
    }
    clearPttTimer();
    const capturedId = pttPointerId;
    pttPointerId = null;
    pttBtn.classList.remove("is-recording");
    if (capturedId !== null) {
      try {
        if (pttBtn.hasPointerCapture(capturedId)) {
          pttBtn.releasePointerCapture(capturedId);
        }
      } catch {
        // ignore
      }
    }
    await voice.finishPtt();
    maybeStartWake();
  };

  const startLive = async (hint?: { keyword: string; preRoll: Float32Array[] }): Promise<void> => {
    if (sessionsState.readonly) {
      status.textContent = "只读会话，切回当前角色才能语音";
      return;
    }
    if (voice.isLive()) {
      await voice.stopLive();
      presenter.reset();
      return;
    }
    dropPetGlance();
    interruptSpeech();
    if (pttPointerId !== null) {
      await finishPtt();
    }
    await wake.stop();
    dropPetGlance();
    showChatPanel();
    clearPanelIdleCloseTimer();
    await voice.startLive(hint);
  };

  pttBtn.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    voice.unlock();
    void startPtt(event.pointerId);
  });
  pttBtn.addEventListener("pointerup", () => {
    void finishPtt();
  });
  pttBtn.addEventListener("pointercancel", () => {
    void finishPtt();
  });
  pttBtn.addEventListener("lostpointercapture", () => {
    if (pttPointerId !== null) {
      void finishPtt();
    }
  });

  liveBtn.addEventListener("click", () => {
    voice.unlock();
    void startLive();
  });

  try {
    await refreshAvatar();
  } catch {
    status.textContent = "错误: 立绘加载失败";
    dock.classList.remove("dock-hidden");
  }
  let spriteRetried = false;
  pet.onerror = () => {
    if (spriteRetried) {
      status.textContent = `错误: 立绘加载失败(${pet.alt})`;
      dock.classList.remove("dock-hidden");
      return;
    }
    spriteRetried = true;
    spriteAdapter?.invalidate(config.defaultEmotion);
    window.setTimeout(() => {
      presenter.refreshEmotion();
    }, 80);
  };
  if (status.dataset.live2d === "1") {
    dock.classList.remove("dock-hidden");
  } else {
    status.textContent = "就绪";
    hideDock(dock);
  }
  fanMenu.classList.add("fan-hidden");
  fanMenu.setAttribute("aria-hidden", "true");
  sessionPanel.classList.add("hidden");
  setChatAreaVisible(true);
  fitPetWindow();
  setIgnoreMouse(true);
  const pullSessions = async (): Promise<void> => {
    if (!config.agentBaseUrl) return;
    try {
      await refreshSessions();
      if (!sessionsState.activeId) await ensureSession();
    } catch {
      status.textContent = "错误: 初始化会话失败";
    }
  };
  handleAgentReady = () => {
    void (async () => {
      try {
        const next = await hoshi.getConfig();
        if (next.agentBaseUrl === config.agentBaseUrl && next.agentToken === config.agentToken) return;
        config = next;
        voice.configure(config.agentBaseUrl, config.agentToken);
        await pullSessions();
      } catch {
        /* 地址稍后再来 */
      }
    })();
  };
  if (config.agentBaseUrl) {
    try {
      await refreshSessions();
      await ensureSession();
    } catch {
      status.textContent = "错误: 初始化会话失败";
    }
  }
  handleAgentReady();

  const paintPetAttach = (): void => {
    petAttachRow.hidden = pendingImages.length === 0;
    petAttachRow.replaceChildren();
    pendingImages.forEach((image, index) => {
      const wrap = document.createElement("span");
      wrap.className = "pet-thumb-wrap";
      const img = document.createElement("img");
      img.className = "pet-thumb";
      img.src = image.preview;
      img.alt = "附件";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "pet-thumb-remove";
      remove.textContent = "×";
      remove.title = "移除";
      remove.addEventListener("click", () => {
        pendingImages.splice(index, 1);
        paintPetAttach();
      });
      wrap.append(img, remove);
      petAttachRow.appendChild(wrap);
    });
  };

  const addPetFiles = async (files: FileList | File[]): Promise<void> => {
    if (sessionsState.readonly) {
      status.textContent = "只读会话，切回当前角色才能添加图片";
      return;
    }
    let rejected = "";
    const note = (message: string): void => {
      rejected = rejected && rejected !== message ? `${rejected}；${message}` : message;
    };
    for (const file of Array.from(files)) {
      if (pendingImages.length >= 4) {
        note("最多 4 张图片");
        break;
      }
      let read: { mime: string; data: string; preview: string } | { error: string };
      try {
        read = await readPetImage(file);
      } catch {
        note("读图失败");
        continue;
      }
      if ("error" in read) {
        note(read.error);
        continue;
      }
      pendingImages.push(read);
    }
    paintPetAttach();
    if (rejected) {
      status.textContent = rejected;
    }
  };

  const runAssistantTurn = async (
    message: string,
    images: Array<{ mime: string; data: string }>,
    speak: boolean,
    focusInput: boolean
  ): Promise<void> => {
    const trimmed = message.trim();
    if (sessionsState.readonly) {
      status.textContent = "只读会话，切回当前角色才能发言";
      return;
    }
    if (!trimmed && images.length === 0) {
      return;
    }
    voice.unlock();
    if (voice.isLive()) {
      await voice.stopLive();
      if (pttPointerId !== null) {
        return;
      }
    }
    // 主动看桌面可能正卡在截图/上传后才开播，用户这一轮必须先把它的 token 作废。
    dropPetGlance();
    const token = gate.openTurn("chat");
    hoshi.abortChat?.();
    if (focusInput) {
      showChatPanel();
    } else {
      state.panelOpen = true;
      retractFanMenu();
      openDock(dock);
      sessionPanel.classList.add("hidden");
      setChatAreaVisible(true);
      fitPetWindow();
    }
    clearFadeTimer();
    clearPanelIdleCloseTimer();
    pruneOldTurns(replies, presentation.maxAssistantBubbles);
    turnBubbles = new Map();
    presenter.beginTurn();
    const speechRun = voice.beginTurn(speak && ttsEnabled).run;
    sendBtn.disabled = true;
    pttBtn.disabled = true;
    status.textContent = "生成中";
    presenter.attention();
    try {
      const sessionId = await ensureSession();
      if (!gate.isCurrent(token)) {
        return;
      }
      await captureScreenForTurn(sessionId, trimmed);
      if (!gate.isCurrent(token)) {
        return;
      }
      let sourcesShown = false;
      await hoshi.chat({ message: trimmed, sessionId, images }, (event: AgentEvent) => {
        if (!gate.isCurrent(token)) {
          return;
        }
        consumeEvent(event, {
          onSentence: ({ text, emotion, gesture }) => {
            voice.say(text, emotion, gesture);
          },
          onEmotion: (emotion) => {
            presenter.setEmotion(emotion);
          },
          onProgress: (phase) => {
            presenter.onProgress(phase);
          },
          onCitation: (citations) => {
            const sources = formatCitationSources(citations);
            if (sources && !sourcesShown) {
              sourcesShown = true;
              const bubble = appendStaticBubble(replies, sources);
              bubble.dataset.turn = String(voice.activeRun());
            }
          },
          onDone: (data) => {
            voice.setCompanionEmotion(emotionFromEmotionLabel(data.emotionAssessment?.companion?.label));
            presenter.finish(true);
            voice.endTurn(speechRun);
            if (voice.idle()) {
              fadeAfterSpeech();
            }
            void refreshSessions();
          },
          onError: (msg) => {
            status.textContent = `错误: ${msg}`;
            presenter.finish(false);
            voice.failTurn(speechRun);
            resetPanelIdleCloseTimer();
          }
        });
      });
    } catch (error) {
      if (!gate.isCurrent(token)) {
        return;
      }
      const msg = error instanceof Error ? error.message : "未知错误";
      status.textContent = `错误: ${msg}`;
      presenter.finish(false);
      voice.failTurn(speechRun);
    } finally {
      if (gate.isCurrent(token)) {
        sendBtn.disabled = sessionsState.readonly;
        pttBtn.disabled = sessionsState.readonly;
      }
    }
  };

  const fitChatInput = (): void => {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 64)}px`;
  };
  input.addEventListener("input", fitChatInput);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener("submit", async (evt) => {
    evt.preventDefault();
    dropPetGlance();
    const message = input.value.trim();
    if (!message && pendingImages.length === 0) {
      return;
    }
    const shouldSpeak =
      ((await hoshi.getSettings()) as { voice?: { ttsEnabled?: boolean } }).voice?.ttsEnabled !==
      false;
    const images = pendingImages.map(({ mime, data }) => ({ mime, data }));
    input.value = "";
    input.style.height = "";
    pendingImages.splice(0, pendingImages.length);
    paintPetAttach();
    await runAssistantTurn(message, images, shouldSpeak, true);
  });

  petAttachBtn.addEventListener("click", () => {
    petFile.click();
  });
  petFile.addEventListener("change", () => {
    if (petFile.files) void addPetFiles(petFile.files);
    petFile.value = "";
  });
  input.addEventListener("paste", (event) => {
    const files = event.clipboardData?.files;
    if (files && files.length) {
      event.preventDefault();
      void addPetFiles(files);
    }
  });
  let fileDragDepth = 0;
  // macOS 从 Finder 拖文件时 types 稳定含 Files，但从部分应用/截图工具拖来的可能只有
  // uri-list，drop 时要能用 files 兜底。
  const draggingFiles = (event: DragEvent): boolean => {
    const data = event.dataTransfer;
    if (!data) {
      return false;
    }
    return data.types.includes("Files") || (data.files?.length ?? 0) > 0;
  };
  const clearFileDrag = (): void => {
    fileDragDepth = 0;
    dock.classList.remove("is-file-drop");
    syncMouseIgnore();
  };
  // 拖进透明区域时窗口默认不收鼠标事件，这里兜住默认行为，别让文件替换掉整个桌宠页。
  window.addEventListener("dragover", (event) => {
    if (draggingFiles(event)) {
      event.preventDefault();
    }
  });
  window.addEventListener("drop", (event) => {
    if (!draggingFiles(event)) {
      return;
    }
    event.preventDefault();
    const files = event.dataTransfer?.files;
    const inDock = dock.contains(event.target as Node);
    clearFileDrag();
    if (inDock || !files || files.length === 0) {
      return;
    }
    // 面板打开时窗口整体都能接收拖放，落在面板外的透明区也按上传处理。
    if (!isChatVisible()) {
      status.textContent = "打开对话再拖入图片";
      return;
    }
    void addPetFiles(files);
  });
  dock.addEventListener("dragenter", (event) => {
    if (!isChatVisible() || !draggingFiles(event)) {
      return;
    }
    event.preventDefault();
    fileDragDepth += 1;
    dock.classList.add("is-file-drop");
    setIgnoreMouse(false);
  });
  dock.addEventListener("dragover", (event) => {
    if (!isChatVisible() || !draggingFiles(event)) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy";
    }
    dock.classList.add("is-file-drop");
  });
  dock.addEventListener("dragleave", () => {
    // macOS 的 dragleave 里 dataTransfer.types 常为空，不能用来判断，只按进出层数收尾。
    fileDragDepth = Math.max(0, fileDragDepth - 1);
    if (fileDragDepth === 0) {
      dock.classList.remove("is-file-drop");
      syncMouseIgnore();
    }
  });
  dock.addEventListener("drop", (event) => {
    const files = event.dataTransfer?.files;
    clearFileDrag();
    if (!files || files.length === 0) {
      return;
    }
    event.preventDefault();
    if (!isChatVisible()) {
      status.textContent = "打开对话再拖入图片";
      return;
    }
    void addPetFiles(files);
  });
  window.addEventListener("dragend", () => {
    clearFileDrag();
  });
  window.addEventListener("blur", () => {
    clearFileDrag();
  });

  function repairPetSprite(): void {
    if (!hoshi) {
      return;
    }
    if (pet.alt !== "pet" && pet.complete && pet.naturalWidth > 0) {
      return;
    }
    if (avatarKind !== "sprite") {
      return;
    }
    const emotion = (pet.alt && pet.alt !== "pet" ? pet.alt : config.defaultEmotion) as Emotion;
    spriteAdapter?.invalidate(emotion);
    presenter.refreshEmotion();
  }

  function screenMaySetStatus(): boolean {
    return !sendBtn.disabled && !voice.busy() && pttPointerId === null;
  }

  /** 用户这一轮的任何活动（输入、PTT、实时、正在播报）都优先于主动看桌面。 */
  function petSpeechBusy(): boolean {
    return (
      sendBtn.disabled ||
      voice.busy() ||
      input.value.trim().length > 0 ||
      !voice.idle()
    );
  }

  function stopScreenLoop(): void {
    if (screenArm !== null) {
      window.clearTimeout(screenArm);
      screenArm = null;
    }
    if (screenTimer !== null) {
      window.clearInterval(screenTimer);
      screenTimer = null;
    }
  }

  function dropPetGlance(): void {
    if (!hoshi) {
      return;
    }
    if (glanceToken !== null && gate.isCurrent(glanceToken)) {
      gate.cancelCurrent();
    }
    glanceToken = null;
    glanceBusy = false;
    const glanceRun = glanceSpeechRun;
    glanceSpeechRun = 0;
    hoshi.abortGlance();
    if (glanceRun !== 0 && voice.activeRun() === glanceRun) {
      interruptSpeech();
    }
  }

  function openGlanceDock(): void {
    state.panelOpen = true;
    retractFanMenu();
    openDock(dock);
    sessionPanel.classList.add("hidden");
    setChatAreaVisible(true);
    fitPetWindow();
    clearFadeTimer();
    clearPanelIdleCloseTimer();
  }

  async function speakGlance(sessionId: string): Promise<void> {
    if (!hoshi || petSpeechBusy()) {
      return;
    }
    const token = gate.openTurn("glance");
    glanceToken = token;
    glanceBusy = true;
    let began = false;
    let speechRun = 0;
    try {
      await hoshi.glance(sessionId, (event) => {
        if (!gate.isCurrent(token)) {
          return;
        }
        consumeEvent(event, {
          onSentence: ({ text, emotion, gesture }) => {
            if (!began) {
              // 截图/上传期间用户可能已经开口，别把这一轮的用户语音顶掉。
              if (petSpeechBusy()) {
                hoshi.abortGlance();
                return;
              }
              began = true;
              screenSpokenAt = notePetScreenSpoken(screenSpokenAt, true, Date.now());
              openGlanceDock();
              pruneOldTurns(replies, presentation.maxAssistantBubbles);
              turnBubbles = new Map();
              presenter.beginTurn();
              presenter.attention();
              speechRun = voice.beginTurn(ttsEnabled).run;
              glanceSpeechRun = speechRun;
            }
            voice.say(text, emotion, gesture);
          },
          onEmotion: (emotion) => {
            presenter.setEmotion(emotion);
          },
          onProgress: (phase) => {
            presenter.onProgress(phase);
          },
          onDone: (data) => {
            if (!began) {
              return;
            }
            voice.setCompanionEmotion(emotionFromEmotionLabel(data.emotionAssessment?.companion?.label));
            presenter.finish(true);
            voice.endTurn(speechRun);
            if (voice.idle()) {
              fadeAfterSpeech();
            }
            void refreshSessions();
          },
          onError: (message) => {
            if (screenMaySetStatus()) {
              status.textContent = message;
            }
            if (began) {
              presenter.finish(false);
              voice.failTurn(speechRun);
            }
          }
        });
      });
    } catch (error) {
      const aborted = error instanceof Error && error.name === "AbortError";
      if (!gate.isCurrent(token) || aborted) {
        return;
      }
      if (began) {
        presenter.finish(false);
        voice.failTurn(speechRun);
      }
      if (screenMaySetStatus()) {
        status.textContent = error instanceof Error ? error.message : "看桌面失败";
      }
    } finally {
      if (gate.isCurrent(token)) {
        glanceBusy = false;
      }
    }
  }

  async function runScreenTick(): Promise<void> {
    if (!hoshi || !screenEnabled || screenCaptureBusy) {
      return;
    }
    screenCaptureBusy = true;
    let glanceSession = "";
    let wantGlance = false;
    try {
      let shot: Awaited<ReturnType<HoshiApi["captureScreen"]>>;
      try {
        shot = await hoshi.captureScreen();
      } catch {
        shot = { ok: false, reason: "failed" };
      }
      if (!shot.ok && shot.reason === "skipped") {
        return;
      }
      repairPetSprite();
      const sessionId = await ensureSession();
      const limits = await hoshi.petScreenLimits();
      petLimits = limits;
      const plan = planPetScreenTick({
        enabled: screenEnabled,
        shot,
        sessionId,
        now: Date.now(),
        lastSpokenAt: screenSpokenAt,
        cooldownMs: limits.cooldownMs,
        busy: {
          live: voice.isLive(),
          holding: pttPointerId !== null,
          draft: input.value.trim().length > 0,
          generating: sendBtn.disabled,
          typing: !voice.idle(),
          speaking: !voice.idle(),
          glancing: glanceBusy
        }
      });
      setScreenBadge(shot);
      // 看桌面的状态只走左上角常驻标识，不再占用对话框底部的状态行。
      // 看桌面之前也上报一次：画面相同只是刷新帧的新鲜度，否则静态桌面会让画面过期。
      if (shot.ok && (plan.upload || plan.glance)) {
        try {
          await hoshi.putPetScreen({
            sessionId,
            mime: shot.mime,
            data: shot.data,
            hash: shot.hash
          });
          screenMemory = commitPetScreenUpload(screenMemory, { ok: true, sessionId, hash: shot.hash });
        } catch {
          return;
        }
      }
      wantGlance = plan.glance;
      glanceSession = sessionId;
    } finally {
      screenCaptureBusy = false;
    }
    if (wantGlance && screenEnabled && !glanceBusy && !petSpeechBusy()) {
      await speakGlance(glanceSession);
    }
  }

  function armScreenLoop(): void {
    if (!hoshi) {
      return;
    }
    stopScreenLoop();
    void hoshi.setScreenExcluded(true).then(() => {
      repairPetSprite();
    });
    screenArm = window.setTimeout(() => {
      void (async () => {
        screenArm = null;
        if (!screenEnabled || !hoshi) {
          return;
        }
        const limits = petLimits ?? (await hoshi.petScreenLimits());
        petLimits = limits;
        void runScreenTick();
        screenTimer = window.setInterval(() => {
          void runScreenTick();
        }, limits.intervalMs);
      })();
    }, 300);
  }

  function setScreenBadge(shot?: { ok: boolean; reason?: "denied" | "restricted" | "no-source" | "failed" | "skipped" }): void {
    const badge = petScreenBadge(screenEnabled, shot);
    if (!badge) {
      screenBadge.hidden = true;
      return;
    }
    screenBadgeText.textContent = badge.text;
    screenBadge.title = badge.title;
    screenBadge.classList.toggle("is-warning", badge.tone === "warning");
    screenBadge.hidden = false;
  }

  function syncPetScreen(enabled: boolean): void {
    if (enabled) {
      screenEnabled = true;
      setScreenBadge();
      if (screenTimer !== null || screenArm !== null) {
        return;
      }
      armScreenLoop();
      return;
    }
    screenEnabled = false;
    setScreenBadge();
    stopScreenLoop();
    dropPetGlance();
  }

  try {
    syncPetScreen((await hoshi.getSettings()).screen.enabled === true);
  } catch {
    syncPetScreen(false);
  }

  maybeStartWake();
  void refreshPetPlugins();

  input.addEventListener("input", () => {
    resetPanelIdleCloseTimer();
  });
}

void bootstrap();
