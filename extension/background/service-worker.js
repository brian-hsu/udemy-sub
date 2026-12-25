import "../shared.js";
import { CACHE_KEY, PROVIDER_NAMES, createTranslator, isAllowedSender } from "./translation.js";
import { fetchCaptions, isAllowedCaptionUrl } from "./captions.js";
import { createChatGPTBridge } from "./chatgpt-bridge.js";
import { handlePageTranslationMessage, togglePageTranslation } from "./page-translation.js";
import { createYouTubeImporter } from "./youtube-import.js";

const { SITES, CHATGPT_PROVIDER, CHATGPT_REVISION, PAGE_TRANSLATION_COMMAND, normalizeSiteSettings, normalizeCaption, siteFromUrl } = UdemyDual;
const chatgpt = createChatGPTBridge(resetChatGPT);
const sites = Object.entries(SITES).map(([id, config]) => {
  const cachePrefix = id === "udemy" ? CACHE_KEY : `${id}-${CACHE_KEY}`;
  const queueLimits = id === "youtube" ? { maxConcurrent: 3, maxPrefetch: 2 } : {};
  const translators = Object.fromEntries(PROVIDER_NAMES.map(provider => [provider,
    createTranslator({ storage: chrome.storage.session, provider, cachePrefix, ...queueLimits })]));
  translators[CHATGPT_PROVIDER] = createTranslator({
    provider: CHATGPT_PROVIDER, cachePrefix, minInterval: 150,
    runBatch: (texts, signal, language) => chatgpt.call("translate", { texts, language }, signal),
  });
  return { id, ...config, translators, revision: 0, enabled: false, provider: null };
});

async function resetChatGPT() {
  await Promise.all(sites.map(async site => {
    const translator = site.translators[CHATGPT_PROVIDER];
    translator.setEnabled(false);
    await translator.clearCache();
    translator.setEnabled(site.enabled && site.provider === CHATGPT_PROVIDER);
  }));
  await chrome.storage.local.set({ [CHATGPT_REVISION]: crypto.randomUUID() });
}

function applySettings(site, settings) {
  const { enabled, translationProvider } = normalizeSiteSettings(site.id, settings);
  for (const [name, translator] of Object.entries(site.translators)) {
    const wasActive = site.enabled && name === site.provider;
    const isActive = enabled && name === translationProvider;
    if (site.provider === null || wasActive !== isActive) translator.setEnabled(isActive);
  }
  site.enabled = enabled;
  site.provider = translationProvider;
}

async function loadSettings(site) {
  const revision = site.revision;
  const saved = await chrome.storage.local.get(site.settingsKey);
  if (revision === site.revision) applySettings(site, saved[site.settingsKey]);
}

const captionLoads = new Map();

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  for (const site of sites) {
    if (!changes[site.settingsKey]) continue;
    applySettings(site, changes[site.settingsKey].newValue);
    site.revision += 1;
  }
});

const ready = Promise.all(sites.map(site => loadSettings(site).catch(() => {
  if (site.revision === 0) applySettings(site, { enabled: false });
})));

function prefetchOwner(sender, context) {
  if (typeof context !== "string" || !context.length || context.length > 128) return null;
  return JSON.stringify([sender.tab?.id ?? "extension", sender.frameId ?? 0, context]);
}

const accountActions = new Map([
  ["CHATGPT_STATUS", "status"], ["CHATGPT_SIGN_IN", "signin"], ["CHATGPT_SIGN_OUT", "signout"],
  ["CHATGPT_MODEL", "model"], ["CHATGPT_RESUME", "resume"],
]);

async function accountMessage(action, message) {
  const payload = action === "signin" ? { newAccount: message.newAccount === true }
    : action === "model" ? { model: typeof message.model === "string" ? message.model.slice(0, 128) : "" } : {};
  const result = await chatgpt.call(action, payload);
  if (action !== "signin" || !result.ok) return result;
  const url = new URL(result.url);
  if (url.origin !== "https://auth.openai.com" || url.pathname !== "/api/accounts/authorize" || url.username || url.password) {
    return { ok: false, error: "無法驗證 ChatGPT 登入網址。" };
  }
  await chrome.tabs.create({ url: url.href });
  return { ok: true, signingIn: true };
}

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === PAGE_TRANSLATION_COMMAND) void togglePageTranslation(tab);
});

