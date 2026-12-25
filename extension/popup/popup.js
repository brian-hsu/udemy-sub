"use strict";

(() => {
  const { DEFAULT_SETTINGS, SITES, LOCAL_PROVIDER, CAPTION_LANGUAGES,
    CHATGPT_PROVIDER, PAGE_TRANSLATION_COMMAND, HOVER_TRANSLATION_SETTING, PAGE_TRANSLATION_FONT_SIZE,
    normalizePageTranslationFontSize, normalizeSiteSettings,
    siteFromUrl, isWebPageUrl, udemyCourseFromUrl, youtubeVideoFromUrl } = globalThis.UdemyDual;
  const hasExtension = Boolean(globalThis.chrome?.runtime?.id && chrome.storage?.local);
  const byId = (id) => document.getElementById(id);
  const controls = ["translationProvider", "enabled", "fontSize", "bottomOffset", "backgroundOpacity", "displayMode", "originalFontSize", "originalColor", "translatedColor", "backgroundColor", "lineHeight", "paddingVertical", "paddingHorizontal", "textShadow"];
  const profiles = Object.fromEntries(Object.keys(SITES).map(site => [site, normalizeSiteSettings(site)]));
  let selectedSite = "udemy";
  let activeSite = null;
  let settings = profiles[selectedSite];
  let queuedSettings = {};
  let saving = false;
  let refreshing = false;
  let lastStatus = null;
  let localModelState = "checking";
  let localModelLanguage = "en";
  let localModelProgress = null;
  let downloadingLocalModel = false;
  const WELCOME_KEY = "chatgptWelcomeSeen";
  let chatgptStatus = null;
  let chatgptError = "";
  let chatgptBusy = false;
  let chatgptRefreshing = false;
  let renderedModels = "";
  let chatgptWelcomeSeen = false;
  let pageTranslationTab = null;
  let pageTranslationBusy = false;
  let pageTranslationState = null;
  let pageTranslationError = "";

  function showSaveStatus(message, error = false) {
    byId("saveStatus").textContent = message;
    byId("saveStatus").classList.toggle("error", error);
  }

  function setStatus(message, kind = "waiting") {
    byId("statusText").textContent = message;
    byId("status").dataset.kind = kind;
  }

  function renderStatus() {
    if (!hasExtension) {
      setStatus("示意預覽 · 載入 Chrome 擴充功能後即可使用");
    } else if (activeSite !== selectedSite) {
      setStatus(activeSite ? `目前位於 ${SITES[activeSite].name}，正在調整 ${SITES[selectedSite].name} 設定。`
        : "在支援的網站開啟設定時，會自動選擇該網站。");
    } else if (!settings.enabled) {
      setStatus(`${SITES[selectedSite].name} 雙語字幕已暫停。`);
    } else if (lastStatus) {
      setStatus(lastStatus.message, lastStatus.kind);
    } else {
      setStatus("正在確認播放器狀態…");
    }
  }

  function renderLocalModel() {
    const visible = settings.translationProvider === LOCAL_PROVIDER;
    byId("localModel").hidden = !visible;
    if (!visible) return;
    const status = byId("localModelStatus");
    const button = byId("downloadLocalModel");
    button.hidden = downloadingLocalModel || !["downloadable", "downloading", "error"].includes(localModelState);
    const pair = `${CAPTION_LANGUAGES[localModelLanguage]} → 繁中`;
    if (downloadingLocalModel || localModelState === "preparing") {
      status.textContent = localModelProgress === null ? `正在準備${pair}模型…`
        : `正在下載${pair}模型 ${localModelProgress}%`;
    } else {
      status.textContent = {
        available: `${pair}模型已就緒，可離線翻譯。`,
        downloadable: `請下載${pair}模型，或啟用已下載的模型。`,
        downloading: "模型仍在下載，可重新連接並查看進度。",
        unavailable: `此瀏覽器目前無法使用 Chrome 本機翻譯（${pair}）。`,
        error: "模型準備失敗，請重試或切換來源。",
        "open-site": `請在 ${SITES[selectedSite].name} 影片分頁開啟擴充功能設定，再下載模型。`,
        "reload-tab": "請重新整理影片分頁，再開啟擴充功能設定。",
      }[localModelState] || "正在檢查本機翻譯模型…";
    }
  }

  function getLocalModelTab() {
    return activeSite === selectedSite ? pageTranslationTab : null;
  }

  async function refreshLocalModel() {
    if (settings.translationProvider !== LOCAL_PROVIDER) return;
    const tabId = getLocalModelTab();
    if (!hasExtension) localModelState = "unavailable";
    else if (tabId === null) localModelState = "open-site";
    else {
      const result = await chrome.tabs.sendMessage(tabId, { type: "GET_LOCAL_MODEL_STATUS" }, { frameId: 0 }).catch(() => null);
      if (tabId !== getLocalModelTab()) return;
      localModelState = result?.state ?? "reload-tab";
      localModelLanguage = result?.language ?? "en";
      localModelProgress = result?.progress ?? null;
    }
    renderLocalModel();
  }

  async function downloadLocalModel() {
    const tabId = getLocalModelTab();
    if (!hasExtension || tabId === null || downloadingLocalModel) return;
    downloadingLocalModel = true;
    localModelProgress = null;
    renderLocalModel();
    try {
      // Create the translator on the video site using the download button's user gesture.
      const result = await chrome.tabs.sendMessage(tabId, { type: "DOWNLOAD_LOCAL_MODEL" }, { frameId: 0 });
      localModelState = result?.ok ? "available" : "error";
      localModelLanguage = result?.language ?? localModelLanguage;
    } catch {
      localModelState = "reload-tab";
    } finally {
      downloadingLocalModel = false;
      renderLocalModel();
    }
  }

  function renderChatGPT() {
    const panel = byId("chatgptPanel");
    panel.hidden = settings.translationProvider !== CHATGPT_PROVIDER;
    if (panel.hidden) return;
    const result = chatgptStatus;
    const connected = Boolean(result?.connected);
    const needsSignIn = !connected || !result.sharing || result.issue === "SIGN_IN_REQUIRED" || result.issue === "PLAN_PERMISSION_REQUIRED";
    const status = !hasExtension ? "載入擴充功能後即可連接 ChatGPT。"
      : chatgptError || result?.error
      || (result?.signingIn ? "請在登入分頁完成 ChatGPT 授權。"
        : result?.sharing ? [result.email, "使用 ChatGPT 訂閱用量"].filter(Boolean).join(" · ")
        : result ? "登入並授權使用你的 ChatGPT 訂閱用量。" : "正在確認 ChatGPT 連線…");
    byId("chatgptStatus").textContent = status;
    byId("chatgptSignIn").hidden = Boolean(result?.signingIn) || !needsSignIn;
    byId("chatgptOtherAccount").hidden = !connected || Boolean(result?.signingIn);
    byId("chatgptSignOut").hidden = !connected && !result?.signingIn;
    byId("chatgptUsage").hidden = !connected && result?.issue !== "PLAN_USAGE_LIMIT" && result?.errorCode !== "REVOCATION_UNCONFIRMED";
    byId("chatgptResume").hidden = result?.issue !== "PLAN_USAGE_LIMIT";
    for (const id of ["chatgptSignIn", "chatgptOtherAccount", "chatgptSignOut", "chatgptResume", "chatgptModel"]) {
      byId(id).disabled = chatgptBusy || !hasExtension;
    }
    const models = result?.models || [];
    byId("chatgptModels").hidden = !result?.sharing || models.length === 0;
    if (renderedModels !== JSON.stringify(models)) {
      renderedModels = JSON.stringify(models);
      byId("chatgptModel").replaceChildren(...models.map(item => new Option(item.label, item.slug)));
    }
    if (!chatgptBusy) byId("chatgptModel").value = result?.model || "";
  }

  async function refreshChatGPT() {
    if (!hasExtension || settings.translationProvider !== CHATGPT_PROVIDER || chatgptBusy || chatgptRefreshing) return;
    chatgptRefreshing = true;
    try {
      const result = await chrome.runtime.sendMessage({ type: "CHATGPT_STATUS" });
      if (chatgptBusy) return;
      chatgptStatus = result;
      if (result?.sharing && !chatgptWelcomeSeen && settings.translationProvider === CHATGPT_PROVIDER) {
        chatgptWelcomeSeen = true;
        byId("chatgptWelcome").showModal();
      }
    } catch {
      chatgptStatus = { error: "目前無法確認 ChatGPT 連線。" };
    } finally {
      chatgptRefreshing = false;
      renderChatGPT();
    }
  }

  async function chatgptAction(type, payload = {}) {
    if (!hasExtension || chatgptBusy) return;
    chatgptBusy = true;
    chatgptError = "";
    renderChatGPT();
    try {
      if (type === "CHATGPT_SIGN_IN" && !await chrome.permissions.request({ permissions: ["nativeMessaging"] })) {
        chatgptError = "請允許擴充功能與 ChatGPT 本機助手通訊。";
        return;
      }
      const result = await chrome.runtime.sendMessage({ type, ...payload });
      if (!result?.ok) chatgptError = result?.error || "ChatGPT 連線操作未完成。";
      else if (type === "CHATGPT_SIGN_IN") chatgptStatus = { ...chatgptStatus, signingIn: true, error: "" };
    } catch {
      chatgptError = "ChatGPT 連線操作未完成，請重試。";
    } finally {
      chatgptBusy = false;
      renderChatGPT();
      void refreshChatGPT();
    }
  }

  function render() {
    const { name, minBottomOffset } = SITES[selectedSite];
    byId("site").value = selectedSite;
    byId("enable-title").textContent = `${name} 雙語字幕`;
    byId("siteHelp").textContent = {
      udemy: "在 Udemy 播放器的 CC 選單選擇英文、日文或韓文字幕。",
      youtube: "在 YouTube 播放器開啟 CC，再從設定選單選擇英文、日文或韓文字幕。",
      appleTv: "在 tv.apple.com 播放影片，從播放器的字幕選單選擇英文、日文或韓文字幕。",
    }[selectedSite];
    byId("translationProvider").value = settings.translationProvider;
    renderLocalModel();
    renderChatGPT();
    byId("enabled").checked = settings.enabled;
    byId("textShadow").checked = settings.textShadow;
    for (const id of ["originalFontSize", "originalColor", "translatedColor", "backgroundColor", "lineHeight", "paddingVertical", "paddingHorizontal"]) byId(id).value = settings[id];
    for (const id of ["originalFontSize", "lineHeight", "paddingVertical", "paddingHorizontal"]) byId(`${id}Value`).textContent = `${settings[id]}${id === "lineHeight" ? "" : " px"}`;
    byId("fontSize").value = settings.fontSize;
    byId("bottomOffset").min = minBottomOffset;
    byId("bottomOffset").value = settings.bottomOffset;
    byId("backgroundOpacity").value = Math.round(settings.backgroundOpacity * 100);
    byId("displayMode").value = settings.displayMode;
    byId("fontSizeValue").textContent = `${settings.fontSize} px`;
    byId("bottomOffsetValue").textContent = minBottomOffset === 0 && settings.bottomOffset === 0
      ? "貼齊播放器底部" : `距底部 ${settings.bottomOffset}%`;
    byId("backgroundOpacityValue").textContent = `${Math.round(settings.backgroundOpacity * 100)}%`;
    const preview = byId("previewCaption");
    preview.style.bottom = `${settings.bottomOffset}%`;
    UdemyDual.applySubtitleStyle(preview, settings, 0.67);
    byId("previewEnglish").hidden = settings.displayMode === "translated";
    for (const id of ["fontSize", "bottomOffset", "backgroundOpacity", "originalFontSize", "lineHeight", "paddingVertical", "paddingHorizontal"]) updateSlider(byId(id));
    renderStatus();
  }

  function updateSlider(slider) {
    const progress = ((slider.valueAsNumber - Number(slider.min)) / (Number(slider.max) - Number(slider.min))) * 100;
    slider.style.setProperty("--progress", `${progress}%`);
    slider.setAttribute("aria-valuetext", byId(`${slider.id}Value`).textContent);
  }

  function persistSiteSettings() {
    profiles[selectedSite] = settings;
    return persistSetting(SITES[selectedSite].settingsKey, settings);
  }

  async function persistSetting(key, value) {
    if (!hasExtension) return;
    queuedSettings[key] = value;
    if (saving) return;
    saving = true;
    showSaveStatus("正在儲存…");
    try {
      while (Object.keys(queuedSettings).length) {
        const snapshot = queuedSettings;
        queuedSettings = {};
        await chrome.storage.local.set(snapshot);
      }
      showSaveStatus("設定已儲存");
    } catch {
      showSaveStatus("設定尚未儲存，請再調整一次或重新開啟。", true);
    } finally {
      saving = false;
    }
  }

  async function getActiveTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab;
  }

  function renderPageTranslation() {
    const control = byId("pageTranslation");
    const state = pageTranslationState;
    if (!pageTranslationBusy) control.checked = state?.enabled === true;
    control.disabled = pageTranslationTab === null || pageTranslationBusy;
    let message = "翻譯整頁的標題、段落與目錄 · Google 翻譯";
    if (hasExtension && pageTranslationTab === null) message = "請開啟一般網頁後使用。";
    else if (pageTranslationError) message = pageTranslationError;
    else if (pageTranslationBusy || state?.pending) message = `正在翻譯整頁…${state?.count ? ` 已翻譯 ${state.count} 處` : ""}`;
    else if (state?.count) message = `已翻譯 ${state.count} 處${state.failed ? "，部分文字翻譯失敗。" : ""}`;
    else if (state?.failed) message = "網頁翻譯暫時無法使用。";
    else if (state?.enabled) message = "目前網頁沒有需要翻譯的文字。";
    byId("pageTranslationStatus").textContent = message;
  }

  async function renderPageShortcut() {
    if (!hasExtension) return;
    const commands = await chrome.commands.getAll().catch(() => []);
    const assigned = commands.find(item => item.name === PAGE_TRANSLATION_COMMAND)?.shortcut;
    const shortcut = byId("pageTranslationShortcut");
    shortcut.hidden = !assigned;
    shortcut.textContent = assigned || "";
    const configure = byId("configurePageShortcut");
    configure.hidden = pageTranslationTab === null;
    configure.textContent = assigned ? "設定翻譯快捷鍵" : "綁定翻譯快捷鍵";
  }

  async function refreshPageTranslation(prepare = false) {
    if (pageTranslationTab === null || pageTranslationBusy) return;
    const type = "PAGE_TRANSLATION_STATUS";
    const request = prepare
      ? chrome.runtime.sendMessage({ type, tabId: pageTranslationTab })
      : chrome.tabs.sendMessage(pageTranslationTab, { type }, { frameId: 0 });
    const state = await request.catch(() => null);
    if (pageTranslationBusy) return;
    pageTranslationState = state;
    renderPageTranslation();
  }

  async function changePageTranslation(event) {
    const enabled = event.currentTarget.checked;
    pageTranslationBusy = true;
    pageTranslationError = "";
    renderPageTranslation();
    try {
      const state = await chrome.runtime.sendMessage({ type: "SET_PAGE_TRANSLATION", tabId: pageTranslationTab, enabled });
      if (state?.ok) pageTranslationState = state;
      else pageTranslationError = state?.error || "網頁翻譯暫時無法使用。";
    } catch {
      pageTranslationError = "網頁翻譯暫時無法使用。";
    } finally {
      pageTranslationBusy = false;
      renderPageTranslation();
    }
  }

  function renderHoverTranslation(enabled, error = false) {
    byId("hoverTranslation").checked = enabled;
    const status = byId("hoverTranslationStatus");
    status.textContent = error ? "無法儲存懸停翻譯設定，請重試。"
      : "開啟後按住 Ctrl，將滑鼠移到要翻譯的文字上。";
    status.dataset.kind = error ? "error" : "";
  }

  async function changeHoverTranslation(event) {
    const control = event.currentTarget;
    const enabled = control.checked;
    control.disabled = true;
    try {
      await chrome.storage.local.set({ [HOVER_TRANSLATION_SETTING]: enabled });
      renderHoverTranslation(enabled);
    } catch {
      renderHoverTranslation(!enabled, true);
    } finally {
      control.disabled = false;
    }
  }

  async function refreshStatus() {
    if (!hasExtension || refreshing) return;
    refreshing = true;
    const site = selectedSite;
    const { name } = SITES[site];
    try {
      const tab = await getActiveTab();
      activeSite = siteFromUrl(tab?.url);
      if (activeSite !== site || site !== selectedSite || !Number.isInteger(tab?.id)) return;
      const status = await chrome.tabs.sendMessage(tab.id, { type: "GET_STATUS" });
      if (site !== selectedSite) return;
      if (status?.site !== site || typeof status.message !== "string") throw new Error("NO_STATUS");
      if (!downloadingLocalModel && status.language && status.language !== localModelLanguage) void refreshLocalModel();
      lastStatus = {
        message: status.message || (status.videoFound ? "等待原文字幕出現…" : `請開啟 ${name} 影片。`),
        kind: status.state === "ready" ? "ready" : status.state === "error" ? "error" : "waiting",
      };
      if (status.state === "ready" && status.prefetch) {
        lastStatus.message = status.prefetch.available
          ? `雙字幕已同步 · 已預備 ${status.prefetch.ready} / ${status.prefetch.total} 句`
          : status.prefetch.loading ? "雙字幕已同步 · 正在讀取後續字幕…" : "雙字幕已同步 · 逐句翻譯中";
      }
    } catch {
      if (site === selectedSite) lastStatus = { message: `請重新整理 ${name} 影片頁面，再開啟字幕。`, kind: "waiting" };
    } finally {
      refreshing = false;
      renderStatus();
    }
  }

  async function refreshCache() {
    if (!hasExtension) return;
    const site = selectedSite;
    const provider = settings.translationProvider;
    try {
      let count;
      if (provider === LOCAL_PROVIDER) {
        const tab = await getActiveTab();
        if (siteFromUrl(tab?.url) === site && Number.isInteger(tab.id)) {
          const status = await chrome.tabs.sendMessage(tab.id, { type: "GET_STATUS" });
          count = status?.cacheCount;
        }
      } else {
        const result = await chrome.runtime.sendMessage({ type: "CACHE_STATS", site });
        if (result?.ok) count = result.count;
      }
      if (site !== selectedSite || provider !== settings.translationProvider) return;
      if (Number.isFinite(count)) {
        byId("cacheCount").textContent = String(count);
        byId("clearCache").disabled = count === 0;
      } else {
        resetCacheDisplay();
      }
    } catch {
      if (site === selectedSite && provider === settings.translationProvider) resetCacheDisplay();
    }
  }

  function resetCacheDisplay() {
    byId("cacheCount").textContent = "—";
    byId("clearCache").disabled = true;
  }

  async function initialize() {
    const { key: pageFontSizeKey, defaultValue, min, max } = PAGE_TRANSLATION_FONT_SIZE;
    let pageFontSize = defaultValue;
    let loaded = !hasExtension;
    let hoverEnabled = true;
    if (hasExtension) {
      try {
        const [stored, tab] = await Promise.all([
          chrome.storage.local.get([...Object.values(SITES).map(site => site.settingsKey), WELCOME_KEY, HOVER_TRANSLATION_SETTING, pageFontSizeKey]),
          getActiveTab().catch(() => null),
        ]);
        for (const [site, { settingsKey }] of Object.entries(SITES)) {
          profiles[site] = normalizeSiteSettings(site, stored[settingsKey]);
        }
        activeSite = siteFromUrl(tab?.url);
        if (Number.isInteger(tab?.id) && isWebPageUrl(tab.url)) pageTranslationTab = tab.id;
        const course = udemyCourseFromUrl(tab?.url);
        const video = activeSite === "youtube" ? youtubeVideoFromUrl(tab?.url) : null;
        if (activeSite === "udemy" || activeSite === "youtube") byId("courseExport").hidden = false;
        if (activeSite === "youtube") {
          byId("course-export-title").textContent = "影片字幕匯出";
          byId("courseExportHint").textContent = "將這部影片的英文字幕存成 TXT，或上傳至你選擇的 Gemini Notebook 筆記本。";
        }
        const exportSource = course ? { course: course.url } : video ? { video: video.url } : null;
        if (!exportSource || !Number.isInteger(tab.id)) {
          byId("openCourseExport").disabled = true;
          byId("courseExportHint").textContent = activeSite === "youtube"
            ? "開啟一部 YouTube 影片後即可使用。" : "開啟一門課程的影片頁後即可使用。";
        } else {
          byId("openCourseExport").addEventListener("click", async () => {
            const url = new URL(chrome.runtime.getURL("export/export.html"));
            url.search = new URLSearchParams({ tab: String(tab.id), ...exportSource }).toString();
            const button = byId("openCourseExport");
            button.disabled = true;
            try { await chrome.tabs.create({ url: url.href }); }
            catch {
              const error = byId("openCourseExportError");
              error.textContent = "無法開啟字幕匯出頁，請稍後重試。";
              error.hidden = false;
            } finally { button.disabled = false; }
          });
        }
        selectedSite = activeSite || selectedSite;
        settings = profiles[selectedSite];
        chatgptWelcomeSeen = stored[WELCOME_KEY] === true;
        hoverEnabled = stored[HOVER_TRANSLATION_SETTING] !== false;
        pageFontSize = normalizePageTranslationFontSize(stored[pageFontSizeKey]);
        loaded = true;
      } catch {
        showSaveStatus("無法讀取設定，請重新開啟擴充功能。", true);
      }
    } else {
      showSaveStatus("示意預覽 · 不會儲存設定");
    }
    render();
    renderPageTranslation();
    renderHoverTranslation(hoverEnabled);
    byId("hoverTranslation").disabled = !hasExtension || !loaded;
    byId("hoverTranslation").addEventListener("change", changeHoverTranslation);
    byId("pageTranslation").addEventListener("change", changePageTranslation);
    const pageFontSizeSlider = byId("pageTranslationFontSize");
    pageFontSizeSlider.min = min;
    pageFontSizeSlider.max = max;
    pageFontSizeSlider.valueAsNumber = pageFontSize;
    const updatePageFontSizeSlider = () => {
      byId("pageTranslationFontSizeValue").textContent = `${pageFontSizeSlider.value} px`;
      updateSlider(pageFontSizeSlider);
    };
    updatePageFontSizeSlider();
    pageFontSizeSlider.disabled = !hasExtension || !loaded;
    pageFontSizeSlider.addEventListener("input", () => {
      updatePageFontSizeSlider();
      void persistSetting(pageFontSizeKey, pageFontSizeSlider.valueAsNumber);
    });
    byId("configurePageShortcut").addEventListener("click", () => {
      void chrome.tabs.create({ url: "chrome://extensions/shortcuts" }).catch(() => {});
    });
    byId("site").disabled = !loaded;
    byId("enabled").disabled = !loaded;
    byId("settingsControls").disabled = !loaded;
    byId("site").addEventListener("change", (event) => {
      selectedSite = event.currentTarget.value;
      settings = profiles[selectedSite];
      lastStatus = null;
      render();
      resetCacheDisplay();
      void refreshLocalModel();
      void refreshChatGPT();
      void refreshStatus();
      void refreshCache();
    });
    for (const id of controls) {
      byId(id).addEventListener("input", (event) => {
        const control = event.currentTarget;
        let value = control.value;
        if (id === "enabled" || id === "textShadow") value = control.checked;
        else if (id === "backgroundOpacity") value = Number(value) / 100;
        else if (id !== "displayMode" && id !== "translationProvider" && !id.endsWith("Color")) value = Number(value);
        settings = normalizeSiteSettings(selectedSite, { ...settings, [id]: value });
        render();
        void persistSiteSettings();
        if (id === "translationProvider") {
          resetCacheDisplay();
          void refreshLocalModel();
          void refreshChatGPT();
        }
      });
    }
    byId("resetAppearance").addEventListener("click", () => {
      settings = normalizeSiteSettings(selectedSite, { ...DEFAULT_SETTINGS, enabled: settings.enabled,
        bottomOffset: settings.bottomOffset, displayMode: settings.displayMode, translationProvider: settings.translationProvider });
      render();
      void persistSiteSettings();
    });
    byId("clearCache").addEventListener("click", async () => {
      const site = selectedSite;
      const { name } = SITES[site];
      byId("clearCache").disabled = true;
      try {
        const result = await chrome.runtime.sendMessage({ type: "CLEAR_CACHE", site });
        if (!result?.ok) throw new Error("CLEAR_FAILED");
        showSaveStatus(`${name} 翻譯快取已清除`);
      } catch {
        showSaveStatus(`無法清除 ${name} 快取，請稍後再試。`, true);
      }
      await refreshCache();
    });
    byId("downloadLocalModel").addEventListener("click", downloadLocalModel);
    byId("chatgptSignIn").addEventListener("click", () => void chatgptAction("CHATGPT_SIGN_IN"));
    byId("chatgptOtherAccount").addEventListener("click", () => void chatgptAction("CHATGPT_SIGN_IN", { newAccount: true }));
    byId("chatgptSignOut").addEventListener("click", () => void chatgptAction("CHATGPT_SIGN_OUT"));
    byId("chatgptResume").addEventListener("click", () => void chatgptAction("CHATGPT_RESUME"));
    byId("chatgptModel").addEventListener("change", event => void chatgptAction("CHATGPT_MODEL", { model: event.currentTarget.value }));
    byId("chatgptWelcome").addEventListener("close", () => void chrome.storage.local.set({ [WELCOME_KEY]: true }).catch(() => {}));
    await Promise.allSettled([refreshStatus(), refreshCache(), refreshLocalModel(), refreshChatGPT(), refreshPageTranslation(true), renderPageShortcut()]);
    if (hasExtension) {
      const timer = setInterval(() => {
        void refreshStatus();
        if (downloadingLocalModel || localModelState === "preparing") void refreshLocalModel();
        void refreshCache();
        void refreshChatGPT();
        void refreshPageTranslation();
      }, 2000);
      window.addEventListener("pagehide", () => clearInterval(timer), { once: true });
    }
  }

  void initialize();
})();
