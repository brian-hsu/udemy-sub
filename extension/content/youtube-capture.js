(function () {
  "use strict";

  const PROTOCOL = "dual-classroom-youtube-timeline";
  const MAX_BODY = 2 * 1024 * 1024;
  const originalFetch = window.fetch;
  const xhr = XMLHttpRequest.prototype;
  const originalOpen = xhr.open;
  const originalSend = xhr.send;
  const xhrUrls = new WeakMap();
  const selections = new Map();
  const reloadedPlayers = new WeakMap();
  let enabled = false;
  let sequence = 0;
  let activeReads = 0;

  function videoId(url) {
    const [, route, id] = url.pathname.split("/");
    const value = route === "watch" ? url.searchParams.get("v") : ["shorts", "live", "embed"].includes(route) ? id : null;
    return /^[\w-]{1,64}$/.test(value || "") ? value : null;
  }

  function reachableVideo(id, page) {
    const current = videoId(page);
    return Boolean(current && (current === id || page.pathname.startsWith("/shorts/")));
  }

  function captionRequest(value, page) {
    if (typeof value !== "string" || value.length > 8192) return null;
    try {
      const url = new URL(value, page);
      const params = url.searchParams;
      const id = params.get("v");
      const lang = params.get("lang") || "";
      if (!/^[\w-]{1,64}$/.test(id || "") || !reachableVideo(id, page)
        || url.protocol !== "https:" || !/(^|\.)youtube\.com$/.test(url.hostname)
        || url.username || url.password || url.port || url.pathname !== "/api/timedtext"
        || !lang) return null;
      const track = JSON.stringify(["lang", "kind", "name", "tlang"].map(key => params.get(key) || ""));
      if (track.length > 512) return null;
      return { videoId: id, track, english: /^en(?:[-_]|$)/i.test(lang) && !params.get("tlang") };
    } catch {
      return null;
    }
  }

  function publish(type, data = {}) {
    window.postMessage({ protocol: PROTOCOL, type, ...data }, location.origin);
  }

  function observe(url) {
    if (!enabled || typeof url !== "string" || !url.includes("api/timedtext")) return null;
    const page = new URL(location.href);
    const request = captionRequest(url, page);
    if (!request) return null;
    let selection = selections.get(request.videoId);
    if (request.track !== selection?.track) {
      selection = { ...request, delivered: 0 };
      publish("track", request);
    }
    selections.delete(request.videoId);
    selections.set(request.videoId, selection);
    if (selections.size > 4) {
      const oldestInactive = [...selections.keys()].find(id => id !== videoId(page));
      selections.delete(oldestInactive);
    }
    return request.english ? { selection, sequence: ++sequence } : null;
  }

  function isCurrent(request) {
    const { selection, sequence } = request;
    return enabled && selections.get(selection.videoId) === selection
      && reachableVideo(selection.videoId, new URL(location.href)) && sequence > selection.delivered;
  }

  function deliver(request, raw) {
    if (!isCurrent(request) || typeof raw !== "string" || raw.length > MAX_BODY || !raw.trim()) return;
    const { selection } = request;
    selection.delivered = request.sequence;
    publish("captions", { videoId: selection.videoId, track: selection.track, english: selection.english, raw });
  }

  async function captureFetch(request, response) {
    if (!response.ok || response.redirected || !isCurrent(request)
      || Number(response.headers.get("content-length")) > MAX_BODY || activeReads >= 2) return;
    const reader = response.clone().body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    const chunks = [];
    let bytes = 0;
    let timedOut = false;
    activeReads += 1;
    const cancel = () => { void reader.cancel().catch(() => {}); };
    const timeout = setTimeout(() => { timedOut = true; cancel(); }, 5000);
    try {
      while (isCurrent(request)) {
        const { done, value } = await reader.read();
        if (done) {
          if (!timedOut) deliver(request, chunks.join("") + decoder.decode());
          break;
        }
        bytes += value.byteLength;
        if (bytes > MAX_BODY) break;
        chunks.push(decoder.decode(value, { stream: true }));
      }
    } finally {
      clearTimeout(timeout);
      cancel();
      reader.releaseLock();
      activeReads -= 1;
    }
  }

  window.fetch = function (...args) {
    const response = Reflect.apply(originalFetch, this, args);
    const input = args[0];
    const request = observe(typeof input === "string" ? input : input?.url || input?.href);
    if (request) void response.then(value => captureFetch(request, value)).catch(() => {});
    return response;
  };

  xhr.open = function (method, url, ...args) {
    const result = Reflect.apply(originalOpen, this, [method, url, ...args]);
    xhrUrls.set(this, String(url));
    return result;
  };

  xhr.send = function (...args) {
    const request = observe(xhrUrls.get(this));
    if (request) this.addEventListener("loadend", () => {
      if (this.status < 200 || this.status >= 300 || !isCurrent(request)) return;
      const final = captionRequest(this.responseURL, new URL(location.href));
      if (final?.videoId !== request.selection.videoId || final.track !== request.selection.track
        || Number(this.getResponseHeader("content-length")) > MAX_BODY) return;
      if (!this.responseType || this.responseType === "text") deliver(request, this.responseText);
      else if (this.responseType === "json" && this.response) deliver(request, JSON.stringify(this.response));
    }, { once: true });
    return Reflect.apply(originalSend, this, args);
  };

  function reloadShortsCaptions(id) {
    const page = new URL(location.href);
    if (!enabled || !id || !page.pathname.startsWith("/shorts/") || videoId(page) !== id) return;
    const activeReels = document.querySelectorAll('ytd-reel-video-renderer[is-active]:not([is-active="false"]), ytd-reel-video-renderer[active]:not([active="false"])');
    const players = [...activeReels].map(reel => reel.querySelector(".html5-video-player, #shorts-player"));
    if (!players.length) {
      const player = document.querySelector("#shorts-player");
      if (!player?.closest('ytd-reel-video-renderer[is-active="false"], ytd-reel-video-renderer[active="false"]')) players.push(player);
    }
    for (const player of players) {
      if (!player || player.matches(".ad-showing, .ad-interrupting") || reloadedPlayers.get(player) === id) continue;
      try {
        const playerId = player.getVideoData?.()?.video_id || player.getPlayerResponse?.()?.videoDetails?.videoId;
        const track = player.getOption?.("captions", "track");
        const language = track?.languageCode || player.querySelector(".caption-window[lang]")?.getAttribute("lang");
        if (playerId !== id || player.isSubtitlesOn?.() !== true || !/^en(?:[-_]|$)/i.test(language || "")
          || track?.translationLanguage || typeof player.setOption !== "function") continue;
        reloadedPlayers.set(player, id);
        player.setOption("captions", "reload", true);
        return;
      } catch {}
    }
  }

  window.addEventListener("message", event => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.protocol !== PROTOCOL) return;
    if (data.type === "enabled") {
      enabled = data.value === true;
      if (!enabled) selections.clear();
    } else if (data.type === "reload-shorts") reloadShortsCaptions(data.videoId);
  });
  publish("ready");
})();
