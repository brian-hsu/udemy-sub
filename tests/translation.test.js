import test from "node:test";
import assert from "node:assert/strict";
import { createTranslator, parseTranslation, parseGoogleDictTranslation, parseMyMemoryTranslation, parseMicrosoftTranslation, isAllowedSender, CACHE_KEY, PROVIDER_NAMES } from "../extension/background/translation.js";
import "../extension/shared.js";

const reply = (translated = "你好", status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Headers(),
  json: async () => [[[translated, "Hello"]]],
});

function memoryStorage(initial = {}) {
  const state = structuredClone(initial);
  return {
    state,
    get: async (key) => ({ [key]: structuredClone(state[key]) }),
    set: async (values) => { Object.assign(state, structuredClone(values)); },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("Google subtitle sources isolate their session caches", async () => {
  const storage = memoryStorage();
  const first = createTranslator({ storage, minInterval: 0, fetchImpl: async () => reply("來源一") });
  const second = createTranslator({ storage, provider: "googledict", minInterval: 0, fetchImpl: async (url, options) => {
    const request = new URL(url);
    assert.equal(request.pathname, "/translate_a/t");
    assert.equal(request.searchParams.get("q"), 'A < B & "C"');
    assert.equal(options.method, "GET");
    return Response.json(["字典介面 <安全>"]);
  } });
  await first.translate('A < B & "C"');
  assert.equal((await second.translate('A < B & "C"')).text, "字典介面 <安全>");
  assert.equal((await first.translate('A < B & "C"')).text, "來源一");
  const restored = createTranslator({ storage, provider: "googledict", fetchImpl: () => assert.fail("must use provider-specific cache") });
  assert.equal((await restored.translate('A < B & "C"')).text, "字典介面 <安全>");
});

test("every cloud provider sends the selected subtitle language and targets Traditional Chinese", async () => {
  const { TRANSLATION_PROVIDERS, LOCAL_PROVIDER, CHATGPT_PROVIDER, LOCAL_TRANSLATION_PAIR } = globalThis.UdemyDual;
  assert.deepEqual(TRANSLATION_PROVIDERS.filter(name => name !== LOCAL_PROVIDER && name !== CHATGPT_PROVIDER), [...PROVIDER_NAMES]);
  assert.deepEqual(LOCAL_TRANSLATION_PAIR, { sourceLanguage: "en", targetLanguage: "zh-Hant" });
  for (const provider of PROVIDER_NAMES) {
    let request;
    const translator = createTranslator({ provider, minInterval: 0, fetchImpl: async (url, options) => {
      request = { url, options };
      throw new TypeError("offline");
    } });
    for (const [language, text] of [["en", "Hello"], ["ja", "こんにちは"], ["ko", "안녕하세요"]]) {
      await translator.translate(text, { language });
      const params = new URL(request.url).searchParams;
      const pair = params.get("langpair")?.split("|");
      assert.equal(params.get("sl") ?? params.get("from") ?? pair?.[0], language, provider);
      assert.equal(params.get("tl") ?? params.get("to") ?? pair?.[1], provider === "microsoft" ? "zh-Hant" : "zh-TW", provider);
      assert.equal(request.options.credentials, "omit");
      assert.equal(request.options.redirect, "error");
    }
  }
});

test("identical captions in different languages do not share pending or persisted translations", async () => {
  const storage = memoryStorage();
  const translator = createTranslator({ storage, minInterval: 0, fetchImpl: async url => {
    const language = new URL(url).searchParams.get("sl");
    return reply({ ja: "確認", ko: "驗證" }[language]);
  } });
  const caption = "確認";
  const languages = ["ja", "ko"];
  assert.deepEqual((await Promise.all(languages.map(language => translator.translate(caption, { language })))).map(r => r.text),
    ["確認", "驗證"]);
  const restored = createTranslator({ storage, fetchImpl: () => assert.fail("expected cached translations") });
  for (const [index, language] of languages.entries()) {
    assert.deepEqual(await restored.translate(caption, { language }),
      { ok: true, text: ["確認", "驗證"][index], cached: true });
  }
});

test("ChatGPT groups one video's speculative captions and caches them by original text", async () => {
  const calls = [];
  const translator = createTranslator({
    provider: "chatgpt", minInterval: 0,
    runBatch: async (texts, _signal, language) => {
      calls.push([language, texts]);
      return { ok: true, translations: texts.map(text => `繁中：${text}`) };
    },
  });
  const captions = [["ja", "最初"], ["ko", "처음"], ["ja", "次へ"]];
  const results = await Promise.all(captions.map(([language, text]) =>
    translator.translate(text, { priority: "prefetch", owner: "one-video", language })));
  assert.deepEqual(calls, [["ja", ["最初", "次へ"]], ["ko", ["처음"]]]);
  assert.deepEqual(results.map(result => result.text), ["繁中：最初", "繁中：처음", "繁中：次へ"]);
  assert.deepEqual(await translator.translate("次へ", { language: "ja" }), { ok: true, text: "繁中：次へ", cached: true });
  assert.equal(calls.length, 2);
});

test("cancelling a ChatGPT lookahead aborts the obsolete batch while preserving another owner", async () => {
  let signal;
  const translator = createTranslator({
    provider: "chatgpt", minInterval: 0,
    runBatch: async (_, requestedSignal) => {
      signal = requestedSignal;
      await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      return { ok: false, code: "CANCELLED" };
    },
  });
  const first = translator.translate("Upcoming", { priority: "prefetch", owner: "one" });
  const shared = translator.translate("Upcoming", { priority: "prefetch", owner: "two" });
  await tick();
  assert(signal);
  await translator.cancelPrefetch("one");
  assert.equal(signal.aborted, false);
  await translator.cancelPrefetch("two");
  assert.equal(signal.aborted, true);
  assert.equal((await first).code, "CANCELLED");
  assert.equal((await shared).code, "CANCELLED");
});

test("Microsoft Edge uses one keyless request and only accepts Traditional Chinese results", async () => {
  const payload = [{ translations: [{ to: "zh-Hans", text: "请储存文件。" }, { to: "zh-Hant", text: " 請儲存檔案。 " }] }];
  assert.equal(parseMicrosoftTranslation(payload), "請儲存檔案。");
  for (const value of [null, {}, [], [{ translations: [{ to: "zh-Hans", text: "简体" }] }],
    [{ translations: [{ to: "zh-Hant", text: "" }] }], [{ translations: [{ to: { toLowerCase: false }, text: "test" }] }]]) {
    assert.equal(parseMicrosoftTranslation(value), null);
  }
  let request;
  const storage = memoryStorage();
  const translator = createTranslator({ provider: "microsoft", storage, fetchImpl: async (url, options) => {
    request = { url: new URL(url), options };
    return { ok: true, json: async () => payload };
  } });
  assert.equal((await translator.translate(" Save the file. ")).text, "請儲存檔案。");
  assert.equal(request.url.origin + request.url.pathname, "https://edge.microsoft.com/translate/translatetext");
  assert.deepEqual(Object.fromEntries(request.url.searchParams), { from: "en", to: "zh-Hant", isEnterpriseClient: "false" });
  assert.equal(request.options.method, "POST");
  assert.deepEqual(request.options.headers, { "Content-Type": "application/json" });
  assert.deepEqual(JSON.parse(request.options.body), ["Save the file."]);
  assert.deepEqual(Object.keys(storage.state), [`${CACHE_KEY}:microsoft`]);
});

test("Google dictionary interface parses plain and detected-language shapes", async () => {
  assert.equal(parseGoogleDictTranslation(["打開終端機。"]), "打開終端機。");
  assert.equal(parseGoogleDictTranslation([["打開終端機。", "en"]]), "打開終端機。");
  for (const value of [null, {}, [], ["a", "b"], [null], [[null]], [" "]]) assert.equal(parseGoogleDictTranslation(value), null);
  let request;
  const translator = createTranslator({ provider: "googledict", minInterval: 0, fetchImpl: async (url) => {
    request = new URL(url);
    return { ok: true, status: 200, json: async () => ["你好 \u003C 世界"] };
  } });
  assert.equal((await translator.translate("Hello < world")).text, "你好 \u003C 世界");
  assert.equal(request.origin + request.pathname, "https://translate.googleapis.com/translate_a/t");
  assert.equal(request.searchParams.get("client"), "dict-chrome-ex");
  assert.equal(request.searchParams.get("q"), "Hello < world");
});

test("MyMemory parses replies, honors its byte limit and treats exhausted quota as rate limiting", async () => {
  const ok = (translatedText, extra = {}) => ({ responseStatus: 200, responseData: { translatedText }, quotaFinished: false, ...extra });
  assert.equal(parseMyMemoryTranslation(ok("如果 a &lt; b&#39;s")), "如果 a < b's");
  for (const value of [null, {}, ok(" "), { responseStatus: 403, responseData: { translatedText: "x" } }, ok("MYMEMORY WARNING: YOU USED ALL")]) {
    assert.equal(parseMyMemoryTranslation(value), null);
  }
  let calls = 0;
  let request;
  let body = ok("開啟終端機。");
  const translator = createTranslator({ provider: "mymemory", minInterval: 0, fetchImpl: async (url) => {
    calls += 1;
    request = new URL(url);
    return { ok: true, status: 200, json: async () => body };
  } });
  assert.equal((await translator.translate("Open the terminal.")).text, "開啟終端機。");
  assert.equal(request.origin + request.pathname, "https://api.mymemory.translated.net/get");
  assert.equal(request.searchParams.get("langpair"), "en|zh-TW");
  assert.equal(request.searchParams.has("de"), false, "never sends an e-mail address");
  assert.equal((await translator.translate("é".repeat(251))).code, "INVALID_TEXT");
  assert.equal(calls, 1);
  body = ok("MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY", { quotaFinished: true, responseStatus: 429 });
  assert.equal((await translator.translate("Second line")).code, "RATE_LIMITED");
  assert.equal((await translator.translate("Third line")).code, "RATE_LIMITED");
  assert.equal(calls, 2);
});

test("translation parser joins sentence fragments and rejects malformed payloads", () => {
  assert.equal(parseTranslation([[["你好", "Hello"], ["世界", "world"]]]), "你好世界");
  for (const value of [null, {}, [], [[]], [[[null]]], [[["   "]]], [[["x".repeat(8001)]]]]) {
    assert.equal(parseTranslation(value), null);
  }
});

test("sender validation only accepts this extension or supported HTTPS sites", () => {
  const id = "abc123";
  assert.equal(isAllowedSender({ id, url: "https://www.udemy.com/course/test/", tab: { id: 2 } }, id), true);
  assert.equal(isAllowedSender({ id, url: "https://business.udemy.com/course/test/", tab: {} }, id), true);
  assert.equal(isAllowedSender({ id, url: "https://www.youtube.com/watch?v=test", tab: { id: 3 } }, id), true);
  assert.equal(isAllowedSender({ id, url: `chrome-extension://${id}/popup/popup.html` }, id, { extensionOnly: true }), true);
  assert.equal(isAllowedSender({ id, url: `chrome-extension://${id}/popup/popup.html`, tab: { id: 2 } }, id, { extensionOnly: true }), true);
  for (const sender of [
    { id: "bad", url: "https://www.udemy.com/", tab: {} },
    { id, url: "https://www.udemy.com.evil.test/", tab: {} },
    { id, url: "https://www.youtube.com.evil.test/", tab: {} },
    { id, url: "http://www.udemy.com/", tab: {} },
    { id, url: "https://www.udemy.com/" },
    { id, url: "https://evil.test/", tab: {} },
    { id, url: "invalid" },
  ]) assert.equal(isAllowedSender(sender, id), false);
  assert.equal(isAllowedSender({ id, url: "https://www.udemy.com/", tab: {} }, id, { extensionOnly: true }), false);
});

test("only the fixed Google endpoint receives normalized captions, without credentials", async () => {
  let request;
  const translator = createTranslator({ minInterval: 0, fetchImpl: async (url, options) => {
    request = { url: new URL(url), options };
    return reply();
  } });
  assert.deepEqual(await translator.translate(" Hello\n world "), { ok: true, text: "你好", cached: false });
  assert.equal(request.url.origin, "https://translate.googleapis.com");
  assert.equal(request.url.pathname, "/translate_a/single");
  assert.equal(request.url.searchParams.get("q"), "Hello world");
  assert.equal(request.url.searchParams.get("tl"), "zh-TW");
  assert.equal(request.url.searchParams.get("sl"), "en");
  assert.equal(request.options.credentials, "omit");
  assert.equal(request.options.referrerPolicy, "no-referrer");
});

test("deduplicates concurrent captions, caches results and restores session cache", async () => {
  let calls = 0;
  let resolveFetch;
  const storage = memoryStorage();
  const translator = createTranslator({ storage, minInterval: 0, fetchImpl: () => {
    calls += 1;
    return new Promise((resolve) => { resolveFetch = resolve; });
  } });
  const a = translator.translate("Hello");
  const b = translator.translate(" Hello ");
  await tick();
  assert.equal(calls, 1);
  resolveFetch(reply());
  assert.deepEqual(await a, await b);
  assert.equal((await translator.translate("Hello")).cached, true);
  assert.equal(calls, 1);
  const restored = createTranslator({ storage, fetchImpl: () => assert.fail("cached captions must not fetch") });
  assert.equal((await restored.translate("Hello")).text, "你好");
  assert.deepEqual(await restored.cacheStats(), { ok: true, count: 1 });
});

test("bounds cache and evicts the least recently used caption", async () => {
  const storage = memoryStorage();
  const translator = createTranslator({ storage, minInterval: 0, cacheLimit: 2, fetchImpl: async () => reply() });
  await translator.translate("one");
  await translator.translate("two");
  await translator.translate("one");
  await translator.translate("three");
  assert.deepEqual(storage.state[CACHE_KEY].entries.map(([text]) => text), ["one", "three"]);
  assert.deepEqual(await translator.cacheStats(), { ok: true, count: 2 });
});

test("ignores malformed and expired persisted cache entries", async () => {
  const at = 100000000;
  const storage = memoryStorage({ [CACHE_KEY]: { version: 1, entries: [
    ["expired", "舊", at - 90000000], ["future", "未來", at + 1], ["valid", "有效", at],
    [false, "wrong", at], ["missing"],
  ] } });
  const translator = createTranslator({ storage, now: () => at });
  assert.deepEqual(await translator.cacheStats(), { ok: true, count: 1 });
  assert.equal((await translator.translate("valid")).cached, true);
});

test("clear cache cannot be undone by an older in-flight response", async () => {
  let resolveFetch;
  const storage = memoryStorage();
  const translator = createTranslator({ storage, minInterval: 0, fetchImpl: () => new Promise((resolve) => { resolveFetch = resolve; }) });
  const result = translator.translate("Hello");
  await tick();
  await translator.clearCache();
  resolveFetch(reply());
  assert.equal((await result).ok, true);
  assert.deepEqual(await translator.cacheStats(), { ok: true, count: 0 });
  assert.deepEqual(storage.state[CACHE_KEY].entries, []);
});

test("rate limiting blocks subsequent network requests until cooldown expires", async () => {
  let at = 100;
  let calls = 0;
  const translator = createTranslator({ now: () => at, minInterval: 0, fetchImpl: async () => {
    calls += 1;
    return calls === 1 ? reply("", 429) : reply();
  } });
  assert.equal((await translator.translate("one")).code, "RATE_LIMITED");
  assert.equal((await translator.translate("two")).code, "RATE_LIMITED");
  assert.equal(calls, 1);
  at += 60001;
  assert.equal((await translator.translate("two")).ok, true);
  assert.equal(calls, 2);
});

test("reports blocked, HTTP, malformed, offline and timeout failures", async () => {
  const cases = [
    [async () => reply("", 403), "SERVICE_BLOCKED"],
    [async () => reply("", 503), "HTTP_ERROR"],
    [async () => ({ ...reply(), json: async () => ({}) }), "INVALID_RESPONSE"],
    [async () => { throw new TypeError("network"); }, "NETWORK_ERROR"],
    [async () => { throw new DOMException("aborted", "AbortError"); }, "TIMEOUT"],
  ];
  for (const [fetchImpl, code] of cases) {
    assert.equal((await createTranslator({ fetchImpl }).translate("Hello")).code, code);
  }
});

test("request deadline aborts a stalled request and releases the queue", async () => {
  const translator = createTranslator({ requestTimeout: 5, minInterval: 0, fetchImpl: async (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  }) });
  assert.equal((await translator.translate("Hello")).code, "TIMEOUT");
});

test("invalid captions never reach the translation endpoint", async () => {
  const translator = createTranslator({ fetchImpl: () => assert.fail("must not fetch") });
  for (const text of [null, {}, "", "  \n  ", "x".repeat(2001)]) {
    assert.equal((await translator.translate(text)).code, "INVALID_TEXT");
  }
});

test("disabling cancels queued and in-flight translations and prevents new requests", async () => {
  let calls = 0;
  const translator = createTranslator({ maxConcurrent: 1, minInterval: 0, fetchImpl: async (_url, { signal }) => {
    calls += 1;
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
  } });
  const a = translator.translate("one");
  const b = translator.translate("two");
  await tick();
  translator.setEnabled(false);
  assert.equal((await a).code, "DISABLED");
  assert.equal((await b).code, "DISABLED");
  assert.equal((await translator.translate("three")).code, "DISABLED");
  assert.equal(calls, 1);
});

test("request starts are spaced and concurrency and queued work are bounded", async () => {
  let at = 0;
  const starts = [];
  const responses = [];
  const translator = createTranslator({
    now: () => at,
    sleep: async (ms) => { at += ms; },
    maxConcurrent: 2,
    maxQueue: 2,
    minInterval: 350,
    fetchImpl: () => {
      starts.push(at);
      return new Promise((resolve) => responses.push(resolve));
    },
  });
  const one = translator.translate("one");
  const two = translator.translate("two");
  await tick();
  const three = translator.translate("three");
  const four = translator.translate("four");
  const five = translator.translate("five");
  assert.equal((await five).code, "QUEUE_FULL");
  assert.deepEqual(starts, [0, 350]);
  responses[0](reply());
  await one;
  await tick();
  assert.deepEqual(starts, [0, 350, 700]);
  responses[1](reply());
  await two;
  await tick();
  assert.deepEqual(starts, [0, 350, 700, 1050]);
  responses[2](reply());
  responses[3](reply());
  await Promise.all([three, four]);
});

test("a request disabled and reenabled before settling cannot publish or cache a late result", async () => {
  let resolveFetch;
  const translator = createTranslator({ minInterval: 0, fetchImpl: () => new Promise((resolve) => { resolveFetch = resolve; }) });
  const result = translator.translate("Hello");
  await tick();
  translator.setEnabled(false);
  translator.setEnabled(true);
  resolveFetch(reply());
  assert.equal((await result).code, "DISABLED");
  assert.equal((await translator.cacheStats()).count, 0);
});

test("storage failures do not prevent successful translations", async () => {
  const translator = createTranslator({
    minInterval: 0,
    storage: { get: async () => { throw new Error("unavailable"); }, set: async () => { throw new Error("full"); } },
    fetchImpl: async () => reply(),
  });
  assert.equal((await translator.translate("Hello")).ok, true);
  assert.equal((await translator.translate("Hello")).cached, true);
});

function heldTranslator(options = {}) {
  const starts = [];
  const releases = new Map();
  const translator = createTranslator({ minInterval: 0, ...options, fetchImpl: (url, { signal }) => {
    const text = new URL(url).searchParams.get("q");
    starts.push(text);
    return new Promise((resolve, reject) => {
      releases.set(text, () => resolve(reply(`譯文：${text}`)));
      signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    });
  } });
  return { translator, starts, release: (text) => {
    assert(releases.has(text), `No request started for ${text}`);
    releases.get(text)();
  } };
}

test("one speculative request reserves capacity for the current subtitle", async () => {
  const { translator, starts, release } = heldTranslator();
  const first = translator.translate("future one", { priority: "prefetch", owner: "lecture" });
  const second = translator.translate("future two", { priority: "prefetch", owner: "lecture" });
  await tick();
  assert.deepEqual(starts, ["future one"]);
  const current = translator.translate("current");
  await tick();
  assert.deepEqual(starts, ["future one", "current"]);
  release("current");
  await current;
  await tick();
  assert.deepEqual(starts, ["future one", "current"]);
  release("future one");
  await first;
  await tick();
  assert.deepEqual(starts, ["future one", "current", "future two"]);
  release("future two");
  await second;
});

test("foreground promotion starts an already queued speculative subtitle without duplicate requests", async () => {
  const { translator, starts, release } = heldTranslator();
  const first = translator.translate("ahead", { priority: "prefetch", owner: "old" });
  const prefetched = translator.translate("now", { priority: "prefetch", owner: "old" });
  await tick();
  const current = translator.translate("now");
  await tick();
  assert.deepEqual(starts, ["ahead", "now"]);
  await translator.cancelPrefetch("old");
  release("now");
  assert.deepEqual(await prefetched, await current);
  release("ahead");
  await first;
  assert.equal(starts.filter((text) => text === "now").length, 1);
});

test("promoting an active prefetch allows one next speculative request while preserving the concurrency limit", async () => {
  const { translator, starts, release } = heldTranslator();
  const first = translator.translate("first", { priority: "prefetch", owner: "lecture" });
  const second = translator.translate("second", { priority: "prefetch", owner: "lecture" });
  const third = translator.translate("third", { priority: "prefetch", owner: "lecture" });
  await tick();
  const current = translator.translate("first");
  await tick();
  assert.deepEqual(starts, ["first", "second"]);
  release("first");
  assert.deepEqual(await first, await current);
  await tick();
  assert.deepEqual(starts, ["first", "second"]);
  release("second");
  await second;
  await tick();
  assert.deepEqual(starts, ["first", "second", "third"]);
  release("third");
  await third;
});

test("current subtitles evict the farthest queued prefetch when the bounded queue is full", async () => {
  const { translator, starts, release } = heldTranslator({ maxQueue: 2 });
  const first = translator.translate("first", { priority: "prefetch", owner: "lecture" });
  await tick();
  const nearer = translator.translate("nearer", { priority: "prefetch", owner: "lecture" });
  const farther = translator.translate("farther", { priority: "prefetch", owner: "lecture" });
  await tick();
  const current = translator.translate("current");
  assert.equal((await farther).code, "CANCELLED");
  await tick();
  assert.deepEqual(starts, ["first", "current"]);
  release("first");
  await first;
  await tick();
  assert.deepEqual(starts, ["first", "current", "nearer"]);
  release("current");
  release("nearer");
  await Promise.all([current, nearer]);
});

test("canceling one lecture removes only its unshared queued work", async () => {
  const { translator, starts, release } = heldTranslator();
  const active = translator.translate("active", { priority: "prefetch", owner: "old" });
  const sharedOld = translator.translate("shared", { priority: "prefetch", owner: "old" });
  const sharedNew = translator.translate("shared", { priority: "prefetch", owner: "new" });
  const obsolete = translator.translate("obsolete", { priority: "prefetch", owner: "old" });
  const other = translator.translate("other", { priority: "prefetch", owner: "other-tab" });
  await tick();
  await translator.cancelPrefetch("old");
  assert.equal((await obsolete).code, "CANCELLED");
  assert.deepEqual(starts, ["active"]);
  release("active");
  await active;
  await tick();
  assert.deepEqual(starts, ["active", "shared"]);
  release("shared");
  assert.deepEqual(await sharedOld, await sharedNew);
  await tick();
  assert.deepEqual(starts, ["active", "shared", "other"]);
  release("other");
  await other;
});

test("a canceled queued caption can immediately be requested again for the foreground", async () => {
  const { translator, starts, release } = heldTranslator();
  const active = translator.translate("active", { priority: "prefetch", owner: "old" });
  const obsolete = translator.translate("same caption", { priority: "prefetch", owner: "old" });
  await tick();
  await translator.cancelPrefetch("old");
  assert.equal((await obsolete).code, "CANCELLED");
  const current = translator.translate("same caption");
  await tick();
  assert.deepEqual(starts, ["active", "same caption"]);
  release("same caption");
  assert.equal((await current).ok, true);
  release("active");
  await active;
});
