(function (root) {
  "use strict";

  function isEnglishTrack(track) {
    const language = String(track.language || "").toLowerCase();
    if (language) return /^en(?:[-_]|$)/.test(language);
    return /\benglish\b|英語|英语|英文/i.test(track.label || "");
  }

  function chooseEnglishTrack(tracks, preferred = null) {
    const eligible = Array.from(tracks || []).filter((track) =>
      ["subtitles", "captions", ""].includes(track.kind || "") && isEnglishTrack(track));
    return eligible.find((track) => track.mode === "showing") || (eligible.includes(preferred) ? preferred : null) || eligible[0] || null;
  }

  function stripCueMarkup(text) {
    return String(text || "")
      .replace(/<\/?(?:b|i|u|ruby|rt|c(?:\.[^\s>]*)?|v|lang)(?:\s[^>]*)?>/gi, "")
      .replace(/<\d{2}:\d{2}(?::\d{2})?\.\d{3}>/g, "")
      .replace(/&(amp|lt|gt|nbsp|quot|apos);/g, (_, entity) => ({
        amp: "&", lt: "<", gt: ">", nbsp: " ", quot: '"', apos: "'",
      })[entity]);
  }

  function cueText(track) {
    const text = Array.from(track?.activeCues || []).map((cue) => {
      try {
        if (typeof cue.getCueAsHTML === "function") return cue.getCueAsHTML().textContent || "";
      } catch (_) {}
      return stripCueMarkup(cue.text);
    }).filter(Boolean).join(" ");
    return root.UdemyDual.normalizeCaption(text);
  }

  function pictureRect(rect, videoWidth, videoHeight, objectFit = "contain") {
    if (objectFit !== "contain" || !videoWidth || !videoHeight) return rect;
    const scale = Math.min(rect.width / videoWidth, rect.height / videoHeight);
    const width = videoWidth * scale;
    const height = videoHeight * scale;
    const left = rect.left + (rect.width - width) / 2;
    const top = rect.top + (rect.height - height) / 2;
    return { left, top, width, height, right: left + width, bottom: top + height };
  }

  function upcomingTexts(cues, time, limit = 12, horizon = 60) {
    if (!Number.isFinite(time)) return [];
    const nearby = Array.from(cues || []).filter(cue => cue.endTime > time && cue.startTime <= time + horizon);
    const boundaries = [...new Set([time, ...nearby.flatMap(cue => [cue.startTime, cue.endTime])])]
      .filter(at => at >= time && at <= time + horizon).sort((a, b) => a - b);
    const result = [];
    for (const at of boundaries) {
      const text = root.UdemyDual.normalizeCaption(nearby.filter(cue => cue.startTime <= at && cue.endTime > at).map(cue => cue.text).join(" "));
      if (text && !result.includes(text)) result.push(text);
      if (result.length >= limit) break;
    }
    return result;
  }

  root.UdemyCaption = Object.freeze({ isEnglishTrack, chooseEnglishTrack, stripCueMarkup, cueText, pictureRect, upcomingTexts });
})(globalThis);