chrome.runtime.onMessage.addListener(createYouTubeImporter().onMessage);

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (["SET_PAGE_TRANSLATION", "PAGE_TRANSLATION_STATUS", "TRANSLATE_PAGE_PARAGRAPH", "TRANSLATE_PAGE_BATCH",
    "CANCEL_PAGE_TRANSLATION"].includes(message?.type)) {
    handlePageTranslationMessage(message, sender).then(respond).catch(() => respond({ ok: false, error: "網頁翻譯暫時無法使用。" }));
    return true;
  }
  const accountAction = accountActions.get(message?.type);
  if (!accountAction && !["TRANSLATE", "PREFETCH", "CANCEL_PREFETCH", "LOAD_CAPTIONS", "CLEAR_CACHE", "CACHE_STATS"].includes(message?.type)) return false;
  const extensionOnly = Boolean(accountAction) || ["CLEAR_CACHE", "CACHE_STATS"].includes(message.type);
  if (!isAllowedSender(sender, chrome.runtime.id, { extensionOnly })) {
    respond({ ok: false, code: "FORBIDDEN", error: "這個頁面無法使用字幕翻譯服務。" });
    return false;
  }
  if (accountAction) {
    accountMessage(accountAction, message).then(respond).catch(() => respond({ ok: false, error: "無法連接 ChatGPT，請再試一次。" }));
    return true;
  }
  const siteId = siteFromUrl(sender.url) || message.site || "udemy";
  const site = sites.find(entry => entry.id === siteId);
  if (!site) {
    respond({ ok: false, code: "FORBIDDEN", error: "這個網站未支援雙字幕。" });
    return false;
  }
  ready.then(async () => {
    if (["TRANSLATE", "PREFETCH", "LOAD_CAPTIONS", "CACHE_STATS"].includes(message.type)) {
      await loadSettings(site);
    }
    const { enabled, provider, translators } = site;
    const translator = translators[provider];
    const isTranslation = message.type === "TRANSLATE" || message.type === "PREFETCH";
    if (isTranslation && !enabled) return { ok: false, code: "DISABLED", error: "雙字幕已關閉。" };
    if (isTranslation && message.provider !== undefined && message.provider !== provider) {
      return { ok: false, code: "SOURCE_CHANGED", error: "翻譯來源已切換，正在重新翻譯。" };
    }
    if (isTranslation && !translator) {
      return { ok: false, code: "LOCAL_ONLY", error: "Chrome 本機翻譯在影片分頁執行。" };
    }
    if (message.type === "TRANSLATE") return translator.translate(message.text, { language: message.language });
    if (message.type === "LOAD_CAPTIONS") {
      if (!enabled) return { ok: false, code: "DISABLED", error: "雙字幕已關閉。" };
      if (site.id !== "udemy" || !isAllowedCaptionUrl(message.url)) return { ok: false, code: "INVALID_CAPTION_URL", error: "無法讀取這個字幕來源。" };
      if (captionLoads.has(message.url)) return captionLoads.get(message.url);
      if (captionLoads.size >= 4) return { ok: false, code: "CAPTION_BUSY", error: "字幕預讀忙碌中，稍後再試。" };
      const pending = fetchCaptions(message.url).finally(() => captionLoads.delete(message.url));
      captionLoads.set(message.url, pending);
      return pending;
    }
    if (message.type === "PREFETCH" || message.type === "CANCEL_PREFETCH") {
      const owner = prefetchOwner(sender, message.context);
      if (!owner) return { ok: false, code: "INVALID_CONTEXT", error: "預先翻譯的章節識別無效。" };
      if (message.type === "CANCEL_PREFETCH") {
        await Promise.all(Object.values(translators).map(instance => instance.cancelPrefetch(owner)));
        return { ok: true };
      }
      if (!Array.isArray(message.texts) || message.texts.length > 12
        || message.texts.some((text) => typeof text !== "string" || !text.trim() || text.length > 2000)) {
        return { ok: false, code: "INVALID_TEXT", error: "預先翻譯的字幕內容無效或超出上限。" };
      }
      const texts = [...new Set(message.texts.map(normalizeCaption))];
      const results = await Promise.all(texts.map(async (source) => {
        const result = await translator.translate(source, { priority: "prefetch", owner, language: message.language });
        return { source, ...result };
      }));
      return {
        ok: true,
        results: results.filter((result) => result.ok).map(({ source, text }) => ({ source, text })),
        ...(results.some((result) => ["RATE_LIMITED", "SERVICE_BLOCKED", "PLAN_USAGE_LIMIT"].includes(result.code)) ? { retryAfterMs: 60000 } : {}),
      };
    }
    if (message.type === "CLEAR_CACHE") {
      await Promise.all(Object.values(translators).map(instance => instance.clearCache()));
      const result = { ok: true };
      await chrome.storage.local.set({ [site.cacheRevisionKey]: Date.now() });
      return result;
    }
    return translator ? translator.cacheStats() : { ok: true, count: 0 };
  }).then(respond).catch(() => respond({
    ok: false, code: "INTERNAL_ERROR", error: "字幕翻譯暫時無法使用，請重新整理影片頁面。",
  }));
  return true;
});
