(function (root) {
  "use strict";

  const { captionLanguage } = root.UdemyDual;

  function trackLanguage(track) {
    if (track.language) return captionLanguage(track.language);
    const label = track.label || "";
    if (/\benglish\b|英語|英语|英文/i.test(label)) return "en";
    if (/\bjapanese\b|日本語|日文|日語/i.test(label)) return "ja";
    if (/\bkorean\b|한국어|韓文|韓語|韩语/i.test(label)) return "ko";
    return null;
  }

  function isEnglishTrack(track) {
    return trackLanguage(track) === "en";
  }

  function chooseCaptionTrack(tracks, preferred = null) {
    const candidates = Array.from(tracks).filter(track => ["subtitles", "captions", ""].includes(track.kind || ""));
    const showing = candidates.filter(track => track.mode === "showing");
    if (showing.length) return showing.find(trackLanguage) || null;
    if (candidates.includes(preferred)) return preferred;
    return candidates.find(track => track.mode === "hidden" && trackLanguage(track)) || candidates.find(isEnglishTrack) || null;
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

  root.UdemyCaption = Object.freeze({ isEnglishTrack, trackLanguage, chooseCaptionTrack, stripCueMarkup, cueText, pictureRect, upcomingTexts });
})(globalThis);
