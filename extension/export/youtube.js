import "../shared.js";
import "../content/helpers.js";
import "../content/timeline.js";
import "../content/youtube-timeline.js";

const { normalizeCaption, youtubeVideoFromUrl } = UdemyDual;
const { parseTimedText } = UdemyYouTube;
const PARSE_LIMITS = Object.freeze({ maxBody: 8 * 1024 * 1024, maxEvents: 100000 });
// Group cues into paragraphs with one timestamp each, so Gemini Notebook can cite a moment in the video.
const PARAGRAPH_SECONDS = 30;
// Gemini Notebook accepts at most 500,000 words per source.
export const YOUTUBE_SOURCE_MAX_WORDS = 450000;

const countWords = (text) => (text.match(/\S+/g) || []).length;

export function timestamp(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const rest = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

export function paragraphs(cues, seconds = PARAGRAPH_SECONDS) {
  const result = [];
  let current;
  for (const cue of cues) {
    if (!current || cue.startTime - current.start >= seconds) {
      current = { start: cue.startTime, lines: [] };
      result.push(current);
    }
    if (current.lines.at(-1) !== cue.text) current.lines.push(cue.text);
  }
  return result.map(({ start, lines }) => `[${timestamp(start)}] ${lines.join(" ")}`);
}

function filename(title, id) {
  const name = Array.from(title.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, "_").replace(/^[. ]+|[. ]+$/g, "")).slice(0, 56).join("");
  return `${name || id} - 英文字幕.txt`;
}

function requestError(status) {
  if (status === 409) return new Error("YouTube 分頁已離開這部影片。請回到影片頁，再從擴充功能重新開啟匯出。");
  return new Error("暫時無法讀取 YouTube 影片字幕，請稍後重試。");
}

function header({ title, url, author, lengthSeconds, automatic }, part = "") {
  const facts = [author && `頻道：${author}`, lengthSeconds && `長度：${timestamp(lengthSeconds)}`,
    automatic ? "英文字幕（YouTube 自動產生）" : "英文字幕"].filter(Boolean);
  return [title + part, url, facts.join("｜")].join("\n");
}

// Reads the English captions of the video open in the YouTube tab and formats them as a timestamped transcript.
export async function exportYouTubeVideo({ videoUrl, request, signal }) {
  const video = youtubeVideoFromUrl(videoUrl);
  if (!video || video.url !== videoUrl) throw new Error("請從要匯出的 YouTube 影片頁開啟此工具。");
  signal?.throwIfAborted();
  const response = await request();
  signal?.throwIfAborted();
  if (response?.status !== 200) throw requestError(response?.status);
  const data = response.data || {};
  const title = normalizeCaption(data.title).slice(0, 240) || video.id;
  const info = {
    title, url: video.url, videoId: video.id, author: normalizeCaption(data.author).slice(0, 200),
    lengthSeconds: Number.isSafeInteger(data.lengthSeconds) && data.lengthSeconds > 0 ? data.lengthSeconds : 0,
    automatic: data.automatic === true, filename: filename(title, video.id),
  };
  const empty = (state, message) => ({ ...info, state, message, total: 1, exported: 0, sections: [], text: "" });
  if (data.status === "busy") throw new Error("這個 YouTube 分頁正在讀取字幕，請稍候再試。");
  if (data.status === "timeout") throw new Error("YouTube 分頁沒有回應。請重新整理影片頁，再從擴充功能開啟匯出。");
  if (data.status === "unavailable") {
    throw new Error("無法讀取這部影片的資訊。請確認影片已在 YouTube 分頁載入（廣告結束後），再重試。");
  }
  if (data.status === "missing") return empty("missing", "這部影片沒有英文字幕（含自動產生字幕）。");
  const cues = data.status === "ok" ? parseTimedText(data.raw, PARSE_LIMITS) : [];
  if (!cues.length) {
    return empty("failed", data.live
      ? "直播進行中無法匯出字幕，請在直播結束後再試。"
      : "無法讀取這部影片的英文字幕。請在 YouTube 播放器開啟英文字幕（CC）後重試。");
  }
  const sections = paragraphs(cues);
  const text = `${header(info)}\n\n${sections.join("\n\n")}\n`;
  return { ...info, state: "exported", total: 1, exported: 1, sections, text, words: countWords(cues.map(cue => cue.text).join(" ")) };
}

// One Gemini Notebook source per video; a transcript over the per-source word limit becomes ordered parts.
export function youtubeSources(result, { maxWords = YOUTUBE_SOURCE_MAX_WORDS } = {}) {
  if (!result?.text || !Array.isArray(result.sections) || !result.sections.length) return [];
  if (countWords(result.text) <= maxWords) return [{ title: result.title, text: result.text }];
  const groups = [];
  let current = [];
  let words = 0;
  for (const section of result.sections) {
    const count = countWords(section);
    if (current.length && words + count > maxWords) {
      groups.push(current);
      current = [];
      words = 0;
    }
    current.push(section);
    words += count;
  }
  groups.push(current);
  return groups.map((group, index) => {
    const part = `（第 ${index + 1} / ${groups.length} 部分）`;
    return { title: `${result.title}${part}`, text: `${header(result, part)}\n\n${group.join("\n\n")}\n` };
  });
}
