import test from "node:test";
import assert from "node:assert/strict";
import "../extension/shared.js";
import "../extension/content/helpers.js";

const { chooseEnglishTrack, isEnglishTrack, stripCueMarkup, cueText, pictureRect, upcomingTexts } = globalThis.UdemyCaption;

test("English track selection prefers the active English track and rejects contradictory language tags", () => {
  const disabled = { kind: "subtitles", language: "en-US", mode: "disabled" };
  const showing = { kind: "captions", language: "en", mode: "showing" };
  const french = { kind: "subtitles", language: "fr", label: "English", mode: "showing" };
  assert.equal(chooseEnglishTrack([french, disabled, showing]), showing);
  assert.equal(chooseEnglishTrack([french, disabled]), disabled);
  const hidden = { kind: "captions", language: "en", mode: "hidden" };
  assert.equal(chooseEnglishTrack([disabled, hidden], hidden), hidden);
  assert.equal(chooseEnglishTrack([disabled, hidden, showing], hidden), showing);
  assert.equal(chooseEnglishTrack([french]), null);
  assert.equal(isEnglishTrack({ language: "", label: "English [Auto]" }), true);
  assert.equal(isEnglishTrack({ language: "enochian" }), false);
});

test("metadata tracks and unknown languages are not treated as English subtitles", () => {
  assert.equal(chooseEnglishTrack([{ kind: "metadata", language: "en" }, { kind: "subtitles", language: "" }]), null);
});

test("cue cleanup strips WebVTT formatting, preserves comparison text, and normalizes whitespace", () => {
  assert.equal(stripCueMarkup('<v Brian><b>Hello</b> &amp; <c.green>world</c> <00:01.250>2 &lt; 3'), "Hello & world 2 < 3");
  assert.equal(cueText({ activeCues: [{ text: "One\n two" }, { text: "<i>three</i>" }] }), "One two three");
  assert.equal(cueText({ activeCues: null }), "");
});

test("native cue parser is preferred and failure falls back to plain cue text", () => {
  assert.equal(cueText({ activeCues: [{ getCueAsHTML: () => ({ textContent: "A < B" }) }] }), "A < B");
  assert.equal(cueText({ activeCues: [{ getCueAsHTML: () => { throw new Error("unsupported"); }, text: "<b>Safe</b>" }] }), "Safe");
});

test("subtitle placement follows the actual picture inside a letterboxed video", () => {
  const rect = { left: 10, top: 20, width: 800, height: 600, right: 810, bottom: 620 };
  assert.deepEqual(pictureRect(rect, 1920, 1080), { left: 10, top: 95, width: 800, height: 450, right: 810, bottom: 545 });
  assert.equal(pictureRect(rect, 0, 0), rect);
  assert.equal(pictureRect(rect, 1920, 1080, "cover"), rect);
});

test("lookahead includes the exact combined text displayed during overlapping cues", () => {
  const cues = [
    { startTime: 0, endTime: 4, text: "First" },
    { startTime: 2, endTime: 6, text: "Second" },
    { startTime: 10, endTime: 12, text: "Next" },
  ];
  assert.deepEqual(upcomingTexts(cues, 1), ["First", "First Second", "Second", "Next"]);
  assert.deepEqual(upcomingTexts(cues, 5), ["Second", "Next"]);
});

test("lookahead follows seeking, excludes distant cues, and bounds speculative work", () => {
  const cues = Array.from({ length: 100 }, (_, i) => ({ startTime: i * 5, endTime: i * 5 + 4, text: `Cue ${i}` }));
  assert.deepEqual(upcomingTexts(cues, 40, 3), ["Cue 8", "Cue 9", "Cue 10"]);
  assert.deepEqual(upcomingTexts(cues, 40, 12, 6), ["Cue 8", "Cue 9"]);
  assert.equal(upcomingTexts(cues, 0).length, 12);
  assert.deepEqual(upcomingTexts(cues, NaN), []);
});
