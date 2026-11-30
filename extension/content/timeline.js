(function (root) {
  "use strict";

  const MAX_VTT_LENGTH = 2 * 1024 * 1024;
  const MAX_CUES = 20000;
  const normalize = root.UdemyDual.normalizeCaption;

  function isCaptionUrl(value) {
    if (typeof value !== "string" || value.length > 8192 || value.trim() !== value) return false;
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password && !url.port
        && ["udemy.com", "udemycdn.com"].some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`))
        && /\.vtt$/i.test(url.pathname);
    } catch {
      return false;
    }
  }

  function timestamp(value) {
    const match = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/.exec(value);
    if (!match) return NaN;
    const seconds = Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000;
    return Number.isFinite(seconds) ? seconds : NaN;
  }

  function plainCue(text) {
    return normalize(root.UdemyCaption.stripCueMarkup(text)
      .replace(/&(lrm|rlm);/g, (_, entity) => entity === "lrm" ? "\u200e" : "\u200f"));
  }

  function parseVtt(value) {
    if (typeof value !== "string" || value.length > MAX_VTT_LENGTH) return [];
    const text = value.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const blocks = text.split(/\n[\t ]*\n/);
    const header = blocks.shift()?.split("\n")[0];
    if (!/^WEBVTT(?:[\t ][^\n]*)?$/.test(header || "") || header.includes("-->")) return [];
    const cues = [];
    for (const block of blocks) {
      const lines = block.split("\n");
      if (/^(?:NOTE(?:[\t ]|$)|STYLE$|REGION$)/.test(lines[0])) continue;
      const timingIndex = lines[0]?.includes("-->") ? 0 : 1;
      const timing = /^([\d:.]+)[\t ]+-->[\t ]+([\d:.]+)(?:[\t ]+.*)?$/.exec(lines[timingIndex] || "");
      if (!timing) continue;
      const startTime = timestamp(timing[1]);
      const endTime = timestamp(timing[2]);
      if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime <= startTime) continue;
      const content = plainCue(lines.slice(timingIndex + 1).join("\n"));
      if (!content || content.length > 2000) continue;
      cues.push({ startTime, endTime, text: content });
      if (cues.length > MAX_CUES) return [];
    }
    return cues.sort((a, b) => a.startTime - b.startTime);
  }

  function activeText(cues, time) {
    if (!Array.isArray(cues) || !Number.isFinite(time) || time < 0) return "";
    return normalize(cues.filter(cue => cue.startTime <= time && time < cue.endTime).map(cue => cue.text).join(" "));
  }

  function timelineMatches(cues, text, time, tolerance = 1) {
    const expected = normalize(text);
    if (!Array.isArray(cues) || !expected || !Number.isFinite(time) || time < 0) return false;
    const slack = Number.isFinite(tolerance) ? Math.max(0, Math.min(tolerance, 1)) : 1;
    if (activeText(cues, time) === expected) return true;
    return cues.some(cue => normalize(cue.text) === expected && cue.startTime - slack <= time && time < cue.endTime + slack);
  }

  function getCaptionCandidates(video, performanceObject = root.performance) {
    const candidates = [];
    for (const element of Array.from(video?.querySelectorAll?.("track[src]") || [])) {
      const kind = String(element.kind || element.getAttribute?.("kind") || "subtitles");
      if (!["subtitles", "captions"].includes(kind)) continue;
      const language = String(element.srclang || element.getAttribute?.("srclang") || "");
      if (language && !/^en(?:[-_]|$)/i.test(language)) continue;
      const english = root.UdemyCaption.isEnglishTrack({ language, label: element.label || "" });
      if (isCaptionUrl(element.src)) {
        candidates.push({ url: element.src, language: english ? "en" : "unknown", source: "track" });
      }
    }
    candidates.sort((a, b) => (b.language === "en") - (a.language === "en"));
    let resources = [];
    try { resources = performanceObject?.getEntriesByType?.("resource") || []; } catch (_) {}
    for (const entry of Array.from(resources).sort((a, b) => (b.startTime || 0) - (a.startTime || 0))) {
      if (isCaptionUrl(entry.name)) candidates.push({ url: entry.name, language: "unknown", source: "resource" });
    }
    const seen = new Set();
    return candidates.filter(candidate => {
      if (seen.has(candidate.url)) return false;
      seen.add(candidate.url);
      return true;
    }).slice(0, 12);
  }

  root.UdemyTimeline = Object.freeze({ parseVtt, activeText, timelineMatches, getCaptionCandidates, isCaptionUrl });
})(globalThis);
