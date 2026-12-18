import test from "node:test";
import assert from "node:assert/strict";
import { exportYouTubeVideo, paragraphs, timestamp, youtubeSources } from "../extension/export/youtube.js";

const { youtubeVideoFromUrl } = globalThis.UdemyDual;
const videoUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const json3 = (events) => JSON.stringify({ events });
const event = (start, text, duration = 2000) => ({ tStartMs: start, dDurationMs: duration, segs: [{ utf8: text }] });
const reply = (data) => async () => ({ status: 200, data });

test("YouTube video URLs normalize to one watch URL and reject other pages", () => {
  for (const url of ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s", "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtube.com/shorts/dQw4w9WgXcQ", "https://www.youtube.com/live/dQw4w9WgXcQ?si=x"]) {
    assert.deepEqual(youtubeVideoFromUrl(url), { id: "dQw4w9WgXcQ", url: videoUrl });
  }
  for (const url of ["https://www.youtube.com/", "https://www.youtube.com/embed/dQw4w9WgXcQ", "https://youtu.be/dQw4w9WgXcQ",
    "http://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.youtube.com.example.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com/watch?v=bad%20id", "https://user@www.youtube.com/watch?v=dQw4w9WgXcQ", undefined]) {
    assert.equal(youtubeVideoFromUrl(url), null, url);
  }
});

test("timestamps and paragraphs group cues every 30 seconds without repeating lines", () => {
  assert.equal(timestamp(5.9), "0:05");
  assert.equal(timestamp(754), "12:34");
  assert.equal(timestamp(3725), "1:02:05");
  const cues = [
    { startTime: 0, text: "Hello" }, { startTime: 3, text: "Hello" }, { startTime: 10, text: "world." },
    { startTime: 31, text: "Next part" }, { startTime: 62, text: "Last" },
  ];
  assert.deepEqual(paragraphs(cues), ["[0:00] Hello world.", "[0:31] Next part", "[1:02] Last"]);
});

test("exports a timestamped transcript with the video's details", async () => {
  const result = await exportYouTubeVideo({
    videoUrl,
    request: reply({
      status: "ok", title: "Demo: talk / part 1?", author: "Channel", lengthSeconds: 3725, automatic: true,
      raw: json3([event(0, "Hello"), event(2000, "\n"), event(4000, "everyone"), event(40000, "Second paragraph")]),
    }),
  });
  assert.equal(result.state, "exported");
  assert.equal(result.filename, "Demo_ talk _ part 1_ - 英文字幕.txt");
  assert.equal(result.words, 4);
  assert.equal(result.text, "Demo: talk / part 1?\nhttps://www.youtube.com/watch?v=dQw4w9WgXcQ\n"
    + "頻道：Channel｜長度：1:02:05｜英文字幕（YouTube 自動產生）\n\n[0:00] Hello everyone\n\n[0:40] Second paragraph\n");
  assert.deepEqual(youtubeSources(result), [{ title: "Demo: talk / part 1?", text: result.text }]);
});

test("reports missing or unreadable captions without a file and rejects a moved tab", async () => {
  const missing = await exportYouTubeVideo({ videoUrl, request: reply({ status: "missing", title: "No captions" }) });
  assert.equal(missing.state, "missing");
  assert.equal(missing.text, "");
  assert.deepEqual(youtubeSources(missing), []);
  const failed = await exportYouTubeVideo({ videoUrl, request: reply({ status: "ok", title: "Broken", raw: "not captions" }) });
  assert.equal(failed.state, "failed");
  assert.match(failed.message, /開啟英文字幕/);
  await assert.rejects(exportYouTubeVideo({ videoUrl, request: async () => ({ status: 409 }) }), /離開這部影片/);
  await assert.rejects(exportYouTubeVideo({ videoUrl, request: reply({ status: "unavailable" }) }), /無法讀取這部影片的資訊/);
  await assert.rejects(exportYouTubeVideo({ videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1", request: reply({}) }),
    /YouTube 影片頁/);
});

test("splits a transcript over the source word limit into ordered parts", async () => {
  const result = await exportYouTubeVideo({
    videoUrl,
    request: reply({ status: "ok", title: "Long", raw: json3([event(0, "one two three"), event(31000, "four five six"), event(62000, "seven")]) }),
  });
  const parts = youtubeSources(result, { maxWords: 8 });
  assert.deepEqual(parts.map(part => part.title), ["Long（第 1 / 2 部分）", "Long（第 2 / 2 部分）"]);
  assert.match(parts[0].text, /^Long（第 1 \/ 2 部分）\n.*\n英文字幕\n\n\[0:00\] one two three\n\n\[0:31\] four five six\n$/);
  assert.match(parts[1].text, /\[1:02\] seven\n$/);
});
