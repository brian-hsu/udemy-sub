import "../shared.js";

const { normalizeCaption, siteFromUrl, CAPTION_LANGUAGES } = globalThis.UdemyDual;
export const CACHE_KEY = "udemyDualTranslationCacheV1";
const MAX_TEXT = 2000;
const CACHE_TTL = 24 * 60 * 60 * 1000;

function failure(code, error) {
  return { ok: false, code, error };
}

const DISABLED = () => failure("DISABLED", "雙字幕已關閉。");
const INVALID = () => failure("INVALID_TEXT", "字幕內容為空或過長，無法翻譯。");
const CANCELLED = () => failure("CANCELLED", "已取消不再需要的預先翻譯。");
const BUSY = () => failure("QUEUE_FULL", "字幕翻譯忙碌中，請稍候；原文字幕仍可使用。");

export function isAllowedSender(sender, extensionId, { extensionOnly = false } = {}) {
  if (!sender || sender.id !== extensionId || typeof sender.url !== "string") return false;
  try {
    const url = new URL(sender.url);
    if (url.protocol === "chrome-extension:" && url.hostname === extensionId) return true;
    return !extensionOnly && Boolean(sender.tab) && siteFromUrl(url) !== null;
  } catch {
    return false;
  }
}

export function parseTranslation(payload) {
  if (!Array.isArray(payload) || !Array.isArray(payload[0]) || !payload[0].length) return null;
  const parts = payload[0];
  if (!parts.every((part) => Array.isArray(part) && typeof part[0] === "string")) return null;
  const text = normalizeCaption(parts.map((part) => part[0]).join(""));
  return text && text.length <= MAX_TEXT * 4 ? text : null;
}

function decodeEntities(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity) => {
    const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
    if (entity[0] !== "#") return named[entity.toLowerCase()];
    const point = /^#x/i.test(entity) ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : match;
  });
}

// Chrome dictionary client: ["譯文"] for a fixed source language, or [["譯文", "en"]] when detected.
export function parseGoogleDictTranslation(payload) {
  if (!Array.isArray(payload) || payload.length !== 1) return null;
  const item = Array.isArray(payload[0]) ? payload[0][0] : payload[0];
  if (typeof item !== "string") return null;
  const text = normalizeCaption(item);
  return text && text.length <= MAX_TEXT * 4 ? text : null;
}

export function googleDictUrl(texts, sourceLanguage) {
  const url = new URL("https://translate.googleapis.com/translate_a/t");
  const params = new URLSearchParams({ client: "dict-chrome-ex", sl: sourceLanguage, tl: "zh-TW" });
  for (const text of texts) params.append("q", text);
  url.search = params;
  return url.href;
}

export function parseMyMemoryTranslation(payload) {
  if (!payload || typeof payload !== "object" || Number(payload.responseStatus) !== 200) return null;
  const raw = payload.responseData?.translatedText;
  if (typeof raw !== "string" || /^MYMEMORY WARNING/i.test(raw)) return null;
  const text = normalizeCaption(decodeEntities(raw));
  return text && text.length <= MAX_TEXT * 4 ? text : null;
}

export function isMyMemoryQuotaExceeded(payload) {
  return Boolean(payload?.quotaFinished) || Number(payload?.responseStatus) === 429
    || /^MYMEMORY WARNING/i.test(payload?.responseData?.translatedText ?? "");
}

export function parseMicrosoftTranslation(payload) {
  if (!Array.isArray(payload) || payload.length !== 1 || !Array.isArray(payload[0]?.translations)) return null;
  const result = payload[0].translations.find(item => typeof item?.to === "string" && item.to.toLowerCase() === "zh-hant");
  const text = normalizeCaption(result?.text);
  return text && text.length <= MAX_TEXT * 4 ? text : null;
}

// MyMemory rejects queries over 500 bytes of UTF-8.
const MYMEMORY_MAX_BYTES = 500;

