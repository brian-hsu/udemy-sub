(function (root) {
  "use strict";

  const LOCAL_PROVIDER = "chromelocal";
  const CAPTION_LANGUAGES = Object.freeze({ en: "英文", ja: "日文", ko: "韓文" });
  const LOCAL_TRANSLATION_PAIR = Object.freeze({ sourceLanguage: "en", targetLanguage: "zh-Hant" });

  function captionLanguage(value) {
    return typeof value === "string" ? /^(en|ja|ko)(?:[-_]|$)/i.exec(value)?.[1].toLowerCase() || null : null;
  }
  const LOCAL_MODEL_REVISION = "localModelRevision";
  const CHATGPT_PROVIDER = "chatgpt";
  const CHATGPT_REVISION = "chatgptConnectionRevision";
  const PAGE_TRANSLATION_COMMAND = "toggle-page-translation";
  const PAGE_TRANSLATION_MAX_TEXT = 900;
  const PAGE_TRANSLATION_MAX_BATCH = 12;
  const PAGE_TRANSLATION_MAX_QUERY = 8400;
  const HOVER_TRANSLATION_SETTING = "hoverTranslationEnabled";
  const PAGE_TRANSLATION_FONT_SIZE = Object.freeze({ key: "pageTranslationFontSize", defaultValue: 16, min: 12, max: 32 });
  const TRANSLATION_PROVIDERS = Object.freeze(["google", "googledict", "mymemory", "microsoft", LOCAL_PROVIDER, CHATGPT_PROVIDER]);

  const SITES = Object.freeze({
    udemy: Object.freeze({ name: "Udemy", domain: "udemy.com", subdomains: true, settingsKey: "settings", cacheRevisionKey: "cacheRevision", minBottomOffset: 5 }),
    youtube: Object.freeze({ name: "YouTube", domain: "youtube.com", subdomains: true, optIn: true, settingsKey: "youtubeSettings", cacheRevisionKey: "youtubeCacheRevision", minBottomOffset: 5 }),
    appleTv: Object.freeze({ name: "Apple TV", domain: "tv.apple.com", optIn: true, settingsKey: "appleTvSettings", cacheRevisionKey: "appleTvCacheRevision", minBottomOffset: 0 }),
  });

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    translationProvider: "google",
    fontSize: 24,
    bottomOffset: 14,
    backgroundOpacity: 0.5,
    displayMode: "dual",
    originalFontSize: 24,
    originalColor: "#ffffff",
    translatedColor: "#ffe566",
    backgroundColor: "#000000",
    lineHeight: 1.3,
    paddingVertical: 10,
    paddingHorizontal: 14,
    textShadow: true,
    styleVersion: 1,
  });

  function boundedNumber(value, fallback, min, max) {
    const number = typeof value === "number" ? value : NaN;
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
  }

  function normalizePageTranslationFontSize(value) {
    const { defaultValue, min, max } = PAGE_TRANSLATION_FONT_SIZE;
    return Math.round(boundedNumber(value, defaultValue, min, max));
  }

  function normalizeSettings(value = {}, minBottomOffset = SITES.udemy.minBottomOffset) {
    if (!value || typeof value !== "object") value = {};
    const color = (key) => /^#[\da-f]{6}$/i.test(value[key]) ? value[key].toLowerCase() : DEFAULT_SETTINGS[key];
    return {
      enabled: typeof value.enabled === "boolean" ? value.enabled : DEFAULT_SETTINGS.enabled,
      translationProvider: TRANSLATION_PROVIDERS.includes(value.translationProvider) ? value.translationProvider : DEFAULT_SETTINGS.translationProvider,
      fontSize: Math.round(boundedNumber(value.fontSize, 24, 14, 40)),
      bottomOffset: boundedNumber(value.bottomOffset, DEFAULT_SETTINGS.bottomOffset, minBottomOffset, 45),
      backgroundOpacity: value.styleVersion === 1 ? boundedNumber(value.backgroundOpacity, 0.5, 0, 1) : 0.5,
      displayMode: ["dual", "translated"].includes(value.displayMode) ? value.displayMode : "dual",
      originalFontSize: Math.round(boundedNumber(value.originalFontSize, boundedNumber(value.fontSize, 24, 14, 40), 14, 40)),
      originalColor: color("originalColor"),
      translatedColor: color("translatedColor"),
      backgroundColor: color("backgroundColor"),
      lineHeight: boundedNumber(value.lineHeight, 1.3, 1, 2),
      paddingVertical: boundedNumber(value.paddingVertical, 10, 0, 30),
      paddingHorizontal: boundedNumber(value.paddingHorizontal, 14, 0, 40),
      textShadow: typeof value.textShadow === "boolean" ? value.textShadow : true,
      styleVersion: 1,
    };
  }

  function siteFromUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:") return null;
      return Object.keys(SITES).find((id) => {
        const { domain, subdomains } = SITES[id];
        return url.hostname === domain || (subdomains && url.hostname.endsWith(`.${domain}`));
      }) || null;
    } catch {
      return null;
    }
  }

  function udemyCourseFromUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
      const { domain } = SITES.udemy;
      if (url.hostname !== domain && !url.hostname.endsWith(`.${domain}`)) return null;
      const slug = /^\/course\/([a-z0-9][a-z0-9-]{0,199})(?:\/|$)/i.exec(url.pathname)?.[1];
      return slug ? { slug, origin: url.origin, url: `${url.origin}/course/${slug}/` } : null;
    } catch {
      return null;
    }
  }

  // A YouTube video page (watch, Shorts or live) for the transcript export; youtu.be and embeds are not tabs to read.
  function youtubeVideoFromUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
      const { domain } = SITES.youtube;
      if (url.hostname !== domain && !url.hostname.endsWith(`.${domain}`)) return null;
      const [, route, segment] = url.pathname.split("/");
      const id = route === "watch" ? url.searchParams.get("v") : ["shorts", "live"].includes(route) ? segment : null;
      if (!/^[\w-]{6,64}$/.test(id || "")) return null;
      return { id, url: `https://www.youtube.com/watch?v=${id}` };
    } catch {
      return null;
    }
  }

  function normalizeSiteSettings(site, value) {
    const profile = SITES[site];
    const settings = normalizeSettings(value, profile?.minBottomOffset);
    if (profile?.optIn && typeof value?.enabled !== "boolean") settings.enabled = false;
    return settings;
  }

  function normalizeCaption(value) {
    return typeof value === "string" ? value.replace(/\u200b/g, "").replace(/\s+/g, " ").trim() : "";
  }

  function isWebPageUrl(value) {
    return typeof value === "string" && /^https?:\/\//i.test(value);
  }

  function pageTranslationQuerySize(text) {
    return new URLSearchParams({ q: text }).toString().length + 1;
  }

  function subtitleBackground({ backgroundColor, backgroundOpacity }) {
    const rgb = backgroundColor.match(/[\da-f]{2}/gi).map(value => parseInt(value, 16));
    return `rgba(${rgb.join(", ")}, ${backgroundOpacity})`;
  }

  function applySubtitleStyle(element, settings, scale = 1) {
    const s = normalizeSettings(settings);
    const values = {
      "--subtitle-size": `${s.fontSize * scale}px`,
      "--subtitle-original-size": `${s.originalFontSize * scale}px`,
      "--subtitle-original-color": s.originalColor,
      "--subtitle-translated-color": s.translatedColor,
      "--subtitle-background": subtitleBackground(s),
      "--subtitle-line-height": String(s.lineHeight),
      "--subtitle-padding": `${s.paddingVertical * scale}px ${s.paddingHorizontal * scale}px`,
      "--subtitle-shadow": s.textShadow ? "0 1px 2px #000, 1px 1px 3px #000" : "none",
    };
    for (const [key, value] of Object.entries(values)) element.style.setProperty(key, value);
  }

  root.UdemyDual = Object.freeze({ SITES, TRANSLATION_PROVIDERS, LOCAL_PROVIDER, LOCAL_TRANSLATION_PAIR, CAPTION_LANGUAGES, captionLanguage,
    LOCAL_MODEL_REVISION, CHATGPT_PROVIDER, CHATGPT_REVISION, DEFAULT_SETTINGS, siteFromUrl, normalizeSettings,
    normalizeSiteSettings, normalizeCaption, applySubtitleStyle, subtitleBackground, isWebPageUrl, udemyCourseFromUrl,
    youtubeVideoFromUrl, PAGE_TRANSLATION_COMMAND, PAGE_TRANSLATION_MAX_TEXT, PAGE_TRANSLATION_MAX_BATCH, PAGE_TRANSLATION_MAX_QUERY,
    pageTranslationQuerySize, HOVER_TRANSLATION_SETTING, PAGE_TRANSLATION_FONT_SIZE, normalizePageTranslationFontSize });
})(globalThis);
