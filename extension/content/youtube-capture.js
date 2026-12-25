(function () {
  "use strict";

  const PROTOCOL = "dual-classroom-youtube-timeline";
  const MAX_BODY = 2 * 1024 * 1024;
  // A transcript export reads the whole track once, so long auto-generated captions get a larger budget.
  const MAX_EXPORT_BODY = 8 * 1024 * 1024;
  const ENGLISH = /^en(?:[-_]|$)/i;
  const SUPPORTED = /^(en|ja|ko)(?:[-_]|$)/i;
  const originalFetch = window.fetch;
  const xhr = XMLHttpRequest.prototype;
  const originalOpen = xhr.open;
  const originalSend = xhr.send;
  const xhrUrls = new WeakMap();
  const selections = new Map();
  const reloadedPlayers = new WeakMap();
  // Latest English caption response per video, kept so an export can reuse what the player already loaded.
  const englishBodies = new Map();
  // Transcript exports waiting for the player's own caption request, by video ID.
  const transcriptWaiters = new Map();
  let transcriptBusy = false;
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
      const translated = params.get("tlang");
      const language = SUPPORTED.exec(translated || lang)?.[1].toLowerCase() || null;
      return { videoId: id, track, language, english: ENGLISH.test(lang) && !translated };
    } catch {
      return null;
    }
  }

  function publish(type, data = {}) {
    window.postMessage({ protocol: PROTOCOL, type, ...data }, location.origin);
  }

  function observe(url) {
    if ((!enabled && !transcriptWaiters.size) || typeof url !== "string" || !url.includes("api/timedtext")) return null;
    const page = new URL(location.href);
    const request = captionRequest(url, page);
    if (!request) return null;
    // A temporary English track requested by transcript export is not the live caption selection.
    if (transcriptWaiters.has(request.videoId)) {
      return request.english ? { selection: { ...request, delivered: 0, exportOnly: true }, sequence: ++sequence } : null;
    }
    if (!enabled) return null;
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
    return request.language ? { selection, sequence: ++sequence } : null;
  }

  function isCurrent(request) {
    const { selection, sequence } = request;
    if (selection.exportOnly) return transcriptWaiters.has(selection.videoId) && sequence > selection.delivered;
    return enabled && selections.get(selection.videoId) === selection
      && reachableVideo(selection.videoId, new URL(location.href)) && sequence > selection.delivered;
  }

  function maxBody(request) {
    return request.selection.exportOnly || transcriptWaiters.has(request.selection.videoId) ? MAX_EXPORT_BODY : MAX_BODY;
  }

  function rememberEnglish(id, raw) {
    englishBodies.delete(id);
    englishBodies.set(id, raw);
    if (englishBodies.size > 2) englishBodies.delete(englishBodies.keys().next().value);
  }

  function deliver(request, raw) {
    if (!isCurrent(request) || typeof raw !== "string" || raw.length > maxBody(request) || !raw.trim()) return;
    const { selection } = request;
    selection.delivered = request.sequence;
    if (selection.english) {
      rememberEnglish(selection.videoId, raw);
      transcriptWaiters.get(selection.videoId)?.(raw);
    }
    if (!selection.exportOnly && raw.length <= MAX_BODY) {
      publish("captions", { videoId: selection.videoId, track: selection.track, language: selection.language, raw });
    }
  }

  async function captureFetch(request, response) {
    if (!response.ok || response.redirected || !isCurrent(request)
      || Number(response.headers.get("content-length")) > maxBody(request) || activeReads >= 2) return;
    const reader = response.clone().body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    const chunks = [];
    let bytes = 0;
    let timedOut = false;
    activeReads += 1;
    const cancel = () => { void reader.cancel().catch(() => {}); };
    const timeout = setTimeout(() => { timedOut = true; cancel(); }, request.selection.exportOnly ? 15000 : 5000);
    try {
      while (isCurrent(request)) {
        const { done, value } = await reader.read();
        if (done) {
          if (!timedOut) deliver(request, chunks.join("") + decoder.decode());
          break;
        }
        bytes += value.byteLength;
        if (bytes > maxBody(request)) break;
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
        || Number(this.getResponseHeader("content-length")) > maxBody(request)) return;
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
        if (playerId !== id || player.isSubtitlesOn?.() !== true
          || !SUPPORTED.test(track?.translationLanguage?.languageCode || language || "")
          || typeof player.setOption !== "function") continue;
        reloadedPlayers.set(player, id);
        player.setOption("captions", "reload", true);
        return;
      } catch {}
    }
  }

  function moviePlayer(id) {
    const page = new URL(location.href);
    if (videoId(page) !== id) return null;
    const player = page.pathname.startsWith("/shorts/")
      ? document.querySelector('ytd-reel-video-renderer[is-active]:not([is-active="false"]) #shorts-player, #shorts-player')
      : document.querySelector("#movie_player");
    return typeof player?.getPlayerResponse === "function" ? player : null;
  }

  function playerResponse(id, player) {
    const candidates = [];
    try { candidates.push(player?.getPlayerResponse?.()); } catch {}
    candidates.push(window.ytInitialPlayerResponse);
    return candidates.find(response => response?.videoDetails?.videoId === id) || null;
  }

  const text = (value, length) => typeof value === "string" ? value.slice(0, length) : "";

  function englishTracks(response) {
    const tracks = response?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    if (!Array.isArray(tracks)) return [];
    // Prefer captions written by the creator over YouTube's automatic speech recognition.
    return tracks.filter(track => ENGLISH.test(track?.languageCode || "") && typeof track.baseUrl === "string")
      .sort((a, b) => Number(a.kind === "asr") - Number(b.kind === "asr")).slice(0, 3);
  }

  async function fetchTrack(id, track) {
    try {
      const url = new URL(track.baseUrl, location.href);
      url.searchParams.set("fmt", "json3");
      const request = captionRequest(url.href, new URL(location.href));
      if (request?.videoId !== id || !request.english) return "";
      const response = await originalFetch.call(window, url.href, { credentials: "include", signal: AbortSignal.timeout(15000) });
      if (!response.ok || Number(response.headers.get("content-length")) > MAX_EXPORT_BODY) return "";
      const raw = await response.text();
      return raw.length <= MAX_EXPORT_BODY && raw.trim() ? raw : "";
    } catch {
      return "";
    }
  }

  // Newer videos only serve captions to the player's own signed request: switch its English track on briefly,
  // capture the response, then put the viewer's caption choice back.
  async function captureFromPlayer(id, player, track) {
    if (typeof player?.setOption !== "function" || player.matches(".ad-showing, .ad-interrupting")) return "";
    let previous;
    let wasOn = false;
    try {
      previous = player.getOption?.("captions", "track");
      wasOn = Boolean(previous?.languageCode);
    } catch {}
    let resolve;
    const captured = new Promise(done => { resolve = done; });
    transcriptWaiters.set(id, resolve);
    const timer = setTimeout(() => resolve(""), 12000);
    try {
      try { player.loadModule?.("captions"); } catch {}
      const wanted = { languageCode: track.languageCode, ...(track.kind ? { kind: track.kind } : {}) };
      player.setOption("captions", "track", wanted);
      // A track the player already loaded is not requested again until it reloads.
      const quick = await Promise.race([captured, new Promise(done => setTimeout(() => done(null), 2500))]);
      if (quick !== null) return quick;
      player.setOption("captions", "reload", true);
      return await captured;
    } catch {
      return "";
    } finally {
      clearTimeout(timer);
      transcriptWaiters.delete(id);
      try {
        if (wasOn) player.setOption("captions", "track", previous);
        else {
          player.setOption("captions", "track", {});
          player.unloadModule?.("captions");
        }
      } catch {}
    }
  }

  async function readTranscript(id) {
    const player = moviePlayer(id);
    const response = playerResponse(id, player);
    if (!response) return { status: "unavailable" };
    const details = response.videoDetails;
    const info = {
      title: text(details.title, 300), author: text(details.author, 200),
      lengthSeconds: Number(details.lengthSeconds) || 0, live: details.isLiveContent === true && details.isLive === true,
    };
    const tracks = englishTracks(response);
    if (!tracks.length) return { status: "missing", ...info };
    const done = (raw, track) => ({ status: "ok", ...info, raw, automatic: track?.kind === "asr" });
    const cached = englishBodies.get(id);
    if (cached) return done(cached, null);
    for (const track of tracks) {
      const raw = await fetchTrack(id, track);
      if (raw) return done(raw, track);
    }
    if (!player) return { status: "failed", ...info };
    const raw = await captureFromPlayer(id, player, tracks[0]);
    return raw ? done(raw, tracks[0]) : { status: "failed", ...info };
  }

  async function answerTranscript(requestId, id) {
    if (typeof requestId !== "string" || requestId.length > 100 || typeof id !== "string" || !/^[\w-]{1,64}$/.test(id)) return;
    if (transcriptBusy) {
      publish("transcript", { requestId, videoId: id, result: { status: "busy" } });
      return;
    }
    transcriptBusy = true;
    let result;
    try { result = await readTranscript(id); }
    catch { result = { status: "failed" }; }
    finally { transcriptBusy = false; }
    publish("transcript", { requestId, videoId: id, result });
  }

  window.addEventListener("message", event => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.protocol !== PROTOCOL) return;
    if (data.type === "enabled") {
      enabled = data.value === true;
      if (!enabled) selections.clear();
    } else if (data.type === "reload-shorts") reloadShortsCaptions(data.videoId);
    else if (data.type === "transcript-request") void answerTranscript(data.requestId, data.videoId);
  });
  publish("ready");
})();