const PROVIDERS = {
  google: {
    cacheSuffix: "",
    build: (text, sourceLanguage) => {
      const url = new URL("https://translate.googleapis.com/translate_a/single");
      url.search = new URLSearchParams({ client: "gtx", sl: sourceLanguage, tl: "zh-TW", dt: "t", q: text });
      return { url: url.href, init: { method: "GET" } };
    },
    parse: parseTranslation,
  },
  googledict: {
    cacheSuffix: ":googledict",
    build: (text, language) => ({ url: googleDictUrl([text], language), init: { method: "GET" } }),
    parse: parseGoogleDictTranslation,
  },
  mymemory: {
    cacheSuffix: ":mymemory",
    maxBytes: MYMEMORY_MAX_BYTES,
    build: (text, language) => {
      const url = new URL("https://api.mymemory.translated.net/get");
      url.search = new URLSearchParams({ q: text, langpair: `${language}|zh-TW` });
      return { url: url.href, init: { method: "GET" } };
    },
    parse: parseMyMemoryTranslation,
    quotaExceeded: isMyMemoryQuotaExceeded,
  },
  microsoft: {
    cacheSuffix: ":microsoft",
    build: (text, language) => {
      const url = new URL("https://edge.microsoft.com/translate/translatetext");
      url.search = new URLSearchParams({ from: language, to: "zh-Hant", isEnterpriseClient: "false" });
      return {
        url: url.href,
        init: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify([text]),
        },
      };
    },
    parse: parseMicrosoftTranslation,
  },
};

export const PROVIDER_NAMES = Object.freeze(Object.keys(PROVIDERS));

