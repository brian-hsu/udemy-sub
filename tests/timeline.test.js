import test from "node:test";
import assert from "node:assert/strict";
import "../extension/shared.js";
import "../extension/content/helpers.js";
import "../extension/content/timeline.js";
import "../extension/content/youtube-timeline.js";

const { parseVtt, activeText, timelineMatches, getCaptionCandidates, isCaptionUrl } = globalThis.UdemyTimeline;
const { parseTimedText, cueIndex, videoId } = globalThis.UdemyYouTube;

test("YouTube timeline identifies the current watch, Shorts or embedded video", () => {
  const page = new URL("https://www.youtube.com/watch?v=video-one&t=20");
  assert.equal(videoId(page), "video-one");
  assert.equal(videoId(new URL("https://www.youtube.com/shorts/video-one")), "video-one");
  assert.equal(videoId(new URL("https://www.youtube.com/embed/video-two")), "video-two");
  assert.equal(videoId(new URL("https://www.youtube.com/")), null);
});

test("YouTube JSON3 timeline joins timed words, skips display-only events and clips overlapping rolling captions", () => {
  const events = [
    { tStartMs: 0, dDurationMs: 12000, id: 1 },
    { tStartMs: 5000, dDurationMs: 4000, segs: [{ utf8: "Next line." }] },
    { tStartMs: 1000, dDurationMs: 4500, segs: [{ utf8: "First" }, { utf8: " line.", tOffsetMs: 150 }] },
    { tStartMs: 4990, dDurationMs: 500, aAppend: 1, segs: [{ utf8: "\n" }] },
    { tStartMs: 11000, dDurationMs: 1000, segs: [{ utf8: "After a gap." }] },
    { tStartMs: "bad", dDurationMs: 1000, segs: [{ utf8: "Bad timing" }] },
  ];
  const cues = parseTimedText(JSON.stringify({ events }));
  assert.deepEqual(cues, [
    { startTime: 1, endTime: 5, text: "First line." },
    { startTime: 5, endTime: 9, text: "Next line." },
    { startTime: 11, endTime: 12, text: "After a gap." },
  ]);
  assert.deepEqual([0, 1, 5, 10, 12].map(time => cueIndex(cues, time)), [0, 0, 1, 2, 3]);
  assert.deepEqual(parseTimedText('{"events":[}'), []);
  assert.deepEqual(parseTimedText(" ".repeat((2 * 1024 * 1024) + 1)), []);
});

test("VTT parser handles BOM, CRLF, IDs, settings, multiline text and ignored metadata", () => {
  const text = '\uFEFFWEBVTT English\r\n\r\nNOTE ignore this\r\n00:00.000 --> 00:50.000\r\nNot a cue\r\n\r\nSTYLE\r\n::cue { color: red; }\r\n\r\nREGION\r\nid:main\r\n\r\nintro\r\n00:01.000 --> 00:04.250 align:start\r\n<v Speaker><b>Hello</b> &amp;\r\n<c.green>world</c>\r\n\r\n2\r\n01:02:03.004 --> 01:02:05.006\r\nHours work too.\r\n';
  assert.deepEqual(parseVtt(text), [
    { startTime: 1, endTime: 4.25, text: "Hello & world" },
    { startTime: 3723.004, endTime: 3725.006, text: "Hours work too." },
  ]);
});

test("VTT parser skips malformed timing, zero duration and empty cues and preserves overlapping cues", () => {
  const text = `WEBVTT\n\n00:01.000 --> 00:03.000\nFirst\n\n00:02.000 --> 00:05.000\nSecond\n\n00:60.000 --> 00:70.000\nInvalid\n\n00:05.000 --> 00:05.000\nEmpty interval\n\n00:01.000 --> 00:02.000\n\n00:04.000 --> 00:06.000\n<v Test>2 &lt; 3</v>`;
  const cues = parseVtt(text);
  assert.equal(cues.length, 3);
  assert.equal(activeText(cues, 2.5), "First Second");
  assert.equal(activeText(cues, 3), "Second");
  assert.equal(activeText(cues, 6), "");
  assert.equal(cues[2].text, "2 < 3");
});

