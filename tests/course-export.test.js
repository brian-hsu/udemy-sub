import test from "node:test";
import assert from "node:assert/strict";
import { exportCourse, notebookSources, splitTranscript } from "../extension/export/course.js";

const courseUrl = "https://www.udemy.com/course/demo-course/";
const detailed = (captions, type = "Video") => ({ status: 200, data: { asset: { asset_type: type, captions } } });
const lecture = (id, title, type = "Video") => ({ _class: "lecture", id, title, asset: { asset_type: type } });
const chunk = (results, next = null) => ({ status: 200, data: { results, next } });
const chapter = (title) => ({ _class: "chapter", title });
const parent = "/api-2.0/courses/123/cached-subscriber-curriculum-items";
const subscribed = "/api-2.0/users/me/subscribed-courses/123/lectures/";
const meta = { status: 200, data: { courseId: "123", title: "課程：/ English?" } };
const vtt = (content) => `WEBVTT\n\n00:01.000 --> 00:02.000\n${content}\n`;
const caption = (name, language = "en_US", source) => ({ url: `https://vtt-a.udemycdn.com/${name}.vtt?signature=private`, locale: { locale: language }, source });

function mockRequest(responses, context = meta) {
  return async (path) => {
    if (path === undefined) return context;
    const url = new URL(path, courseUrl);
    const response = responses.get(`${url.pathname}:${url.searchParams.get("page") || ""}`);
    assert(response, `unexpected metadata request: ${url.pathname}`);
    return response;
  };
}

test("exports ordered plain text across pages with chapters and distinct missing/failed counts", async () => {
  const manual = caption("manual");
  const auto = caption("automatic", "en", "auto");
  const missing = caption("spanish", "es");
  const progress = [];
  const requests = [];
  const result = await exportCourse({
    courseUrl, onProgress: event => progress.push(event),
    request: mockRequest(new Map([
      [`${parent}:1`, chunk([chapter("入門"), lecture(1, "First"), lecture(9, "Non-video lesson", "Article")], `https://www.udemy.com${parent}/?page=2`)],
      [`${parent}:2`, chunk([lecture(1, "Duplicate"), lecture(2, "Second"), chapter("實作"), lecture(3, "Third"), lecture(4, "Fourth")])],
      [`${subscribed}1/:`, detailed([auto, missing, manual])],
      [`${subscribed}2/:`, detailed([missing])],
      [`${subscribed}3/:`, detailed([{ ...manual, url: "https://other.example/third.vtt" }])],
      [`${subscribed}4/:`, detailed([auto])],
    ])),
    readCaptions: async (url) => {
      requests.push(url);
      if (url === manual.url) return vtt("<v Speaker>Welcome &amp; let’s begin.</v>");
      if (url === auto.url) return vtt("An English automatic caption.");
      assert.fail(`unexpected caption request: ${url}`);
    },
  });
  assert.deepEqual(requests, [manual.url, auto.url]);
  assert.equal(result.filename, "課程：_ English_ - 英文字幕.txt");
  assert.deepEqual([result.total, result.exported, result.missing, result.failed], [4, 2, 1, 1]);
  assert.match(result.text, /【入門】\n\n1\. First\nWelcome & let’s begin\.\n\n2\. Second\n［無可匯出的英文字幕］/);
  assert.match(result.text, /【實作】\n\n3\. Third\n［字幕讀取失敗］\n\n4\. Fourth\nAn English automatic caption\./);
  assert.doesNotMatch(result.text, /WEBVTT|private|Duplicate|Non-video lesson|<v Speaker>/);
  assert.deepEqual(progress.map(event => event.completed), [undefined, 0, 2, 4]);
});

test("resolves course without a page ID, falls back to uncached curriculum, and falls back to automatic English", async () => {
  const manual = caption("unavailable");
  const auto = caption("readable", "en-GB", "auto");
  const result = await exportCourse({
    courseUrl,
    request: mockRequest(new Map([
      ["/api-2.0/courses/demo-course/:", { status: 200, data: { id: 123, title: "Course title" } }],
      [`${parent}:1`, { status: 404 }],
      ["/api-2.0/courses/123/subscriber-curriculum-items:1", chunk([lecture(1, "Accessible")])],
      [`${subscribed}1/:`, detailed([manual, auto])],
    ]), { status: 200, data: { courseId: "" } }),
    readCaptions: async (url) => url === auto.url ? vtt("English text.") : "invalid VTT",
  });
  assert.equal(result.title, "Course title");
  assert.equal(result.exported, 1);
  assert.match(result.text, /English text\./);
});

test("does not return an empty transcript, and excludes non-video assets discovered in lecture details", async () => {
  const result = await exportCourse({
    courseUrl, request: mockRequest(new Map([
      [`${parent}:1`, chunk([lecture(1, "Article", null), lecture(2, "No captions"), lecture(3, "Broken")])],
      [`${subscribed}1/:`, detailed([], "Article")],
      [`${subscribed}2/:`, detailed([])],
      [`${subscribed}3/:`, { status: 503 }],
    ])), readCaptions: async () => assert.fail("no captions to fetch"),
  });
  assert.equal(result.text, "");
  assert.deepEqual([result.total, result.exported, result.missing, result.failed], [2, 0, 1, 1]);
});