export function createTranslator({
  fetchImpl = (...args) => globalThis.fetch(...args),
  storage,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  requestTimeout = 10000,
  minInterval = 350,
  maxConcurrent = 2,
  maxPrefetch = 1,
  maxQueue = 16,
  cacheLimit = 500,
  scheduleTimeout = setTimeout,
  cancelTimeout = clearTimeout,
  provider = "google",
  sourceLanguage = "en",
  cachePrefix = CACHE_KEY,
  runBatch,
} = {}) {
  const spec = runBatch ? { cacheSuffix: `:${provider}` } : Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : null;
  if (!spec) throw new TypeError("Unknown translation provider");
  const cacheKey = `${cachePrefix}${spec.cacheSuffix}`;
  const textKey = (text, language) => language === sourceLanguage && !text.includes("\0") ? text : `${language}\0${text}`;
  const cache = new Map();
  const pending = new Map();
  const queue = [];
  const controllers = new Set();
  let enabled = true;
  let generation = 0;
  let enabledGeneration = 0;
  let active = 0;
  let activePrefetch = 0;
  let pumping = false;
  let nextStart = 0;
  let cooldownUntil = 0;
  let persistChain = Promise.resolve();

  function trimCache() {
    for (const [text, entry] of cache) {
      if (now() - entry.at > CACHE_TTL) cache.delete(text);
    }
    while (cache.size > cacheLimit) cache.delete(cache.keys().next().value);
  }

  const ready = (async () => {
    try {
      const data = await storage?.get(cacheKey);
      const saved = data?.[cacheKey];
      if (saved?.version !== 1 || !Array.isArray(saved.entries)) return;
      for (const entry of saved.entries.slice(-cacheLimit)) {
        if (!Array.isArray(entry) || entry.length !== 3) continue;
        const [text, translated, at] = entry;
        if (typeof text !== "string" || !text || text.length > MAX_TEXT + 5
          || typeof translated !== "string" || !translated || translated.length > MAX_TEXT * 4
          || !Number.isFinite(at) || at > now() || now() - at > CACHE_TTL) continue;
        cache.set(text, { text: translated, at });
      }
      trimCache();
    } catch {
      // A storage error must not stop live subtitles.
    }
  })();

  function persist() {
    const snapshot = [...cache].map(([text, value]) => [text, value.text, value.at]);
    persistChain = persistChain.catch(() => {}).then(() => storage?.set({
      [cacheKey]: { version: 1, entries: snapshot },
    })).catch(() => {});
    return persistChain;
  }

  function cooldownFailure() {
    return {
      ...failure("RATE_LIMITED", "翻譯服務暫時限制請求，請稍候約一分鐘；原文字幕仍可使用。"),
      retryAfterMs: Math.max(0, cooldownUntil - now()),
    };
  }

  async function request({ text, language, key, generation: requestGeneration, enabledGeneration: requestEnabledGeneration }) {
    const isDisabled = () => !enabled || requestEnabledGeneration !== enabledGeneration;
    if (isDisabled()) return DISABLED();
    if (now() < cooldownUntil) return cooldownFailure();
    if (spec.maxBytes && new TextEncoder().encode(text).length > spec.maxBytes) {
      return failure("INVALID_TEXT", "這句字幕超過此翻譯來源的長度上限，請改用其他來源。");
    }
    const controller = new AbortController();
    controllers.add(controller);
    const timeout = scheduleTimeout(() => controller.abort(), requestTimeout);
    try {
      const { url, init } = spec.build(text, language);
      const response = await fetchImpl(url, {
        ...init,
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        signal: controller.signal,
        redirect: "error",
      });
      if (isDisabled()) return DISABLED();
      if (response.status === 429) {
        const retryAfter = Number(response.headers?.get("retry-after"));
        const delay = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(300, Math.max(60, retryAfter)) * 1000 : 60000;
        cooldownUntil = now() + delay;
        return cooldownFailure();
      }
      if (response.status === 403) {
        cooldownUntil = now() + 60000;
        return failure("SERVICE_BLOCKED", "免金鑰翻譯服務暫時拒絕存取，請稍後再試；原文字幕仍可使用。");
      }
      if (!response.ok) return failure("HTTP_ERROR", `翻譯服務暫時無法使用（${response.status}），請稍後再試。`);
      const payload = await response.json();
      if (isDisabled()) return DISABLED();
      if (spec.quotaExceeded?.(payload)) {
        cooldownUntil = now() + 10 * 60000;
        return failure("RATE_LIMITED", "此翻譯來源今日免費額度已用完，請改用其他來源；原文字幕仍可使用。");
      }
      const translated = spec.parse(payload);
      if (!translated) return failure("INVALID_RESPONSE", "翻譯服務回傳的內容無法辨識，請稍後再試。");
      if (requestGeneration === generation) {
        cache.delete(key);
        cache.set(key, { text: translated, at: now() });
        trimCache();
        await persist();
      }
      if (isDisabled()) return DISABLED();
      return { ok: true, text: translated, cached: false };
    } catch (error) {
      if (isDisabled()) return DISABLED();
      if (error?.name === "AbortError" || controller.signal.aborted) {
        return failure("TIMEOUT", "翻譯連線逾時，請確認網路後重試；原文字幕仍可使用。");
      }
      if (error instanceof SyntaxError) return failure("INVALID_RESPONSE", "翻譯服務回傳的內容無法辨識，請稍後再試。");
      return failure("NETWORK_ERROR", "無法連線到翻譯服務，請確認網路；原文字幕仍可使用。");
    } finally {
      cancelTimeout(timeout);
      controllers.delete(controller);
    }
  }

  function finish(job, result) {
    if (pending.get(job.key) === job) pending.delete(job.key);
    job.resolve(result);
  }

  async function requestBatch(jobs) {
    const controller = new AbortController();
    controllers.add(controller);
    const batch = { jobs, controller };
    for (const job of jobs) job.batch = batch;
    try {
      const result = await runBatch(jobs.map(job => job.text), controller.signal, jobs[0].language);
      if (!enabled || jobs[0].enabledGeneration !== enabledGeneration) return jobs.map(DISABLED);
      if (controller.signal.aborted) return jobs.map(CANCELLED);
      if (!result?.ok) {
        if (result?.code === "TEMPORARY" || result?.code === "TIMEOUT") cooldownUntil = now() + 30000;
        if (result?.code === "SERVICE_BLOCKED" || result?.code === "RATE_LIMITED") {
          cooldownUntil = Math.max(cooldownUntil, now() + (result.retryAfterMs ?? 60000));
        }
        return jobs.map(() => result || failure("NETWORK_ERROR", "ChatGPT 翻譯暫時無法使用。"));
      }
      if (!Array.isArray(result.translations) || result.translations.length !== jobs.length) {
        return jobs.map(() => failure("INVALID_RESPONSE", "ChatGPT 回傳的譯文無法配對到字幕。"));
      }
      const results = jobs.map((job, index) => {
        const translated = normalizeCaption(result.translations[index]);
        if (!translated || translated.length > MAX_TEXT * 4) return failure("INVALID_RESPONSE", "ChatGPT 回傳的譯文無法辨識。");
        if (job.generation === generation) {
          cache.delete(job.key);
          cache.set(job.key, { text: translated, at: now() });
        }
        return { ok: true, text: translated, cached: false };
      });
      trimCache();
      return results;
    } finally {
      controllers.delete(controller);
    }
  }

  function takeBatch(first) {
    const jobs = [first];
    if (!runBatch || first.priority !== "prefetch") return jobs;
    const owner = first.owners.values().next().value;
    for (let index = 0; index < queue.length && jobs.length < 12;) {
      const job = queue[index];
      if (job.priority === "prefetch" && job.language === first.language && job.owners.has(owner)) jobs.push(queue.splice(index, 1)[0]);
      else index += 1;
    }
    return jobs;
  }

  function nextJobIndex() {
    const foreground = queue.findIndex((job) => job.priority === "foreground");
    if (foreground !== -1) return foreground;
    return activePrefetch < maxPrefetch ? 0 : -1;
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length && active < maxConcurrent) {
        if (!enabled || now() < cooldownUntil) {
          for (const job of queue.splice(0)) finish(job, enabled ? cooldownFailure() : DISABLED());
          break;
        }
        if (nextJobIndex() === -1) break;
        if (nextStart > now()) await sleep(nextStart - now());
        if (!queue.length) break;
        if (!enabled || now() < cooldownUntil) continue;
        const index = nextJobIndex();
        if (index === -1) break;
        const [job] = queue.splice(index, 1);
        const jobs = takeBatch(job);
        for (const item of jobs) item.started = true;
        job.speculative = job.priority === "prefetch";
        if (job.speculative) activePrefetch += 1;
        active += 1;
        nextStart = now() + minInterval;
        const result = runBatch ? requestBatch(jobs) : request(job).then(item => [item]);
        result
          .then((results) => jobs.forEach((item, index) => finish(item, results[index])), () => {
            for (const item of jobs) finish(item, failure("NETWORK_ERROR", "翻譯暫時無法使用，請稍後再試。"));
          })
          .finally(() => {
            active -= 1;
            if (job.speculative) activePrefetch -= 1;
            void pump();
          });
      }
    } finally {
      pumping = false;
    }
  }

  async function translate(rawText, { priority = "foreground", owner = "default", language = sourceLanguage } = {}) {
    await ready;
    if (!enabled) return DISABLED();
    if (typeof rawText !== "string" || rawText.length > MAX_TEXT) return INVALID();
    if (typeof language !== "string" || (language !== sourceLanguage && !Object.hasOwn(CAPTION_LANGUAGES, language))) {
      return failure("INVALID_LANGUAGE", "這個字幕語言目前不支援翻譯。");
    }
    const text = normalizeCaption(rawText);
    if (!text || text.length > MAX_TEXT) return INVALID();
    const key = textKey(text, language);
    trimCache();
    const found = cache.get(key);
    if (found) {
      cache.delete(key);
      cache.set(key, found);
      return { ok: true, text: found.text, cached: true };
    }
    const speculative = priority === "prefetch";
    const existing = pending.get(key);
    if (existing) {
      if (!speculative && existing.priority === "prefetch") {
        existing.priority = "foreground";
        if (existing.speculative && !runBatch) {
          existing.speculative = false;
          activePrefetch -= 1;
        }
        void pump();
      } else if (speculative && existing.priority === "prefetch") {
        if (existing.owners.size >= 64 && !existing.owners.has(owner)) return BUSY();
        existing.owners.add(owner);
      }
      return existing.promise;
    }
    if (now() < cooldownUntil) return cooldownFailure();
    if (queue.length >= maxQueue) {
      const replace = speculative ? -1 : queue.findLastIndex((job) => job.priority === "prefetch");
      if (replace === -1) return BUSY();
      const [discarded] = queue.splice(replace, 1);
      finish(discarded, CANCELLED());
    }
    let resolveJob;
    const result = new Promise((resolve) => { resolveJob = resolve; });
    const job = { text, language, key, generation, enabledGeneration, resolve: resolveJob, promise: result,
      priority: speculative ? "prefetch" : "foreground", owners: new Set(speculative ? [owner] : []),
      started: false, speculative: false };
    pending.set(key, job);
    queue.push(job);
    if (runBatch) queueMicrotask(() => void pump());
    else void pump();
    return result;
  }

  async function cancelPrefetch(owner) {
    await ready;
    for (const job of pending.values()) {
      if (job.priority !== "prefetch") continue;
      job.owners.delete(owner);
      if (!job.started && !job.owners.size) {
        const index = queue.indexOf(job);
        if (index !== -1) queue.splice(index, 1);
        finish(job, CANCELLED());
      }
      if (runBatch && job.batch?.jobs.every(item => item.priority === "prefetch" && !item.owners.size)) {
        job.batch.controller.abort();
        for (const item of job.batch.jobs) finish(item, CANCELLED());
      }
    }
    return { ok: true };
  }

  function setEnabled(value) {
    enabled = Boolean(value);
    if (!enabled) {
      generation += 1;
      enabledGeneration += 1;
      for (const job of queue.splice(0)) finish(job, DISABLED());
      for (const controller of controllers) controller.abort();
      for (const [text, job] of pending) if (job.started) pending.delete(text);
    }
  }

  async function clearCache() {
    await ready;
    generation += 1;
    cache.clear();
    await persist();
    return { ok: true };
  }

  async function cacheStats() {
    await ready;
    trimCache();
    return { ok: true, count: cache.size };
  }

  return { translate, cancelPrefetch, clearCache, cacheStats, setEnabled };
}
