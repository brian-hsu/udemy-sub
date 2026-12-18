(function (root) {
  "use strict";

  const PROTOCOL = "dual-classroom-youtube-timeline";
  const MAX_BODY = 2 * 1024 * 1024;
  const MAX_EVENTS = 20000;
  const ENGLISH = /^en(?:[-_]|$)/i;
  const VIDEO_ID = /^[\w-]{1,64}$/;
  const ACTIVE_REEL = 'ytd-reel-video-renderer[is-active]:not([is-active="false"]), ytd-reel-video-renderer[active]:not([active="false"])';

  function videoId(url) {
    const [, route, id] = url.pathname.split("/");
    const value = route === "watch" ? url.searchParams.get("v") : ["shorts", "live", "embed"].includes(route) ? id : null;
    return VIDEO_ID.test(value || "") ? value : null;
  }

  function activeShortsPlayer(document, id) {
    const active = Array.from(document.querySelectorAll(ACTIVE_REEL));
    const clip = reel => reel.getAttribute("video-id") || reel.getAttribute("data-video-id");
    const reel = active.find(item => clip(item) === id) || active.find(item => !clip(item));
    if (reel) return reel.querySelector(".html5-video-player, #shorts-player");
    if (active.length) return null;
    const player = document.querySelector("#shorts-player");
    const container = player?.closest("ytd-reel-video-renderer");
    if (container?.matches('[is-active="false"], [active="false"]')) return null;
    const knownId = container && clip(container);
    return knownId && knownId !== id ? null : player;
  }

  function jsonEvents(raw, maxEvents) {
    const { events } = JSON.parse(raw);
    if (!Array.isArray(events) || events.length > maxEvents) return [];
    return events.filter(event => Array.isArray(event?.segs)).map(event => ({
      startTime: typeof event.tStartMs === "number" ? event.tStartMs / 1000 : NaN,
      duration: typeof event.dDurationMs === "number" ? event.dDurationMs / 1000 : 0,
      text: event.segs.map(segment => typeof segment?.utf8 === "string" ? segment.utf8 : "").join(""),
    }));
  }

  function xmlEvents(raw, maxEvents) {
    if (/<!DOCTYPE/i.test(raw)) return [];
    const xml = new DOMParser().parseFromString(raw, "text/xml");
    const nodes = xml.querySelectorAll("timedtext > body > p, transcript > text");
    if (xml.querySelector("parsererror") || nodes.length > maxEvents) return [];
    return Array.from(nodes, node => {
      const milliseconds = node.localName === "p";
      const start = node.getAttribute(milliseconds ? "t" : "start");
      const duration = node.getAttribute(milliseconds ? "d" : "dur");
      return {
        startTime: start === null ? NaN : Number(start) / (milliseconds ? 1000 : 1),
        duration: Number(duration) / (milliseconds ? 1000 : 1),
        text: node.textContent,
      };
    });
  }

  // The transcript export passes larger limits because it reads a whole track once instead of on every update.
  function parseTimedText(raw, { maxBody = MAX_BODY, maxEvents = MAX_EVENTS } = {}) {
    if (typeof raw !== "string" || !raw.length || raw.length > maxBody) return [];
    raw = raw.trim();
    let events;
    try {
      if (raw.startsWith("{")) events = jsonEvents(raw, maxEvents);
      else if (raw.startsWith("<")) events = xmlEvents(raw, maxEvents);
      else if (raw.startsWith("WEBVTT")) events = root.UdemyTimeline.parseVtt(raw).map(cue => ({
        ...cue,
        duration: cue.endTime - cue.startTime,
      }));
      else return [];
    } catch {
      return [];
    }
    const cues = [];
    const timed = events.filter(event => Number.isFinite(event.startTime) && event.startTime >= 0);
    for (const event of timed.sort((a, b) => a.startTime - b.startTime)) {
      const { startTime, duration } = event;
      const text = root.UdemyDual.normalizeCaption(event.text);
      if (!Number.isFinite(duration) || duration < 0 || !text || text.length > 2000) continue;
      const previous = cues.at(-1);
      if (previous?.startTime === startTime) cues.pop();
      else if (previous?.endTime > startTime) previous.endTime = startTime;
      cues.push({ startTime, endTime: startTime + (duration || 5), text });
    }
    return cues;
  }

  function cueIndex(cues, time) {
    let first = 0;
    let last = cues.length;
    while (first < last) {
      const middle = (first + last) >>> 1;
      if (cues[middle].endTime <= time) first = middle + 1;
      else last = middle;
    }
    return first;
  }

  root.UdemyYouTube = Object.freeze({ PROTOCOL, ENGLISH, VIDEO_ID, videoId, activeShortsPlayer, parseTimedText, cueIndex });
})(globalThis);
