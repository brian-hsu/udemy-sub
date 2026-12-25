(function () {
  "use strict";

  if (globalThis.__udemyDualContent) return;
  const { SITES, LOCAL_PROVIDER, LOCAL_TRANSLATION_PAIR, LOCAL_MODEL_REVISION,
    CHATGPT_PROVIDER, CHATGPT_REVISION, siteFromUrl, normalizeSiteSettings, normalizeCaption, CAPTION_LANGUAGES, captionLanguage } = globalThis.UdemyDual;
  const { chooseCaptionTrack, trackLanguage, cueText, pictureRect, upcomingTexts } = globalThis.UdemyCaption;
  const SELECT_CAPTIONS = "請在播放器的字幕選單選擇英文、日文或韓文。";
  const WAIT_FOR_CAPTIONS = `等待下一句字幕。${SELECT_CAPTIONS}`;
  const { parseVtt, timelineMatches, getCaptionCandidates } = globalThis.UdemyTimeline;
  const site = siteFromUrl(location.href) || (globalThis.chrome?.runtime?.id === "local-demo" ? "udemy" : null);
  if (!site) return;
  const { name, settingsKey, cacheRevisionKey } = SITES[site];
  const isUdemy = site === "udemy";
  const isYouTube = site === "youtube";
  const isAppleTV = site === "appleTv";
  const APPLE_TV_REPLACED_CUES = "data-udemy-dual-replaced-cues";
  const YOUTUBE_SUBTITLES_BELOW_KEY = "youtubeSubtitlesBelow";
  const youtube = isYouTube ? globalThis.UdemyYouTube : null;
  const UDEMY_WELL_SELECTOR = '[class*="well-module--container--"]';
  const UDEMY_WELL_CUE_SELECTOR = `${UDEMY_WELL_SELECTOR} > [class*="well-module--text--"]`;
  const CUE_SELECTOR = isYouTube ? ".ytp-caption-segment"
    : `[data-purpose="captions-cue-text"], [class*="captions-display--captions-cue-"], ${UDEMY_WELL_CUE_SELECTOR}`;
  const PLAYER_SELECTOR = isAppleTV ? '[data-testid="video-container"]'
    : isYouTube ? "#movie_player, #shorts-player, .html5-video-player"
    : '[data-purpose="video-player"], [data-purpose="video-player-container"], [data-purpose="video-container"], [class*="video-player--video-player"], [class*="video-player--container"]';
  const CAPTIONS_SELECTOR = isYouTube ? ".caption-window" : '[data-purpose="captions-display"]';
  let settings = normalizeSiteSettings(site);
  let video = null;
  let player = null;
  let track = null;
  let previousTrackMode = null;
  let currentText = "";
  let language = "en";
  let currentTranslation = "";
  let generation = 0;
  let source = "none";
  let state = "waiting";
  let message = `開啟 ${name} 影片。${SELECT_CAPTIONS}`;
  let lastUrl = location.href;
  let lastVideoScan = 0;
  let disposed = false;
  let seeking = false;
  let initialized = false;
  let youtubeSubtitlesBelow;
  let youtubeTitle = null;
  let blockedDomText = "";
  let blockedDomUntil = 0;
  let settingsRevision = 0;
  let cacheEpoch = 0;
  let localSession = null;
  const localModelDownloads = new Map();
  const translated = new Map();
  const inFlight = new Map();
  const hiddenNative = new Map();
  const contextPrefix = crypto.randomUUID();
  let prefetchEpoch = 0;
  let prefetchContext = `${contextPrefix}:0`;
  let nativeSnapshot = null;
  let selectedVtt = null;
  const youtubeTracks = new Map();
  let shortsRefresh = null;
  let shortsCaptionTimer = null;
  let shortsCaptionDeadline = 0;
  let discoveryLoading = false;
  let discoveryAfter = 0;
  let upcoming = [];
  let prefetchMode = "none";
  let prefetchCooldownUntil = 0;
  const prefetchJobs = new Map();
  const prefetchRetry = new Map();
  const vttSources = new Map();
  const sourceAttempts = new Map();
  const observedResources = [];
  const host = document.createElement("div");
  host.id = "udemy-dual-subtitles";
  host.setAttribute("aria-label", "雙語字幕");
  host.hidden = true;
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = `
    :host { all: initial; position: fixed !important; z-index: 2147483647 !important; pointer-events: none !important; display: block !important; transform: translateY(-100%) !important; }
    :host([hidden]) { display: none !important; }
    :host([data-player-dialog]) { position: absolute !important; }
    :host([data-below-player]) { position: static !important; transform: none !important; }
    :host([data-below-player="udemy"]) { width: min(100%, 720px); }
    :host([data-below-player="youtube"]) { padding-bottom: 16px; }
    .subtitle-box { box-sizing: border-box; width: fit-content; max-width: 100%; margin: 0 auto; padding: var(--subtitle-padding); border-radius: 0; background: var(--subtitle-background); text-align: center; color: #fff; font-family: system-ui, -apple-system, "Noto Sans TC", "Noto Sans CJK TC", "Microsoft JhengHei", sans-serif; line-height: var(--subtitle-line-height); text-shadow: var(--subtitle-shadow); overflow-wrap: anywhere; }
    :host([data-below-player="youtube"]) .subtitle-box { width: auto; padding: 4px 8px 8px; background: #0f0f0f; border-bottom: 1px solid var(--yt-spec-10-percent-layer, rgba(128, 128, 128, .35)); }
    .subtitle-original { font-size: var(--subtitle-original-size); color: var(--subtitle-original-color); white-space: pre-line; }
    .subtitle-translation { font-size: var(--subtitle-size); color: var(--subtitle-translated-color); font-weight: 400; white-space: pre-line; }
    .subtitle-note { margin-top: 3px; font-size: 12px; color: #b7c6df; }
    [hidden] { display: none !important; }
  `;
  const box = document.createElement("div");
  box.className = "subtitle-box";
  const original = document.createElement("div");
  original.className = "subtitle-original";
  original.lang = "en";
  const translation = document.createElement("div");
  translation.className = "subtitle-translation";
  translation.lang = "zh-Hant";
  const note = document.createElement("div");
  note.className = "subtitle-note";
  box.append(original, translation, note);
  shadow.append(style, box);
  const placementButton = isYouTube ? document.createElement("button") : null;
  if (placementButton) {
    placementButton.type = "button";
    placementButton.className = "ytp-button";
    placementButton.setAttribute("aria-label", "下方顯示字幕");
    placementButton.style.cssText = "display:inline-flex;align-items:center;justify-content:center;width:52px;min-width:52px;padding:0;";
    placementButton.innerHTML = `<svg viewBox="0 0 32 24" aria-hidden="true" focusable="false"
      style="width:32px;height:24px;padding:0;pointer-events:none"
      fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <rect x="2.5" y="4.5" width="17" height="15" rx="2.5"/>
      <path d="M6.5 10h2m3 0h4m-9 4h9"/>
      <path data-arrow d="M26 6v12m-3-3 3 3 3-3"/>
    </svg>`;
    placementButton.addEventListener("click", async (event) => {
      event.stopPropagation();
      try {
        await chrome.storage.local.set({ [YOUTUBE_SUBTITLES_BELOW_KEY]: !youtubeSubtitlesBelow });
      } catch {
        placementButton.title = "無法儲存字幕位置，請重試。";
      }
    });
  }

  function syncYouTubePlacementControl() {
    if (!placementButton) return;
    youtubeTitle = settings.enabled && player && location.pathname === "/watch"
      ? document.querySelector("ytd-watch-metadata #title") : null;
    const cc = youtubeTitle && player.querySelector(".ytp-chrome-controls .ytp-subtitles-button");
    if (!cc || youtubeSubtitlesBelow === undefined) placementButton.remove();
    else if (cc.nextElementSibling !== placementButton) cc.after(placementButton);
  }

  function applyYouTubePlacement(value) {
    youtubeSubtitlesBelow = value === true;
    placementButton.setAttribute("aria-pressed", String(youtubeSubtitlesBelow));
    placementButton.querySelector("[data-arrow]").setAttribute("transform", youtubeSubtitlesBelow ? "rotate(180 26 12)" : "");
    placementButton.title = youtubeSubtitlesBelow ? "雙字幕移回播放器" : "雙字幕移至影片下方";
    placementButton.style.color = youtubeSubtitlesBelow ? "#ffe566" : "#9eeaff";
    syncYouTubePlacementControl();
    positionOverlay();
  }

  function restoreNative() {
    if (isAppleTV) {
      video?.removeAttribute(APPLE_TV_REPLACED_CUES);
      return;
    }
    for (const [element, saved] of hiddenNative) {
      if (element.style.getPropertyValue("visibility") === "hidden" && element.style.getPropertyPriority("visibility") === "important") {
        if (saved.value) element.style.setProperty("visibility", saved.value, saved.priority);
        else element.style.removeProperty("visibility");
      }
    }
    hiddenNative.clear();
  }

  function nativeElements() {
    if (!player) return [];
    let elements = Array.from(player.querySelectorAll(CUE_SELECTOR));
    if (!elements.length) elements = Array.from(player.querySelectorAll(CAPTIONS_SELECTOR));
    return elements.filter((element) => !elements.some((other) => other !== element && element.contains(other)));
  }

  function hideNative() {
    if (isAppleTV) {
      // Keep the track in showing mode so the player's subtitle selection is unchanged.
      video.toggleAttribute(APPLE_TV_REPLACED_CUES, true);
      return;
    }
    const elements = nativeElements();
    for (const [element, saved] of hiddenNative) {
      if (!elements.includes(element)) {
        if (element.style.getPropertyValue("visibility") === "hidden") {
          if (saved.value) element.style.setProperty("visibility", saved.value, saved.priority);
          else element.style.removeProperty("visibility");
        }
        hiddenNative.delete(element);
      }
    }
    for (const element of elements) {
      if (!hiddenNative.has(element)) {
        hiddenNative.set(element, {
          value: element.style.getPropertyValue("visibility"),
          priority: element.style.getPropertyPriority("visibility"),
        });
        element.style.setProperty("visibility", "hidden", "important");
      }
    }
  }

  function clearCaption() {
    generation += 1;
    currentText = "";
    currentTranslation = "";
    original.textContent = "";
    translation.textContent = "";
    note.textContent = "";
    host.hidden = true;
    restoreNative();
  }

  function render() {
    original.textContent = currentText;
    original.hidden = settings.displayMode === "translated" && Boolean(currentTranslation);
    translation.textContent = currentTranslation;
    translation.hidden = !currentTranslation;
    note.textContent = state === "translating" ? "翻譯中…" : state === "error" ? message : "";
    note.hidden = !note.textContent;
    UdemyDual.applySubtitleStyle(host, settings);
    positionOverlay();
  }

  function positionOverlay() {
    if (!settings.enabled || !video?.isConnected || !currentText || seeking || video.ended) {
      host.hidden = true;
      restoreNative();
      return;
    }
    const fullscreen = document.fullscreenElement;
    if (fullscreen && (!fullscreen.contains(video) || fullscreen === video)) {
      host.hidden = true;
      restoreNative();
      return;
    }
    const udemyWell = isUdemy ? player?.querySelector(UDEMY_WELL_SELECTOR) : null;
    const below = udemyWell?.getClientRects().length ? udemyWell
      : !fullscreen && youtubeSubtitlesBelow && youtubeTitle?.isConnected ? youtubeTitle : null;
    if (below && (!fullscreen || fullscreen.contains(below))) {
      if (host.parentElement !== below) below.prepend(host);
      if (host.dataset.belowPlayer !== site) {
        host.style.removeProperty("width");
        host.dataset.belowPlayer = site;
      }
      host.hidden = false;
      hideNative();
      return;
    }
    host.removeAttribute("data-below-player");
    const modal = isAppleTV ? video.closest("dialog:modal") : null;
    const dialog = modal && (!fullscreen || fullscreen.contains(modal)) ? modal : null;
    const parent = dialog || fullscreen || document.body;
    if (!parent) return;
    if (host.parentElement !== parent) parent.append(host);
    host.toggleAttribute("data-player-dialog", Boolean(dialog));
    const videoStyle = getComputedStyle(video);
    const videoRect = video.getBoundingClientRect();
    const rect = pictureRect(videoRect, video.videoWidth, video.videoHeight, videoStyle.objectFit);
    const visible = videoStyle.visibility !== "hidden" && rect.width > 30 && rect.height > 30 && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
    host.hidden = !visible;
    if (!visible) {
      restoreNative();
      return;
    }
    const dialogRect = dialog?.getBoundingClientRect();
    const offsetX = dialogRect ? dialogRect.left + dialog.clientLeft - dialog.scrollLeft : 0;
    const offsetY = dialogRect ? dialogRect.top + dialog.clientTop - dialog.scrollTop : 0;
    let { bottom, height } = rect;
    if (isAppleTV) {
      bottom = Math.min(videoRect.bottom, innerHeight, dialogRect?.bottom ?? Infinity);
      height = bottom - Math.max(videoRect.top, 0, dialogRect?.top ?? -Infinity);
    }
    host.style.setProperty("left", `${rect.left - offsetX + rect.width * .04}px`, "important");
    host.style.setProperty("width", `${rect.width * .92}px`, "important");
    host.style.setProperty("top", `${bottom - offsetY - height * settings.bottomOffset / 100}px`, "important");
    hideNative();
  }

  function retainTranslation(text, result) {
    translated.delete(text);
    translated.set(text, result);
    if (translated.size > 250) translated.delete(translated.keys().next().value);
  }

  function resetPrefetch(resetSource = false) {
    const previous = prefetchContext;
    prefetchEpoch += 1;
    prefetchContext = `${contextPrefix}:${prefetchEpoch}`;
    prefetchJobs.clear();
    prefetchRetry.clear();
    if (discoveryLoading) sourceAttempts.clear();
    discoveryLoading = false;
    upcoming = [];
    if (resetSource) {
      nativeSnapshot = null;
      selectedVtt = null;
      vttSources.clear();
      sourceAttempts.clear();
      discoveryLoading = false;
      discoveryAfter = 0;
      prefetchMode = "none";
    }
    void chrome.runtime.sendMessage({ type: "CANCEL_PREFETCH", context: previous }).catch(() => {});
  }

  function readTimeline() {
    if (track?.cues?.length) {
      if (nativeSnapshot?.track !== track || nativeSnapshot.length !== track.cues.length) {
        nativeSnapshot = { track, length: track.cues.length, cues: Array.from(track.cues).slice(0, 20000)
          .map(cue => ({ startTime: cue.startTime, endTime: cue.endTime, text: cueText({ activeCues: [cue] }) })) };
      }
      prefetchMode = "track";
      return nativeSnapshot.cues;
    }
    if (isYouTube) {
      const timeline = readYouTubeTimeline();
      if (timeline?.language === language) {
        prefetchMode = "youtube";
        return timeline.cues;
      }
      prefetchMode = "none";
      return null;
    }
    if (isAppleTV) {
      prefetchMode = "none";
      return null;
    }
    if (currentText) {
      selectedVtt = [...vttSources.values()].find(candidate => (candidate.language === language || candidate.language === "unknown")
        && timelineMatches(candidate.cues, currentText, video.currentTime))?.cues || null;
    }
    prefetchMode = selectedVtt ? "vtt" : "none";
    return selectedVtt;
  }

  async function discoverTimeline() {
    if (discoveryLoading || Date.now() < discoveryAfter || !video || track?.cues?.length) return;
    const candidates = getCaptionCandidates(video, {
      getEntriesByType: () => [...performance.getEntriesByType("resource"), ...observedResources],
    });
    const candidate = candidates.find(item => !vttSources.has(item.url) && (sourceAttempts.get(item.url) || 0) < Date.now()
      && (item.language === language || (currentText && item.language === "unknown")));
    if (!candidate) return;
    discoveryLoading = true;
    discoveryAfter = Date.now() + 1500;
    sourceAttempts.set(candidate.url, Date.now() + 30000);
    if (sourceAttempts.size > 24) sourceAttempts.delete(sourceAttempts.keys().next().value);
    const epoch = prefetchEpoch;
    try {
      const result = await chrome.runtime.sendMessage({ type: "LOAD_CAPTIONS", url: candidate.url });
      if (epoch !== prefetchEpoch || disposed || !settings.enabled) return;
      const cues = result?.ok ? parseVtt(result.vtt) : [];
      if (cues.length) {
        vttSources.set(candidate.url, { language: candidate.language, cues });
        if (vttSources.size > 6) vttSources.delete(vttSources.keys().next().value);
        if (!currentText && candidate.language === language) selectedVtt = cues;
      }
    } catch (_) {
    } finally {
      if (epoch === prefetchEpoch) {
        discoveryLoading = false;
        refreshPrefetch();
      }
    }
  }

  function refreshPrefetch() {
    if (disposed || !initialized || !settings.enabled || !video || seeking || video.ended) return;
    const previousMode = prefetchMode;
    const cues = readTimeline();
    if (previousMode === "youtube" && prefetchMode !== "youtube") resetPrefetch();
    const time = video.currentTime;
    const first = prefetchMode === "youtube" ? youtube.cueIndex(cues, time) : 0;
    const nextCues = prefetchMode === "youtube" ? cues.slice(first, first + 13) : cues;
    upcoming = nextCues ? upcomingTexts(nextCues, time, 13).filter(text => text !== currentText).slice(0, 12) : [];
    if (!cues && isUdemy) void discoverTimeline();
    if (Date.now() < prefetchCooldownUntil) return;
    const provider = settings.translationProvider;
    const available = upcoming.filter(text => !translated.has(text) && !inFlight.has(text) && !prefetchJobs.has(text)
      && (prefetchRetry.get(text) || 0) <= Date.now());
    if (provider === CHATGPT_PROVIDER) {
      if (available.length && !prefetchJobs.size) schedulePrefetch(available);
      return;
    }
    const capacity = (provider === LOCAL_PROVIDER ? 1 : 3) - prefetchJobs.size;
    for (const text of available.slice(0, Math.max(0, capacity))) schedulePrefetch([text]);
  }

  function schedulePrefetch(texts) {
    const epoch = prefetchEpoch;
    const cacheVersion = cacheEpoch;
    const pending = requestPrefetch(texts).catch(() => null).then(result => {
      if (epoch !== prefetchEpoch || cacheVersion !== cacheEpoch || disposed || !settings.enabled) return;
      for (const text of texts) {
        const item = result?.results?.find(item => item.source === text && typeof item.text === "string" && item.text.trim());
        if (item) retainTranslation(text, item.text);
        else {
          prefetchRetry.set(text, Date.now() + 15000);
          if (prefetchRetry.size > 50) prefetchRetry.delete(prefetchRetry.keys().next().value);
        }
      }
      if (result?.retryAfterMs) prefetchCooldownUntil = Date.now() + Math.min(300000, Math.max(15000, result.retryAfterMs));
    }).finally(() => {
      if (epoch !== prefetchEpoch) return;
      for (const text of texts) prefetchJobs.delete(text);
      refreshPrefetch();
    });
    for (const text of texts) prefetchJobs.set(text, pending);
  }

  async function requestPrefetch(texts) {
    if (settings.translationProvider !== LOCAL_PROVIDER) {
      return chrome.runtime.sendMessage({ type: "PREFETCH", texts, language, context: prefetchContext, provider: settings.translationProvider });
    }
    const [text] = texts;
    const result = await requestTranslation(text);
    return { results: result.ok ? [{ source: text, text: result.text }] : [] };
  }

  function releaseLocalTranslator() {
    localSession?.controller.abort();
    localSession = null;
  }

  async function initializeLocalTranslator(api, pair, signal) {
    try {
      const availability = await api.availability(pair);
      if (availability === "unavailable") return { error: "此瀏覽器無法使用 Chrome 本機翻譯。" };
      if (availability !== "available") return { error: "請在擴充功能設定按「下載模型」，啟用此網站的 Chrome 本機翻譯。" };
      return { translator: await api.create({ ...pair, signal }) };
    } catch {
      return { error: "無法啟動 Chrome 本機翻譯，可重試或切換來源。" };
    }
  }

  const localPair = (sourceLanguage) => ({ sourceLanguage, targetLanguage: LOCAL_TRANSLATION_PAIR.targetLanguage });

  async function getLocalModelStatus(sourceLanguage) {
    const download = localModelDownloads.get(sourceLanguage);
    if (download) return { state: "preparing", progress: download.progress, language: sourceLanguage };
    let state = "unavailable";
    try {
      state = await globalThis.Translator?.availability(localPair(sourceLanguage)) ?? state;
    } catch {}
    return { state, language: sourceLanguage };
  }

  async function downloadLocalModel(sourceLanguage, download) {
    try {
      const translator = await globalThis.Translator.create({
        ...localPair(sourceLanguage),
        signal: AbortSignal.timeout(180000),
        monitor(monitor) {
          monitor.addEventListener("downloadprogress", event => {
            if (event.total > 0) download.progress = Math.round(event.loaded / event.total * 100);
          });
        },
      });
      translator.destroy();
      await chrome.storage.local.set({ [LOCAL_MODEL_REVISION]: Date.now() });
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  async function translateLocally(text) {
    const api = globalThis.Translator;
    if (!api) return { ok: false, error: "此瀏覽器不支援 Chrome 本機翻譯。" };
    if (text.length > 2000) return { ok: false, error: "字幕內容過長，無法翻譯。" };
    if (!localSession) {
      const controller = new AbortController();
      localSession = { controller, ready: initializeLocalTranslator(api, localPair(language), controller.signal) };
    }
    const session = localSession;
    const { translator, error } = await session.ready;
    if (!translator) {
      if (localSession === session) releaseLocalTranslator();
      return { ok: false, error };
    }
    try {
      const translated = normalizeCaption(await translator.translate(text, { signal: session.controller.signal }));
      if (translated && translated.length <= 8000) return { ok: true, text: translated };
      return { ok: false, error: "Chrome 本機模型未回傳可用的譯文。" };
    } catch {
      if (localSession === session) releaseLocalTranslator();
      return { ok: false, error: "Chrome 本機翻譯暫時無法使用，請稍後再試。" };
    }
  }

  async function requestTranslation(text) {
    if (translated.has(text)) return { ok: true, text: translated.get(text) };
    if (inFlight.has(text)) return inFlight.get(text);
    const epoch = cacheEpoch;
    const request = settings.translationProvider === LOCAL_PROVIDER ? translateLocally(text)
      : chrome.runtime.sendMessage({ type: "TRANSLATE", text, language, provider: settings.translationProvider });
    const pending = request
      .catch(() => ({ ok: false, error: "擴充功能連線中斷，請重新整理影片頁面。" }))
      .then((result) => {
        if (epoch === cacheEpoch && result?.ok && typeof result.text === "string" && result.text.trim()) retainTranslation(text, result.text);
        return result;
      }).finally(() => { if (inFlight.get(text) === pending) inFlight.delete(text); });
    inFlight.set(text, pending);
    return pending;
  }

  function translateCurrentCaption(text, token) {
    if (disposed || token !== generation || !settings.enabled) return;
    requestTranslation(text).then((result) => {
      if (disposed || token !== generation || !settings.enabled) return;
      if (result?.ok && typeof result.text === "string" && result.text.trim()) {
        currentTranslation = result.text;
        state = "ready";
        message = "原文與繁體中文字幕已同步顯示。";
      } else {
        state = "error";
        message = typeof result?.error === "string" ? result.error : "翻譯暫時無法使用，保留原文字幕。";
      }
      render();
    });
  }

  function clearShortsCaptionTimer() {
    clearTimeout(shortsCaptionTimer);
    shortsCaptionTimer = null;
    shortsCaptionDeadline = 0;
  }

  function translateShortsDomCaption(text, token) {
    const now = performance.now();
    const deadline = shortsCaptionDeadline || now + 360;
    clearShortsCaptionTimer();
    shortsCaptionDeadline = deadline;
    shortsCaptionTimer = setTimeout(() => {
      clearShortsCaptionTimer();
      translateCurrentCaption(text, token);
    }, Math.min(120, Math.max(0, deadline - now)));
  }

  function setCaptionLanguage(nextLanguage) {
    if (language === nextLanguage) return;
    language = nextLanguage;
    original.lang = language;
    releaseLocalTranslator();
    cacheEpoch += 1;
    translated.clear();
    inFlight.clear();
    resetPrefetch();
    selectedVtt = null;
    clearShortsCaptionTimer();
    clearCaption();
  }

  function showCaption(text, nextSource) {
    source = nextSource;
    if (text === currentText) {
      if (text && nextSource === "youtube" && shortsCaptionTimer !== null) {
        clearShortsCaptionTimer();
        translateCurrentCaption(text, generation);
      }
      if (!text) {
        state = "waiting";
        message = WAIT_FOR_CAPTIONS;
      }
      positionOverlay();
      return;
    }
    clearCaption();
    if (!text) {
      clearShortsCaptionTimer();
      state = "waiting";
      message = WAIT_FOR_CAPTIONS;
      return;
    }
    currentText = text;
    if (translated.has(text)) {
      clearShortsCaptionTimer();
      currentTranslation = translated.get(text);
      state = "ready";
      message = "已使用預備譯文，同步顯示雙字幕。";
      render();
      return;
    }
    state = "translating";
    message = `正在翻譯${CAPTION_LANGUAGES[language]}字幕。`;
    const token = generation;
    render();
    if (isShorts() && nextSource === "dom" && settings.translationProvider !== LOCAL_PROVIDER) {
      translateShortsDomCaption(text, token);
    } else {
      clearShortsCaptionTimer();
      translateCurrentCaption(text, token);
    }
  }

  function restoreTrack(superseded = false) {
    if (track) {
      track.removeEventListener("cuechange", updateCaption);
      if (previousTrackMode !== null && track.mode === "hidden") {
        track.mode = superseded && previousTrackMode === "showing" ? "disabled" : previousTrackMode;
      }
    }
    track = null;
    previousTrackMode = null;
  }

  function selectTrack() {
    if (!video || !settings.enabled) return;
    const candidates = isAppleTV ? Array.from(video.textTracks).filter(item => item.mode === "showing")
      : isYouTube ? Array.from(video.textTracks).filter(item => item.mode !== "disabled") : video.textTracks;
    const selected = chooseCaptionTrack(candidates, track);
    if (selected !== track) {
      resetPrefetch(true);
      restoreTrack(Array.prototype.some.call(candidates, item =>
        item !== track && item.mode === "showing" && ["subtitles", "captions", ""].includes(item.kind)));
      track = selected;
      clearCaption();
      if (track) track.addEventListener("cuechange", updateCaption);
    }
    if (!isAppleTV && track && track.mode !== "hidden") {
      previousTrackMode = track.mode;
      track.mode = "hidden";
    }
  }

  function youtubeCCOff() {
    return player?.querySelector(".ytp-subtitles-button")?.getAttribute("aria-pressed") === "false";
  }

  function isShorts() {
    return Boolean(youtube && location.pathname.startsWith("/shorts/"));
  }

  function youtubeSelection() {
    return youtubeTracks.get(youtube.videoId(new URL(location.href)));
  }

  function readYouTubeTimeline() {
    if (youtubeCCOff() || player?.matches(".ad-showing, .ad-interrupting")) return null;
    const selection = youtubeSelection();
    if (!selection?.cues) return null;
    const tag = player?.querySelector(".caption-window[lang]")?.lang;
    return (!tag || captionLanguage(tag) === selection.language) ? selection : null;
  }

  function requestShortsTimeline(text) {
    if (!isShorts() || !player || (!text && video.currentTime < 0.3)) return;
    const id = youtube.videoId(new URL(location.href));
    const selection = youtubeTracks.get(id);
    if (!id || (selection && (!selection.language || selection.cues))) return;
    const now = Date.now();
    if (shortsRefresh?.id !== id) shortsRefresh = { id, attempts: 0, next: 0 };
    if (shortsRefresh.attempts >= 3 || now < shortsRefresh.next) return;
    shortsRefresh.attempts += 1;
    shortsRefresh.next = now + 1200;
    window.postMessage({ protocol: youtube.PROTOCOL, type: "reload-shorts", videoId: id }, location.origin);
  }

  function readDomCaption() {
    if (isAppleTV || (isYouTube && youtubeCCOff())) return null;
    for (const item of video?.textTracks || []) {
      if (item.mode === "showing" && item.language && !trackLanguage(item)) return null;
    }
    const selection = isYouTube ? youtubeSelection() : null;
    const parts = [];
    let selectedLanguage;
    for (const element of nativeElements()) {
      const tag = element.closest(isYouTube ? ".caption-window[lang], .ytp-caption-segment[lang]" : "[lang]:not(html, body)")?.lang;
      const candidate = tag ? captionLanguage(tag) : selection ? selection.language : track ? trackLanguage(track) : undefined;
      if (candidate === null || (candidate && selectedLanguage && selectedLanguage !== candidate)) continue;
      const computed = getComputedStyle(element);
      if (!element.getClientRects().length || element.closest("[hidden]") || computed.display === "none"
        || (computed.visibility === "hidden" && !hiddenNative.has(element))) continue;
      selectedLanguage ||= candidate;
      parts.push(element.textContent);
    }
    const text = normalizeCaption(parts.join(" "));
    // Some players only render unlabelled cue text. Keep the last known language for punctuation or kanji-only lines.
    selectedLanguage ||= selection?.language || (track && trackLanguage(track));
    selectedLanguage ||= /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? "ja" : /\p{Script=Hangul}/u.test(text) ? "ko" : language;
    return { text, language: selectedLanguage };
  }

  function updateCaption() {
    if (!settings.enabled || !video || disposed) return;
    if (isYouTube && lastUrl !== location.href) return;
    if (seeking || video.ended) {
      if (currentText) clearCaption();
      return;
    }
    if (isYouTube && (youtubeCCOff() || player?.matches(".ad-showing, .ad-interrupting"))) {
      if (prefetchMode !== "none") {
        resetPrefetch();
        prefetchMode = "none";
      }
      showCaption("", "none");
      return;
    }
    selectTrack();
    if (isAppleTV || track?.cues?.length) {
      if (track) setCaptionLanguage(trackLanguage(track));
      showCaption(cueText(track), track ? "track" : "none");
      refreshPrefetch();
      return;
    }
    const timeline = isYouTube ? readYouTubeTimeline() : null;
    if (timeline) {
      const { cues } = timeline;
      setCaptionLanguage(timeline.language);
      const cue = cues[youtube.cueIndex(cues, video.currentTime)];
      if (cue) {
        showCaption(cue.startTime <= video.currentTime ? cue.text : "", "youtube");
        refreshPrefetch();
        return;
      }
    }
    const dom = readDomCaption();
    if (dom) setCaptionLanguage(dom.language);
    let text = dom?.text || "";
    if (!timeline) requestShortsTimeline(text);
    if (blockedDomText && text === blockedDomText && Date.now() < blockedDomUntil) text = "";
    else {
      blockedDomText = "";
      blockedDomUntil = 0;
    }
    showCaption(text, text ? "dom" : track ? "track" : "none");
    refreshPrefetch();
  }

  function onSeeking() {
    resetPrefetch();
    blockedDomText = currentText || readDomCaption()?.text || "";
    blockedDomUntil = Infinity;
    seeking = true;
    clearCaption();
  }

  function onSeeked() {
    seeking = false;
    blockedDomUntil = Date.now() + 350;
    updateCaption();
  }

  function onMediaReset() {
    clearShortsCaptionTimer();
    resetPrefetch(true);
    blockedDomText = currentText || readDomCaption()?.text || "";
    blockedDomUntil = Date.now() + 750;
    seeking = false;
    clearCaption();
    restoreTrack();
    setCaptionLanguage("en");
    source = "none";
    state = "waiting";
    message = "等待新影片的字幕。";
  }

  const videoEvents = {
    timeupdate: updateCaption,
    loadedmetadata: updateCaption,
    seeking: onSeeking,
    seeked: onSeeked,
    emptied: onMediaReset,
    loadstart: onMediaReset,
    ended: clearCaption,
  };

  function getPlayer(element) {
    const shaka = isUdemy && element.closest('[data-purpose="shaka-video-player"]');
    if (shaka) return shaka;
    const known = element.closest(PLAYER_SELECTOR);
    if (known || !isUdemy) return known;
    let candidate = element.parentElement;
    for (let depth = 0; depth < 3 && candidate?.parentElement && candidate.parentElement !== document.body; depth += 1) {
      if (candidate.querySelector(CUE_SELECTOR) || candidate.querySelector(CAPTIONS_SELECTOR)) break;
      if (candidate.parentElement.querySelectorAll("video").length !== 1) break;
      candidate = candidate.parentElement;
    }
    return candidate;
  }

  function attachVideo(next) {
    if (next === video) return;
    resetPrefetch(true);
    captionObserver.disconnect();
    clearCaption();
    restoreTrack();
    if (video) {
      for (const [event, listener] of Object.entries(videoEvents)) video.removeEventListener(event, listener);
      video.textTracks.removeEventListener("addtrack", updateCaption);
      video.textTracks.removeEventListener("removetrack", updateCaption);
      video.textTracks.removeEventListener("change", updateCaption);
      resizeObserver.unobserve(video);
    }
    video = next;
    player = video ? getPlayer(video) : null;
    seeking = false;
    source = "none";
    state = settings.enabled ? "waiting" : "disabled";
    setCaptionLanguage("en");
    message = video ? SELECT_CAPTIONS : `尚未偵測到 ${name} 影片。`;
    if (video) {
      if (player && !isAppleTV) captionObserver.observe(player, {
        childList: true, characterData: true, subtree: true,
        attributeFilter: isYouTube ? ["aria-pressed", "lang"] : ["lang"],
      });
      for (const [event, listener] of Object.entries(videoEvents)) video.addEventListener(event, listener);
      video.textTracks.addEventListener("addtrack", updateCaption);
      video.textTracks.addEventListener("removetrack", updateCaption);
      video.textTracks.addEventListener("change", updateCaption);
      resizeObserver.observe(video);
      updateCaption();
    }
  }

  function scanVideo() {
    if (isShorts()) {
      const active = youtube.activeShortsPlayer(document, youtube.videoId(new URL(location.href)));
      attachVideo(active?.querySelector("video.html5-main-video") || active?.querySelector("video") || null);
      return;
    }
    const candidates = Array.from(document.querySelectorAll("video")).filter((candidate) => {
      if (!isUdemy && !candidate.closest(PLAYER_SELECTOR)) return false;
      const rect = candidate.getBoundingClientRect();
      const computed = getComputedStyle(candidate);
      return rect.width > 30 && rect.height > 30 && computed.display !== "none" && computed.visibility !== "hidden";
    });
    candidates.sort((a, b) => {
      const ar = a.getBoundingClientRect();
      const br = b.getBoundingClientRect();
      return br.width * br.height - ar.width * ar.height;
    });
    attachVideo(candidates[0] || null);
  }

  function tick() {
    if (disposed || !initialized) return;
    if (lastUrl !== location.href) {
      lastUrl = location.href;
      youtubeTitle = null;
      shortsRefresh = null;
      onMediaReset();
      attachVideo(null);
      lastVideoScan = 0;
    }
    if (isShorts() || Date.now() - lastVideoScan > 1000 || !video?.isConnected) {
      lastVideoScan = Date.now();
      scanVideo();
    }
    syncYouTubePlacementControl();
    updateCaption();
    positionOverlay();
  }

  function applySettings(value) {
    const firstLoad = !initialized;
    initialized = true;
    const wasEnabled = settings.enabled;
    const previousProvider = settings.translationProvider;
    settings = normalizeSiteSettings(site, value);
    if (youtube && (firstLoad || wasEnabled !== settings.enabled)) setYouTubeCapture();
    if (previousProvider !== settings.translationProvider) {
      releaseLocalTranslator();
      cacheEpoch += 1;
      translated.clear();
      inFlight.clear();
      resetPrefetch();
      prefetchCooldownUntil = 0;
      clearCaption();
    }
    if (!settings.enabled) {
      if (settings.translationProvider === LOCAL_PROVIDER) {
        releaseLocalTranslator();
        inFlight.clear();
      }
      resetPrefetch(true);
      clearCaption();
      syncYouTubePlacementControl();
      restoreTrack();
      source = "none";
      state = "disabled";
      message = "雙字幕已關閉。";
    } else {
      if (!wasEnabled) {
        state = "waiting";
        message = WAIT_FOR_CAPTIONS;
      }
      tick();
      render();
    }
  }

  function setYouTubeCapture() {
    window.postMessage({ protocol: youtube.PROTOCOL, type: "enabled", value: initialized && settings.enabled }, location.origin);
  }

  function onYouTubeMessage(event) {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.protocol !== youtube.PROTOCOL) return;
    if (data.type === "ready") {
      setYouTubeCapture();
      return;
    }
    const current = youtube.videoId(new URL(location.href));
    if (!settings.enabled || !current || typeof data.videoId !== "string" || !youtube.VIDEO_ID.test(data.videoId)
      || (data.videoId !== current && !isShorts())
      || typeof data.track !== "string" || data.track.length > 512) return;
    const previous = youtubeTracks.get(data.videoId);
    const language = captionLanguage(data.language);
    if (data.type === "track") {
      if (previous?.track === data.track) return;
      rememberYouTubeTrack(data.videoId, { track: data.track, language, cues: null }, current);
      if (data.videoId === current && prefetchMode === "youtube") resetPrefetch();
    } else if (data.type === "captions" && language) {
      if (previous && (previous.track !== data.track || previous.language !== language)) return;
      const cues = youtube.parseTimedText(data.raw);
      if (!cues.length) return;
      rememberYouTubeTrack(data.videoId, { track: data.track, language, cues }, current);
    } else return;
    if (data.videoId === current) tick();
  }

  function rememberYouTubeTrack(videoId, entry, current) {
    youtubeTracks.delete(videoId);
    youtubeTracks.set(videoId, entry);
    if (youtubeTracks.size > 4) {
      const oldestInactive = [...youtubeTracks.keys()].find(id => id !== current);
      youtubeTracks.delete(oldestInactive);
    }
  }

  function onStorageChange(changes, area) {
    if (area === "local" && placementButton && changes[YOUTUBE_SUBTITLES_BELOW_KEY]) {
      applyYouTubePlacement(changes[YOUTUBE_SUBTITLES_BELOW_KEY].newValue);
    }
    if (area === "local" && changes[settingsKey]) {
      settingsRevision += 1;
      applySettings(changes[settingsKey].newValue);
    }
    if (area === "local" && changes[cacheRevisionKey]) {
      resetPrefetch();
      cacheEpoch += 1;
      translated.clear();
      inFlight.clear();
    }
    if (area === "local" && changes[LOCAL_MODEL_REVISION] && settings.enabled && settings.translationProvider === LOCAL_PROVIDER) {
      releaseLocalTranslator();
      inFlight.clear();
      resetPrefetch();
      clearCaption();
      tick();
    }
    if (area === "local" && changes[CHATGPT_REVISION] && settings.translationProvider === CHATGPT_PROVIDER) {
      cacheEpoch += 1;
      translated.clear();
      inFlight.clear();
      resetPrefetch();
      prefetchCooldownUntil = 0;
      clearCaption();
      tick();
    }
  }

  function onMessage(request, _sender, respond) {
    if (request?.type === "GET_LOCAL_MODEL_STATUS") {
      void getLocalModelStatus(language).then(respond);
      return true;
    }
    if (request?.type === "DOWNLOAD_LOCAL_MODEL") {
      const sourceLanguage = language;
      let download = localModelDownloads.get(sourceLanguage);
      if (!download) {
        download = { progress: null };
        download.ready = downloadLocalModel(sourceLanguage, download).finally(() => localModelDownloads.delete(sourceLanguage));
        localModelDownloads.set(sourceLanguage, download);
      }
      void download.ready.then(result => respond({ ...result, language: sourceLanguage }));
      return true;
    }
    if (request?.type !== "GET_STATUS") return;
    respond({ site, enabled: settings.enabled, videoFound: Boolean(video), source, state, message, language,
      ...(settings.translationProvider === LOCAL_PROVIDER ? { cacheCount: translated.size } : {}),
      prefetch: { available: prefetchMode !== "none", mode: prefetchMode,
        ready: upcoming.filter(text => translated.has(text)).length, total: upcoming.length,
        loading: discoveryLoading || prefetchJobs.size > 0 } });
  }

  const captionObserver = new MutationObserver(() => { if (initialized) updateCaption(); });
  const shortsObserver = youtube ? new MutationObserver(records => {
    if (isShorts() && records.some(record => record.target.localName === "ytd-reel-video-renderer")) tick();
  }) : null;
  shortsObserver?.observe(document, { attributes: true, subtree: true,
    attributeFilter: ["is-active", "active", "video-id", "data-video-id"] });
  const resourceObserver = isUdemy ? new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      if (/\.vtt(?:\?|$)/i.test(entry.name)) observedResources.push({ name: entry.name, startTime: entry.startTime });
    }
    observedResources.splice(0, Math.max(0, observedResources.length - 24));
  }) : null;
  resourceObserver?.observe({ type: "resource", buffered: true });
  const resizeObserver = new ResizeObserver(positionOverlay);
  const interval = setInterval(tick, 250);
  window.addEventListener("resize", positionOverlay);
  window.addEventListener("scroll", positionOverlay, true);
  if (youtube) window.addEventListener("message", onYouTubeMessage);
  if (youtube) document.addEventListener("yt-navigate-finish", tick);
  document.addEventListener("fullscreenchange", positionOverlay);
  chrome.storage.onChanged.addListener(onStorageChange);
  chrome.runtime.onMessage.addListener(onMessage);
  globalThis.__udemyDualContent = {
    dispose() {
      disposed = true;
      clearShortsCaptionTimer();
      releaseLocalTranslator();
      clearInterval(interval);
      attachVideo(null);
      captionObserver.disconnect();
      shortsObserver?.disconnect();
      resourceObserver?.disconnect();
      resizeObserver.disconnect();
      window.removeEventListener("resize", positionOverlay);
      window.removeEventListener("scroll", positionOverlay, true);
      if (youtube) window.removeEventListener("message", onYouTubeMessage);
      if (youtube) document.removeEventListener("yt-navigate-finish", tick);
      document.removeEventListener("fullscreenchange", positionOverlay);
      chrome.storage.onChanged.removeListener(onStorageChange);
      chrome.runtime.onMessage.removeListener(onMessage);
      placementButton?.remove();
      host.remove();
      delete globalThis.__udemyDualContent;
    },
  };
  const initialSettingsRevision = settingsRevision;
  chrome.storage.local.get(placementButton ? [settingsKey, YOUTUBE_SUBTITLES_BELOW_KEY] : settingsKey)
    .then(applyInitialSettings, () => applyInitialSettings({}));

  function applyInitialSettings(saved) {
    if (disposed) return;
    if (placementButton && youtubeSubtitlesBelow === undefined) applyYouTubePlacement(saved[YOUTUBE_SUBTITLES_BELOW_KEY]);
    if (settingsRevision === initialSettingsRevision) applySettings(saved[settingsKey]);
  }
})();
