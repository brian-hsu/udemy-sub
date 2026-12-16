import test from "node:test";
import assert from "node:assert/strict";

test("service worker authorizes messages, honors stored settings, and broadcasts cache clearing", async () => {
  const previousChrome = globalThis.chrome;
  const previousFetch = globalThis.fetch;
  let onMessage;
  let onStorageChange;
  let onCommand;
  const session = {};
  const local = { settings: { enabled: false } };
  const id = "abcdefgh";
  globalThis.chrome = {
    runtime: { id, onMessage: { addListener: (listener) => { onMessage = listener; } } },
    commands: { onCommand: { addListener: (listener) => { onCommand = listener; } } },
    scripting: {
      executeScript: async ({ target, files }) => {
        assert.deepEqual(target, { tabId: 4 });
        assert.deepEqual(files, ["shared.js", "content/page-translation.js"]);
        return [{ documentId: "page-document" }];
      },
    },
    tabs: {
      get: async (id) => ({ id, url: "https://example.com/article" }),
      query: async (query) => {
        assert.deepEqual(query, { active: true, lastFocusedWindow: true });
        return [{ id: 4 }];
      },
      sendMessage: async (tabId, message, target) => {
        if (!hasPageListener && !target.documentId) throw new Error("No receiving end");
        pageActions.push([tabId, message, target]);
        return { ok: true };
      },
    },
    storage: {
      onChanged: { addListener: (listener) => { onStorageChange = listener; } },
      local: {
        get: async () => structuredClone(local),
        set: async (values) => Object.assign(local, structuredClone(values)),
      },
      session: {
        get: async (key) => ({ [key]: structuredClone(session[key]) }),
        set: async (values) => Object.assign(session, structuredClone(values)),
      },
    },
  };
  let hasPageListener = false;
  const pageActions = [];
  const requestLanguages = [];
  const batchRequests = [];
  let fetches = 0;
  globalThis.fetch = async (url, options) => {
    fetches += 1;
    const request = new URL(url);
    requestLanguages.push(request.searchParams.get("sl"));
    if (request.pathname === "/translate_a/t") {
      if (request.searchParams.get("sl") === "en") return Response.json(["字典介面"]);
      const texts = request.searchParams.getAll("q");
      batchRequests.push(texts);
      assert.equal(options.credentials, "omit");
      if (texts.includes("Missing result")) return Response.json([["缺少一段", "en"]]);
      if (texts.includes("Rate limited")) return new Response(null, { status: 429 });
      return Response.json(texts.map(text => [`譯文：${text}`, "en"]));
    }
    return Response.json([[["你好", "Hello"]]]);
  };
  const popup = { id, url: `chrome-extension://${id}/popup/popup.html`, tab: { id: 1 } };
  const content = { id, url: "https://www.udemy.com/course/example/", tab: { id: 2 } };
  const youtube = { id, url: "https://www.youtube.com/watch?v=test", tab: { id: 3 } };
  const appleTv = { id, url: "https://tv.apple.com/tw/movie/example", tab: { id: 4 } };
  const send = (message, sender = popup) => new Promise((resolve) => { onMessage(message, sender, resolve); });
  try {
    await import(`../extension/background/service-worker.js?test=${Date.now()}`);
    assert.equal(onMessage({ type: "GET_STATUS" }, popup, () => assert.fail("not a worker message")), false);
    assert.equal((await send({ type: "TRANSLATE", text: "Hello" }, content)).code, "DISABLED");
    assert.equal((await send({ type: "PREFETCH", context: "lecture-1", texts: ["Hello"] }, content)).code, "DISABLED");
    assert.equal((await send({ type: "LOAD_CAPTIONS", url: "https://vtt-a.udemycdn.com/en.vtt" }, content)).code, "DISABLED");
    assert.equal(fetches, 0);
    local.settings = { enabled: true };
    onStorageChange({ settings: { newValue: local.settings } }, "local");
    assert.equal((await send({ type: "LOAD_CAPTIONS", url: "https://attacker.test/en.vtt" }, content)).code, "INVALID_CAPTION_URL");
    assert.equal((await send({ type: "LOAD_CAPTIONS", url: "https://vtt-a.udemycdn.com/en.vtt" }, {
      ...content, url: "https://attacker.test/",
    })).code, "FORBIDDEN");
    assert.equal(fetches, 0);
    assert.equal((await send({ type: "TRANSLATE", text: "Hello" }, content)).text, "你好");
    assert.equal(fetches, 1);
    assert.deepEqual(await send({ type: "CACHE_STATS" }), { ok: true, count: 1 });
    assert.deepEqual(await send({ type: "PREFETCH", context: "lecture-1", texts: [" Hello ", "Hello"] }, content), {
      ok: true, results: [{ source: "Hello", text: "你好" }],
    });
    assert.equal(fetches, 1);
    assert.equal((await send({ type: "PREFETCH", context: "", texts: ["Hello"] }, content)).code, "INVALID_CONTEXT");
    assert.equal((await send({ type: "PREFETCH", context: "x".repeat(129), texts: ["Hello"] }, content)).code, "INVALID_CONTEXT");
    for (const texts of [null, [1], [" "], ["x".repeat(2001)], Array(13).fill("Hello")]) {
      assert.equal((await send({ type: "PREFETCH", context: "lecture-1", texts }, content)).code, "INVALID_TEXT");
    }
    assert.equal((await send({ type: "PREFETCH", context: "lecture-1", texts: ["Hello"] }, {
      ...content, url: "https://udemy.com.attacker.test/",
    })).code, "FORBIDDEN");
    assert.deepEqual(await send({ type: "CANCEL_PREFETCH", context: "lecture-1" }, content), { ok: true });
    assert.equal((await send({ type: "CANCEL_PREFETCH" }, content)).code, "INVALID_CONTEXT");
    assert.equal((await send({ type: "CLEAR_CACHE" }, content)).code, "FORBIDDEN");
    assert.deepEqual(await send({ type: "CLEAR_CACHE" }), { ok: true });
    assert.equal(typeof local.cacheRevision, "number");
    assert.deepEqual(await send({ type: "CACHE_STATS" }), { ok: true, count: 0 });
    local.settings = { enabled: true, translationProvider: "google2" };
    onStorageChange({ settings: { newValue: local.settings } }, "local");
    assert.equal((await send({ type: "TRANSLATE", text: "Hello", provider: "google" }, content)).text, "你好");
    local.settings = { enabled: true, translationProvider: "googledict" };
    onStorageChange({ settings: { newValue: local.settings } }, "local");
    assert.equal((await send({ type: "TRANSLATE", text: "Hello", provider: "google" }, content)).code, "SOURCE_CHANGED");
    assert.equal((await send({ type: "TRANSLATE", text: "Hello", provider: "googledict" }, content)).text, "字典介面");
    local.settings = { enabled: true, translationProvider: "google" };
    onStorageChange({ settings: { newValue: local.settings } }, "local");
    assert.equal((await send({ type: "TRANSLATE", text: "Hello", provider: "google" }, content)).text, "你好");

    assert.equal((await send({ type: "TRANSLATE", text: "Hello", site: "udemy" }, youtube)).code, "DISABLED");
    local.youtubeSettings = { enabled: true, translationProvider: "googledict" };
    onStorageChange({ youtubeSettings: { newValue: local.youtubeSettings } }, "local");
    assert.equal((await send({ type: "TRANSLATE", text: "Hello", provider: "google" }, youtube)).code, "SOURCE_CHANGED");
    assert.equal((await send({ type: "TRANSLATE", text: "Hello", provider: "googledict" }, youtube)).text, "字典介面");
    assert.equal((await send({ type: "LOAD_CAPTIONS", url: "https://vtt-a.udemycdn.com/en.vtt" }, youtube)).code, "INVALID_CAPTION_URL");
    assert.equal((await send({ type: "CLEAR_CACHE", site: "youtube" }, youtube)).code, "FORBIDDEN");
    assert.deepEqual(await send({ type: "CLEAR_CACHE", site: "youtube" }), { ok: true });
    assert.deepEqual(await send({ type: "CACHE_STATS", site: "youtube" }), { ok: true, count: 0 });
    assert.deepEqual(await send({ type: "CACHE_STATS", site: "udemy" }), { ok: true, count: 1 });
    local.settings = { enabled: false };
    onStorageChange({ settings: { newValue: local.settings } }, "local");
    assert.equal((await send({ type: "TRANSLATE", text: "Hello" }, content)).code, "DISABLED");
    assert.equal((await send({ type: "TRANSLATE", text: "Hello", provider: "googledict" }, youtube)).text, "字典介面");

    assert.equal((await send({ type: "TRANSLATE", text: "Hello" }, appleTv)).code, "DISABLED");
    local.appleTvSettings = { enabled: true, translationProvider: "googledict" };
    onStorageChange({ appleTvSettings: { newValue: local.appleTvSettings } }, "local");
    assert.equal((await send({ type: "TRANSLATE", text: "Hello" }, appleTv)).text, "字典介面");
    assert.deepEqual(await send({ type: "CACHE_STATS", site: "appleTv" }), { ok: true, count: 1 });
    assert.deepEqual(await send({ type: "CLEAR_CACHE", site: "appleTv" }), { ok: true });
    assert.deepEqual(await send({ type: "CACHE_STATS", site: "appleTv" }), { ok: true, count: 0 });
    assert.deepEqual(await send({ type: "CACHE_STATS", site: "youtube" }), { ok: true, count: 1 });

    const webPage = { id, url: "https://example.com/article", tab: { id: 4 }, frameId: 0, documentId: "page-document" };
    assert.equal((await send({ type: "SET_PAGE_TRANSLATION", tabId: 4, enabled: true }, webPage)).ok, false);
    const pageStatus = { type: "PAGE_TRANSLATION_STATUS", tabId: 4 };
    assert.equal((await send(pageStatus, webPage)).ok, false);
    assert.deepEqual(await send(pageStatus), { ok: true });
    assert.deepEqual(pageActions[0], [4, { type: "PAGE_TRANSLATION_STATUS" }, { documentId: "page-document" }]);
    assert.deepEqual(await send({ type: "SET_PAGE_TRANSLATION", tabId: 4, enabled: true }), { ok: true });
    assert.deepEqual(pageActions[1], [4, { type: "SET_PAGE_TRANSLATION", enabled: true }, { documentId: "page-document" }]);
    hasPageListener = true;
    onCommand("toggle-page-translation");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(pageActions[2], [4, { type: "SET_PAGE_TRANSLATION", enabled: undefined }, { frameId: 0 }]);

    const paragraph = { type: "TRANSLATE_PAGE_PARAGRAPH", text: "Hello" };
    for (const sender of [popup, { ...webPage, id: "other" }, { ...webPage, frameId: 1 }]) {
      assert.equal((await send(paragraph, sender)).ok, false);
    }
    assert.equal((await send({ ...paragraph, text: "x".repeat(901) }, webPage)).ok, false);
    assert.deepEqual(await send(paragraph, webPage), { ok: true, text: "你好", cached: false });
    assert.equal(requestLanguages.at(-1), "auto");
    assert.equal((await send(paragraph, webPage)).cached, true);

    const batch = { type: "TRANSLATE_PAGE_BATCH", runId: 1, texts: ["Headline", "Second paragraph", "Headline"] };
    for (const sender of [popup, { ...webPage, frameId: 1 }, { ...webPage, documentId: undefined }]) {
      assert.equal((await send(batch, sender)).ok, false);
    }
    for (const texts of [[], [null], Array(13).fill("Headline"), Array(2).fill("漢".repeat(900))]) {
      assert.equal((await send({ ...batch, texts }, webPage)).ok, false);
    }
    const translated = await send(batch, webPage);
    assert.deepEqual(batchRequests, [["Headline", "Second paragraph"]]);
    assert.deepEqual(translated.results.map(result => result.text), ["譯文：Headline", "譯文：Second paragraph", "譯文：Headline"]);
    assert.equal(requestLanguages.at(-1), "auto");
    assert((await send(batch, webPage)).results.every(result => result.cached));
    assert.equal((await send({ ...paragraph, text: "Headline" }, webPage)).text, "譯文：Headline");
    const fallback = await send({ ...batch, texts: ["Missing result", "Fall back to individual translation"] }, webPage);
    assert.deepEqual(fallback.results.map(result => result.text), ["你好", "你好"]);
    assert.equal(batchRequests.length, 2);
    const throttled = await send({ ...batch, texts: ["Rate limited", "Another blocked paragraph"] }, webPage);
    assert(throttled.results.every(result => !result.ok));
    const beforeCooldown = fetches;
    assert.equal((await send({ ...paragraph, text: "Skip network during cooldown" }, webPage)).ok, false);
    assert.equal(fetches, beforeCooldown);
  } finally {
    globalThis.chrome = previousChrome;
    globalThis.fetch = previousFetch;
  }
});
