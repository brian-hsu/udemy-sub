import { createTranslator, googleDictUrl, isAllowedSender, parseGoogleDictTranslation } from "./translation.js";

const { isWebPageUrl, PAGE_TRANSLATION_MAX_TEXT, PAGE_TRANSLATION_MAX_BATCH, PAGE_TRANSLATION_MAX_QUERY,
  pageTranslationQuerySize } = UdemyDual;
const singleTranslator = createTranslator({ sourceLanguage: "auto" });
const translator = createTranslator({ provider: "googledict", maxQueue: PAGE_TRANSLATION_MAX_BATCH * 8, runBatch: translateBatch });
const unavailable = { ok: false, error: "這個頁面無法使用網頁翻譯。" };
const translationFailed = { ok: false, error: "暫時無法翻譯這個段落。" };

async function translateSeparately(texts, signal) {
  const translations = [];
  for (const text of texts) {
    if (signal.aborted) return translationFailed;
    const result = await singleTranslator.translate(text);
    if (["RATE_LIMITED", "SERVICE_BLOCKED", "NETWORK_ERROR", "TIMEOUT"].includes(result.code)) return result;
    translations.push(result.ok ? result.text : null);
  }
  return { ok: true, translations };
}

async function translateBatch(texts, signal) {
  if (texts.length === 1) return translateSeparately(texts, signal);
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, 10000);
  try {
    const response = await fetch(googleDictUrl(texts, "auto"), {
      credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", redirect: "error", signal: controller.signal,
    });
    if (response.status === 429) {
      const seconds = Number(response.headers.get("retry-after"));
      const retryAfterMs = Number.isFinite(seconds) ? Math.min(300, Math.max(60, seconds)) * 1000 : 60000;
      return { ok: false, code: "RATE_LIMITED", retryAfterMs };
    }
    if (response.status === 403) return { ok: false, code: "SERVICE_BLOCKED" };
    if (response.ok) {
      const payload = await response.json().catch(error => {
        if (error instanceof SyntaxError) return null;
        throw error;
      });
      if (Array.isArray(payload) && payload.length === texts.length) {
        const translations = payload.map(item => parseGoogleDictTranslation([item]));
        if (translations.every(Boolean)) return { ok: true, translations };
      }
    } else if (![400, 404, 405, 414, 501].includes(response.status)) {
      return translationFailed;
    }
  } catch {
    return translationFailed;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
  return translateSeparately(texts, signal);
}

async function sendToPage(tab, message) {
  if (!Number.isInteger(tab?.id) || (tab.url && !isWebPageUrl(tab.url))) return unavailable;
  const existing = await chrome.tabs.sendMessage(tab.id, message, { frameId: 0 }).catch(() => null);
  if (existing?.ok) return existing;
  try {
    const target = { tabId: tab.id };
    const [{ documentId }] = await chrome.scripting.executeScript({
      target, files: ["shared.js", "content/page-translation.js"],
    });
    return await chrome.tabs.sendMessage(tab.id, message, { documentId });
  } catch {
    return unavailable;
  }
}

export async function togglePageTranslation(tab) {
  if (!Number.isInteger(tab?.id)) {
    [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  }
  await sendToPage(tab, { type: "SET_PAGE_TRANSLATION", enabled: undefined });
}

export async function handlePageTranslationMessage(message, sender) {
  if (message.type === "SET_PAGE_TRANSLATION" || message.type === "PAGE_TRANSLATION_STATUS") {
    const update = message.type === "SET_PAGE_TRANSLATION";
    if (!isAllowedSender(sender, chrome.runtime.id, { extensionOnly: true })
      || !Number.isInteger(message.tabId) || (update && typeof message.enabled !== "boolean")) return unavailable;
    const tab = await chrome.tabs.get(message.tabId);
    return sendToPage(tab, update ? { type: message.type, enabled: message.enabled } : { type: message.type });
  }
  if (sender?.id !== chrome.runtime.id || !Number.isInteger(sender.tab?.id)
    || sender.frameId !== 0 || !isWebPageUrl(sender.url)) return unavailable;
  const validText = text => typeof text === "string" && text.length <= PAGE_TRANSLATION_MAX_TEXT && text.trim();
  if (message.type === "TRANSLATE_PAGE_PARAGRAPH") {
    if (!validText(message.text)) return { ok: false, error: "段落內容為空或過長。" };
    const result = await translator.translate(message.text);
    return result.ok ? result : translationFailed;
  }
  if (typeof sender.documentId !== "string" || !Number.isSafeInteger(message.runId) || message.runId < 1) return unavailable;
  const owner = JSON.stringify([sender.tab.id, sender.documentId, message.runId]);
  if (message.type === "CANCEL_PAGE_TRANSLATION") return translator.cancelPrefetch(owner);
  const { texts } = message;
  if (!Array.isArray(texts) || !texts.length || texts.length > PAGE_TRANSLATION_MAX_BATCH || !texts.every(validText)
    || texts.reduce((size, text) => size + pageTranslationQuerySize(text), 0) > PAGE_TRANSLATION_MAX_QUERY) {
    return { ok: false, error: "翻譯內容為空或超出批次上限。" };
  }
  const results = await Promise.all(texts.map(text => translator.translate(text, { priority: "prefetch", owner })));
  return { ok: true, results: results.map(result => result.ok ? result : translationFailed) };
}
