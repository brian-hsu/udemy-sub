import test from "node:test";
import assert from "node:assert/strict";
import { fetchCaptions, isAllowedCaptionUrl, MAX_CAPTION_BYTES } from "../extension/background/captions.js";

const URL = "https://vtt-a.udemycdn.com/course/en_US/captions.vtt?signature=private";
const VTT = "WEBVTT\n\n00:01.000 --> 00:02.000\nHello world.\n";

test("caption URL allowlist rejects arbitrary destinations and non-VTT resources", () => {
  assert(isAllowedCaptionUrl(URL));
  assert(isAllowedCaptionUrl("https://www.udemy.com/captions.vtt"));
  assert(isAllowedCaptionUrl("https://vtt-a.udemycdn.com:443/captions.VTT"));
  for (const url of [null, {}, "https://udemycdn.com.evil.test/captions.vtt", "https://eviludemycdn.com/captions.vtt", "http://udemycdn.com/a.vtt", "https://secret@udemycdn.com/a.vtt", "https://udemycdn.com:8443/a.vtt", "https://udemycdn.com/clip.mp4", "file:///captions.vtt", " https://udemycdn.com/a.vtt"]) {
    assert.equal(isAllowedCaptionUrl(url), false);
  }
});

test("caption fetch omits credentials and referrer, rejects redirects and returns only VTT content", async () => {
  let calls = 0;
  const result = await fetchCaptions(URL, { fetchImpl: async (url, options) => {
    calls++;
    assert.equal(url, URL);
    assert.equal(options.credentials, "omit");
    assert.equal(options.referrerPolicy, "no-referrer");
    assert.equal(options.redirect, "error");
    assert(options.signal instanceof AbortSignal);
    return new Response(VTT, { headers: { "content-type": "text/vtt; charset=utf-8" } });
  } });
  assert.deepEqual(result, { ok: true, vtt: VTT });
  assert.equal(calls, 1);
  assert.equal((await fetchCaptions("https://evil.test/a.vtt", { fetchImpl: () => assert.fail("invalid URL must not fetch") })).code, "INVALID_CAPTION_URL");
});

test("caption loading rejects HTML, malformed UTF-8, HTTP failures and redirect metadata", async () => {
  for (const [response, expected] of [
    [new Response("Login", { headers: { "content-type": "text/html" } }), "INVALID_CAPTION_TYPE"],
    [new Response("not a caption", { headers: { "content-type": "text/plain" } }), "INVALID_CAPTION"],
    [new Response("bad", { status: 403 }), "CAPTION_HTTP_ERROR"],
    [new Response(new Uint8Array([0xff, 0xfe])), "INVALID_CAPTION"],
  ]) assert.equal((await fetchCaptions(URL, { fetchImpl: async () => response })).code, expected);
  const redirected = new Response(VTT);
  Object.defineProperty(redirected, "redirected", { value: true });
  assert.equal((await fetchCaptions(URL, { fetchImpl: async () => redirected })).code, "CAPTION_REDIRECT");
  const escaped = new Response(VTT);
  Object.defineProperty(escaped, "url", { value: "https://evil.test/a.vtt" });
  assert.equal((await fetchCaptions(URL, { fetchImpl: async () => escaped })).code, "CAPTION_REDIRECT");
});

test("caption fetch enforces declared and streamed byte limits", async () => {
  const oversizedHeader = new Response(VTT, { headers: { "content-length": String(MAX_CAPTION_BYTES + 1) } });
  assert.equal((await fetchCaptions(URL, { fetchImpl: async () => oversizedHeader })).code, "CAPTION_TOO_LARGE");
  let cancelled = false;
  const chunks = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("WEBVTT\n\n"));
      controller.enqueue(new Uint8Array(MAX_CAPTION_BYTES));
    },
    cancel() { cancelled = true; },
  });
  assert.equal((await fetchCaptions(URL, { fetchImpl: async () => new Response(chunks) })).code, "CAPTION_TOO_LARGE");
  assert(cancelled);
});

test("caption request timeout aborts and returns a safe error without echoing the signed URL", async () => {
  const result = await fetchCaptions(URL, { timeoutMs: 5, fetchImpl: (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
  }) });
  assert.equal(result.code, "CAPTION_TIMEOUT");
  assert(!JSON.stringify(result).includes("signature"));
});

test("caption body streaming timeout cancels a response that never finishes", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("WEBVTT\n\n")); },
    cancel() { cancelled = true; },
  });
  const result = await fetchCaptions(URL, { timeoutMs: 5, fetchImpl: async () => new Response(body) });
  assert.equal(result.code, "CAPTION_TIMEOUT");
  assert(cancelled);
});

test("caller can cancel a caption download without reporting a timeout", async () => {
  const controller = new AbortController();
  let started;
  const reading = new Promise(resolve => { started = resolve; });
  const pending = fetchCaptions(URL, { signal: controller.signal, fetchImpl: (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    started();
  }) });
  await reading;
  controller.abort();
  assert.equal((await pending).code, "CAPTION_ABORTED");
  assert.equal((await fetchCaptions(URL, { signal: controller.signal, fetchImpl: () => assert.fail("must not fetch after cancellation") })).code, "CAPTION_ABORTED");
});