test("rejects spoofed course URLs and unexpected pagination instead of exporting a partial course", async () => {
  await assert.rejects(exportCourse({ courseUrl: "https://udemy.com.example/course/test/" }), /Udemy 課程頁/);
  for (const next of [`https://evil.example${parent}?page=2`, `?page=1`, `?page=3`, `/different?${"page=2"}`]) {
    await assert.rejects(exportCourse({
      courseUrl, request: mockRequest(new Map([[`${parent}:1`, chunk([], next)]])),
      readCaptions: () => assert.fail("must reject invalid pagination before fetching captions"),
    }), /無法辨識的課程分頁/);
  }
});

test("halts on lost authorization, navigation, throttling, and cancellation", async () => {
  for (const [status, message] of [[401, /登入/], [403, /登入/], [409, /已離開/], [429, /限制讀取/]]) {
    await assert.rejects(exportCourse({
      courseUrl, request: mockRequest(new Map([[`${parent}:1`, { status }]])),
      readCaptions: () => assert.fail("must not fetch captions"),
    }), message);
  }
  const controller = new AbortController();
  await assert.rejects(exportCourse({
    courseUrl, signal: controller.signal,
    request: mockRequest(new Map([
      [`${parent}:1`, chunk([lecture(1, "First"), lecture(2, "Second"), lecture(3, "Not requested")])],
      [`${subscribed}1/:`, detailed([caption("first")])],
      [`${subscribed}2/:`, detailed([])],
    ])),
    readCaptions: async () => { controller.abort(); return vtt("Unused"); },
  }), { name: "AbortError" });
});

test("splits long transcripts into ordered Gemini Notebook sources at lecture boundaries", () => {
  const result = {
    title: "長課程", url: courseUrl, total: 3, exported: 3, missing: 0, failed: 0,
    sections: ["【一】\n\n1. A\none two three", "2. B\nfour five six", "3. C\nseven eight"],
  };
  result.text = "full transcript";
  assert.deepEqual(splitTranscript(result), [{ title: "長課程 - 英文字幕", text: "full transcript" }]);
  const parts = splitTranscript(result, { maxWords: 11 });
  assert.deepEqual(parts.map(part => part.title), ["長課程 - 英文字幕（第 1 / 2 部分）", "長課程 - 英文字幕（第 2 / 2 部分）"]);
  assert.match(parts[0].text, /^長課程（第 1 \/ 2 部分）\nhttps:\/\/www\.udemy\.com\/course\/demo-course\/\n英文字幕：已匯出 3 \/ 3/);
  assert.match(parts[0].text, /1\. A\none two three\n\n2\. B\nfour five six\n$/);
  assert.match(parts[1].text, /\n\n3\. C\nseven eight\n$/);
  assert.throws(() => splitTranscript(result, { maxWords: 3 }), /字數上限/);
  assert.deepEqual(splitTranscript({ ...result, text: "" }), []);
});

test("builds one Gemini Notebook source per captioned lecture, or one per chapter, in course order", async () => {
  const caption1 = caption("one");
  const caption3 = caption("three");
  const result = await exportCourse({
    courseUrl, request: mockRequest(new Map([
      [`${parent}:1`, chunk([chapter("入門"), lecture(1, "First"), lecture(2, "Silent"), chapter("實作"), lecture(3, "Third")])],
      [`${subscribed}1/:`, detailed([caption1])],
      [`${subscribed}2/:`, detailed([])],
      [`${subscribed}3/:`, detailed([caption3])],
    ])),
    readCaptions: async (url) => vtt(url === caption1.url ? "Hello there." : "Build it."),
  });
  const lectures = notebookSources(result);
  assert.deepEqual(lectures.map(source => source.title), ["1. First", "3. Third"]);
  assert.equal(lectures[0].text, `課程：/ English?\n${courseUrl}\n章節：入門｜單元 1\n\n1. First\nHello there.\n`);
  assert.match(lectures[1].text, /章節：實作｜單元 3\n\n3\. Third\nBuild it\.\n$/);
  const chapters = notebookSources(result, "chapter");
  assert.deepEqual(chapters.map(source => source.title), ["1. 入門", "2. 實作"]);
  assert.match(chapters[0].text, /\n章節：入門\n\n1\. First\nHello there\.\n$/);
  assert.deepEqual(notebookSources(result, "course").map(source => source.title), ["課程：/ English? - 英文字幕"]);
  assert.throws(() => notebookSources(result, "chapter", { maxWords: 3 }), /每個影片單元一個來源/);
  assert.throws(() => notebookSources(result, "other"), /不支援/);
});

test("pads lecture numbers so source names sort in course order", () => {
  const lectures = Array.from({ length: 12 }, (_, index) => ({
    number: index + 1, title: `L${index + 1}`, chapter: "", state: index === 4 ? "missing" : "exported", text: "words",
  }));
  const titles = notebookSources({ title: "T", url: courseUrl, total: 12, lectures }).map(source => source.title);
  assert.equal(titles.length, 11);
  assert.deepEqual(titles.slice(0, 5), ["01. L1", "02. L2", "03. L3", "04. L4", "06. L6"]);
  assert.equal(titles.at(-1), "12. L12");
});