test("VTT parsing rejects foreign formats, oversized files and excessive cue counts", () => {
  assert.deepEqual(parseVtt("<html>login required</html>"), []);
  assert.deepEqual(parseVtt("WEBVTT --> invalid\n\n00:01.000 --> 00:02.000\nHi"), []);
  assert.deepEqual(parseVtt(`WEBVTT\n\n${"a".repeat(2 * 1024 * 1024)}`), []);
  assert.deepEqual(parseVtt(`WEBVTT\n\n${"00:01.000 --> 00:02.000\nHi\n\n".repeat(20001)}`), []);
  assert.deepEqual(parseVtt(null), []);
});

test("timeline matching requires the visible text near the current playback time", () => {
  const cues = [
    { startTime: 0, endTime: 2, text: "Hello world" },
    { startTime: 20, endTime: 25, text: "A different sentence" },
    { startTime: 21, endTime: 23, text: "Overlapping" },
  ];
  assert(timelineMatches(cues, "Hello\nworld", 1));
  assert(timelineMatches(cues, "Hello world", 2.5));
  assert(!timelineMatches(cues, "Hello world", 20));
  assert(!timelineMatches(cues, "A different sentence", 1));
  assert(timelineMatches(cues, "A different sentence Overlapping", 22));
  assert(!timelineMatches(cues, "A different", 22));
  assert(!timelineMatches(cues, "", 0));
  assert(!timelineMatches(cues, "Hello world", Infinity));
  assert(!timelineMatches(cues, "Hello world", 20, 999));
});

test("caption candidates prioritize supported tracks, reject unsupported languages and deduplicate recent resources", () => {
  const english = "https://vtt-a.udemycdn.com/english.vtt?token=private";
  const newer = "https://vtt-b.udemycdn.com/new.vtt";
  const video = { querySelectorAll: () => [
    { src: "https://vtt-a.udemycdn.com/fr.vtt", srclang: "fr", label: "English", kind: "subtitles" },
    { src: english, srclang: "en-US", kind: "captions" },
    { src: "https://vtt-a.udemycdn.com/ja.vtt", srclang: "ja-JP" },
    { src: "https://vtt-a.udemycdn.com/ko.vtt", label: "한국어" },
    { src: "https://vtt-a.udemycdn.com/chapters.vtt", srclang: "en", kind: "chapters" },
  ] };
  const performance = { getEntriesByType: () => [
    { name: "https://vtt-a.udemycdn.com/old.vtt", startTime: 1 },
    { name: english, startTime: 2 },
    { name: "https://evil.example/course.vtt", startTime: 4 },
    { name: newer, startTime: 3 },
  ] };
  const found = getCaptionCandidates(video, performance);
  assert.equal(found.length, 5);
  assert.deepEqual(found[0], { url: english, language: "en", source: "track" });
  assert.deepEqual(found.map(candidate => candidate.language), ["en", "ja", "ko", "unknown", "unknown"]);
  assert.equal(found[3].url, newer);
  assert(!found.some(candidate => candidate.url.includes("fr.vtt")));
  assert.equal(getCaptionCandidates(null, { getEntriesByType: () => Array.from({ length: 30 }, (_, i) => ({ name: `https://vtt-a.udemycdn.com/${i}.vtt`, startTime: i })) }).length, 12);
  assert.deepEqual(getCaptionCandidates(null, { getEntriesByType: () => { throw new Error("unavailable"); } }), []);
});

test("discovery URL filter rejects lookalike hosts, video files and credentialed URLs", () => {
  for (const url of ["https://vtt-a.udemycdn.com/caption.vtt?sig=x", "https://www.udemy.com/caption.vtt", "https://udemycdn.com:443/a.VTT"]) assert(isCaptionUrl(url));
  for (const url of ["https://eviludemycdn.com/a.vtt", "https://udemycdn.com.evil.example/a.vtt", "http://vtt-a.udemycdn.com/a.vtt", "https://user:pass@udemycdn.com/a.vtt", "https://udemycdn.com/a.mp4", "https://udemycdn.com:8443/a.vtt", "/a.vtt"]) assert(!isCaptionUrl(url));
});
