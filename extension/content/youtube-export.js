(() => {
  "use strict";

  // Answers the extension's transcript export page from the YouTube tab: the MAIN-world script reads the
  // player's English caption track and this isolated script relays it, so the export never needs cookies.
  const { youtubeVideoFromUrl } = globalThis.UdemyDual;
  const PROTOCOL = "dual-classroom-youtube-timeline";
  const MAX_RAW = 8 * 1024 * 1024;
  const STATUSES = ["ok", "missing", "failed", "unavailable", "busy"];
  // The export page and the service worker (one-click import from search results) may ask.
  const askers = [chrome.runtime.getURL("export/export.html"), chrome.runtime.getURL("background/service-worker.js")];
  const pending = new Map();

  const text = (value, length) => typeof value === "string" ? value.slice(0, length) : "";

  function sanitize(result) {
    const status = STATUSES.includes(result?.status) ? result.status : "failed";
    const raw = status === "ok" && typeof result.raw === "string" && result.raw.length <= MAX_RAW ? result.raw : "";
    return {
      status: status === "ok" && !raw ? "failed" : status,
      title: text(result?.title, 300), author: text(result?.author, 200),
      lengthSeconds: Number.isFinite(result?.lengthSeconds) && result.lengthSeconds > 0 ? Math.floor(result.lengthSeconds) : 0,
      live: result?.live === true, automatic: result?.automatic === true, raw,
    };
  }

  window.addEventListener("message", event => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.protocol !== PROTOCOL
      || data.type !== "transcript" || !pending.has(data.requestId)) return;
    const { videoId, resolve } = pending.get(data.requestId);
    if (data.videoId !== videoId) return;
    pending.delete(data.requestId);
    resolve(sanitize(data.result));
  });

  function requestTranscript(videoId) {
    const requestId = crypto.randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        resolve({ status: "timeout" });
      }, 45000);
      pending.set(requestId, { videoId, resolve: value => { clearTimeout(timer); resolve(value); } });
      window.postMessage({ protocol: PROTOCOL, type: "transcript-request", requestId, videoId }, location.origin);
    });
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== "YOUTUBE_EXPORT_REQUEST" || sender.id !== chrome.runtime.id
      || !askers.includes(sender.url?.split("?")[0])) return false;
    const video = youtubeVideoFromUrl(location.href);
    if (!video || message.videoId !== video.id) {
      respond({ status: 409 });
      return false;
    }
    requestTranscript(video.id).then(data => {
      // The viewer may have moved to another video while the track loaded.
      respond(youtubeVideoFromUrl(location.href)?.id === video.id ? { status: 200, data } : { status: 409 });
    }, () => respond({ status: 503 }));
    return true;
  });
})();
