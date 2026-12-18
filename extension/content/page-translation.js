"use strict";

(() => {
  if (globalThis.udemyDualPageTranslationLoaded) return;
  globalThis.udemyDualPageTranslationLoaded = true;

  const { DEFAULT_SETTINGS, subtitleBackground, normalizeCaption, PAGE_TRANSLATION_MAX_TEXT,
    PAGE_TRANSLATION_MAX_BATCH, PAGE_TRANSLATION_MAX_QUERY, pageTranslationQuerySize, HOVER_TRANSLATION_SETTING,
    PAGE_TRANSLATION_FONT_SIZE, normalizePageTranslationFontSize } = UdemyDual;
  const translationColors = {
    color: DEFAULT_SETTINGS.translatedColor,
    background: subtitleBackground({ backgroundColor: DEFAULT_SETTINGS.backgroundColor, backgroundOpacity: 0.9 }),
  };
  const translationStyle = Object.entries({
    display: "block",
    "margin-block-start": "1lh",
    "box-sizing": "border-box",
    "inline-size": "fit-content",
    "max-inline-size": "100%",
    padding: "0.125em 0.375em",
    "line-height": "1.25",
    "overflow-wrap": "anywhere",
    ...translationColors,
  });
  const outputAttribute = "data-udemy-dual-page-translation";
  const hoverAttribute = "data-udemy-dual-hover-translation";
  const pageOutputSelector = `[${outputAttribute}]`;
  const outputSelector = `${pageOutputSelector}, [${hoverAttribute}]`;
  const prose = 'p, h1, h2, h3, h4, h5, h6, [role="heading"]';
  const labels = 'a[href], button, label, summary, [role="button"], [role="link"], [role="tab"]';
  const containers = "div, li, blockquote, dt, dd, th, td, figcaption, main, article, section, header, nav, aside, footer";
  const blocks = `${prose}, ${containers}, ul, ol, dl, table`;
  const candidates = `${prose}, ${labels}, ${containers}`;
  const editable = 'textarea, [contenteditable]:not([contenteditable="false"])';
  const courseInfo = ".uct-card-info";
  const ignored = `${outputSelector}, pre, code, script, style, video, audio, iframe,
    #udemy-dual-subtitles, [data-purpose="captions-display"], [class*="well-module--container--"], .caption-window, ${courseInfo}, .uct-toolbar`;
  const excluded = `${ignored}, [hidden], [aria-hidden="true"], [translate="no"], .notranslate`;
  // Shared traditional forms such as 「里」 and 「台」 do not indicate simplified Chinese.
  const simplifiedHan = /[这们说国学车门见东书时会发开关对过还从让给话听读写体简译欢网页浏览显应义为与个么样实经类术问间长当边种处头现点连图电总来请谢认识资讯观确难画爱帮语汉习广马动务报乐风优标验软细节设计复杂测试传觉该详毕吗买卖备单宝统联运]/u;
  const currentUrl = () => location.href.split("#", 1)[0];
  let active = null;
  let nextRunId = 0;
  let lastShortcut = null;
  let pageFontSize;
  let hoverEnabled;
  let hover = null;
  let tooltip = null;
  document.querySelectorAll(`[${hoverAttribute}]`).forEach(output => output.remove());

  function needsTranslation(text, element) {
    const letters = text.match(/\p{L}/gu)?.length || 0;
    if (!letters) return false;
    const han = text.match(/\p{Script=Han}/gu)?.length || 0;
    if (han * 2 < letters || /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)) return true;
    const language = element.closest("[lang]")?.lang.toLowerCase() || "";
    return /^(?:ja|ko|zh-(?:hans|cn|sg))(?:-|$)/.test(language) || simplifiedHan.test(text);
  }

  function isReadable(element) {
    return element.isConnected && !element.isContentEditable && !element.closest(excluded)
      && element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  }

  function isTextUnit(element) {
    if (element.parentElement?.closest(prose) || element.querySelector(editable)) return false;
    if (element.matches(prose)) return true;
    if (element.matches(labels)) return !element.querySelector(blocks);
    return !element.querySelector(`${blocks}, ${labels}`);
  }

  function originalText(element, output) {
    const text = normalizeCaption(element.innerText);
    // Non-paragraph units can contain their own translation so that list and table markup stays valid.
    if (!output || !element.contains(output) || text === "") return text;
    const translated = normalizeCaption(output.innerText);
    const start = text.lastIndexOf(translated);
    return start < 0 ? text : normalizeCaption(`${text.slice(0, start)} ${text.slice(start + translated.length)}`);
  }

  function* chunks(text) {
    while (text.length > PAGE_TRANSLATION_MAX_TEXT) {
      let end = text.lastIndexOf(" ", PAGE_TRANSLATION_MAX_TEXT);
      if (end < PAGE_TRANSLATION_MAX_TEXT / 2) {
        end = PAGE_TRANSLATION_MAX_TEXT;
        if (/[\uD800-\uDBFF]/.test(text[end - 1])) end -= 1;
      }
      yield text.slice(0, end);
      text = text.slice(end).trimStart();
    }
    if (text) yield text;
  }

  function inlineTranslationTarget(element) {
    if (element.matches(prose)) return null;
    const layout = getComputedStyle(element);
    if (!layout.display.includes("flex") || !layout.flexDirection.startsWith("row")) return element;
    return [...element.children].find(child => child.matches("span") && child.innerText.trim()) || element;
  }

  function translationAnchor(element) {
    // udemy-tool keeps its course info row directly after the heading.
    const next = element.nextElementSibling;
    return next?.matches(courseInfo) ? next : element;
  }

  function insertTranslation(element, target, text) {
    const after = !target;
    const output = document.createElement(after ? "p" : "span");
    output.lang = "zh-Hant";
    output.dir = "ltr";
    output.setAttribute(outputAttribute, "");
    for (const [property, value] of translationStyle) output.style.setProperty(property, value, "important");
    output.style.setProperty("font-size", `${pageFontSize ?? PAGE_TRANSLATION_FONT_SIZE.defaultValue}px`, "important");
    output.textContent = text;
    if (after) translationAnchor(element).after(output);
    else target.append(output);
    return output;
  }

  function isCurrent(run, element, entry) {
    return active === run && run.entries.get(element) === entry && isReadable(element)
      && originalText(element) === entry.text;
  }

  async function translateText(source, isCurrentSource) {
    const translated = [];
    let changed = false;
    try {
      for (const text of chunks(source)) {
        if (!isCurrentSource()) return null;
        const result = await chrome.runtime.sendMessage({ type: "TRANSLATE_PAGE_PARAGRAPH", text });
        if (!result?.ok) return { failed: true };
        translated.push(result.text);
        changed ||= result.text !== text;
      }
    } catch {
      return { failed: true };
    }
    return { text: changed ? translated.join(" ") : "" };
  }

  function textAt(x, y) {
    const range = document.caretRangeFromPoint(x, y);
    const node = range?.startContainer;
    const origin = node?.parentElement;
    if (node?.nodeType !== Node.TEXT_NODE || !origin || !document.elementFromPoint(x, y)?.contains(origin)
      || !isReadable(origin)) return null;
    range.selectNodeContents(node);
    if (![...range.getClientRects()].some(rect => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom)) return null;

    const element = origin.closest(candidates) || origin;
    const nodeOnly = element === document.body || element === document.documentElement
      || element.querySelector(`${editable}, ${excluded}, ${blocks}`);
    const text = normalizeCaption(nodeOnly ? node.data : element.innerText);
    return needsTranslation(text, nodeOnly ? origin : element) ? { source: nodeOnly ? node : element, text } : null;
  }

  function clearHover() {
    clearTimeout(hover?.timer);
    hover = null;
    tooltip?.remove();
  }

  function positionTooltip({ x, y }) {
    const { width, height } = tooltip.getBoundingClientRect();
    const viewport = document.scrollingElement || document.documentElement;
    const margin = 8;
    const below = y + 16;
    const left = Math.max(margin, Math.min(x + 8, viewport.clientWidth - width - margin));
    const top = below + height <= viewport.clientHeight - margin ? below : Math.max(margin, y - height - 12);
    tooltip.style.setProperty("left", `${left}px`, "important");
    tooltip.style.setProperty("top", `${top}px`, "important");
  }

  function createTooltip() {
    const element = document.createElement("div");
    element.setAttribute(hoverAttribute, "");
    element.setAttribute("role", "tooltip");
    element.lang = "zh-Hant";
    element.dir = "ltr";
    for (const [property, value] of Object.entries({
      all: "initial", display: "block", position: "fixed", "z-index": "2147483647",
      "pointer-events": "none", "box-sizing": "border-box", width: "max-content",
      "max-width": "min(420px, calc(100vw - 16px))", "max-height": "calc(100vh - 16px)",
      overflow: "hidden", "overflow-wrap": "anywhere", font: "14px/1.5 system-ui, sans-serif",
      padding: "8px 12px", "border-radius": "8px", "box-shadow": "0 2px 12px #0004",
      ...translationColors,
    })) element.style.setProperty(property, value, "important");
    return element;
  }

  async function translateHover(target) {
    const stillCurrent = () => {
      if (hover !== target) return false;
      const current = textAt(target.x, target.y);
      return current?.source === target.source && current.text === target.text;
    };
    const result = await translateText(target.text, stillCurrent);
    if (!result?.text || !stillCurrent()) return;
    tooltip ??= createTooltip();
    tooltip.textContent = result.text;
    (document.fullscreenElement || document.documentElement).append(tooltip);
    positionTooltip(target);
  }

  function handleHover(event) {
    if (!hoverEnabled || !chrome.runtime?.id || !event.isTrusted || event.pointerType !== "mouse") return;
    if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || event.buttons) {
      if (hover) clearHover();
      return;
    }
    const { clientX: x, clientY: y } = event;
    const current = textAt(x, y);
    if (!current) {
      if (hover) clearHover();
      return;
    }
    if (hover?.source === current.source && hover.text === current.text) {
      hover.x = x;
      hover.y = y;
      if (tooltip?.isConnected) positionTooltip(hover);
      return;
    }
    clearHover();
    const target = { ...current, x, y };
    target.timer = setTimeout(() => void translateHover(target), 140);
    hover = target;
  }

  function orderPending(run) {
    const visible = [];
    const offscreen = [];
    const { clientWidth, clientHeight } = document.documentElement;
    for (const item of run.entries) {
      const [element, entry] = item;
      if (entry.done) continue;
      const rect = element.getBoundingClientRect();
      const onScreen = rect.bottom > 0 && rect.top < clientHeight && rect.right > 0 && rect.left < clientWidth;
      (onScreen ? visible : offscreen).push(item);
    }
    return offscreen.reverse().concat(visible.reverse());
  }

  function takeBatch(run) {
    run.queue ??= orderPending(run);
    const batch = [];
    let size = 0;
    while (run.queue.length && batch.length < PAGE_TRANSLATION_MAX_BATCH) {
      const [element, entry] = run.queue.at(-1);
      if (entry.done || !isCurrent(run, element, entry)) {
        run.queue.pop();
        if (!entry.done && run.entries.get(element) === entry) run.entries.delete(element);
        continue;
      }
      const text = entry.parts[entry.next];
      const partSize = pageTranslationQuerySize(text);
      if (size + partSize > PAGE_TRANSLATION_MAX_QUERY) break;
      batch.push({ element, entry, text });
      size += partSize;
      if (++entry.next === entry.parts.length) run.queue.pop();
    }
    return batch;
  }

  async function translateBatch(run, batch) {
    const response = await chrome.runtime.sendMessage({
      type: "TRANSLATE_PAGE_BATCH", runId: run.id, texts: batch.map(item => item.text),
    }).catch(() => null);
    if (active !== run || !chrome.runtime?.id) return;
    const outputs = [];
    for (const [index, { element, entry, text }] of batch.entries()) {
      if (entry.done || run.entries.get(element) !== entry) continue;
      const result = response?.results?.[index];
      if (!result?.ok) {
        entry.failed = true;
        entry.done = true;
        continue;
      }
      entry.translated.push(result.text);
      entry.changed ||= result.text !== text;
      if (entry.translated.length !== entry.parts.length) continue;
      entry.done = true;
      if (!isCurrent(run, element, entry)) run.entries.delete(element);
      else if (entry.changed) outputs.push({ element, entry, target: inlineTranslationTarget(element) });
    }
    for (const { element, entry, target } of outputs) {
      entry.output = insertTranslation(element, target, entry.translated.join(" "));
    }
  }

  async function drain(run) {
    run.draining = true;
    while (active === run && chrome.runtime?.id) {
      const batch = takeBatch(run);
      if (!batch.length) break;
      await translateBatch(run, batch);
    }
    run.draining = false;
  }

  function scan(run) {
    run.timer = null;
    if (!chrome.runtime?.id) {
      stop();
      return;
    }
    const seen = new Set();
    for (const element of document.body?.querySelectorAll(candidates) ?? []) {
      if (!isReadable(element) || !isTextUnit(element)) continue;
      const previous = run.entries.get(element);
      const text = originalText(element, previous?.output);
      if (!needsTranslation(text, element)) continue;
      seen.add(element);
      const output = previous?.output;
      if (previous?.text === text && (!output || element.contains(output) || output === translationAnchor(element).nextElementSibling)) continue;
      previous?.output?.remove();
      run.entries.set(element, { text, parts: [...chunks(text)], next: 0, translated: [], changed: false,
        done: false, failed: false, output: null });
    }
    for (const [element, entry] of run.entries) {
      if (seen.has(element)) continue;
      entry.output?.remove();
      run.entries.delete(element);
    }
    run.queue = null;
    if (!run.draining) void drain(run);
  }

  function affectsText(record) {
    const element = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
    if (element?.closest(ignored) || element?.isContentEditable) return false;
    return record.type !== "childList" || [...record.addedNodes, ...record.removedNodes].some(
      node => node.nodeType !== Node.ELEMENT_NODE || !node.matches(outputSelector),
    );
  }

  function start() {
    if (!chrome.runtime?.id) return;
    const run = { id: ++nextRunId, url: currentUrl(), entries: new Map(), queue: null, draining: false, timer: null, observer: null };
    function schedule(delay = 120) {
      if (active === run && run.timer === null) run.timer = setTimeout(() => scan(run), delay);
    }
    run.observer = new MutationObserver(records => {
      if (records.some(affectsText)) schedule();
    });
    active = run;
    run.observer.observe(document, {
      childList: true, characterData: true, subtree: true,
      attributeFilter: ["aria-expanded", "aria-hidden", "class", "hidden", "lang", "open", "style", "translate"],
    });
    schedule(0);
  }

  function stop() {
    const run = active;
    if (!run) {
      const outputs = document.querySelectorAll(pageOutputSelector);
      outputs.forEach(output => output.remove());
      return outputs.length > 0;
    }
    active = null;
    run.observer.disconnect();
    clearTimeout(run.timer);
    if (run.draining && chrome.runtime?.id) {
      void chrome.runtime.sendMessage({ type: "CANCEL_PAGE_TRANSLATION", runId: run.id }).catch(() => {});
    }
    for (const entry of run.entries.values()) entry.output?.remove();
    run.entries.clear();
    return true;
  }

  function toggleByShortcut(source) {
    const at = performance.now();
    if (lastShortcut && lastShortcut.source !== source && at - lastShortcut.at < 250) {
      lastShortcut = null;
      return;
    }
    lastShortcut = { source, at };
    if (!stop()) start();
  }

  window.addEventListener("keydown", event => {
    if (!chrome.runtime?.id || !event.isTrusted || !event.altKey || event.ctrlKey || event.shiftKey || event.metaKey || event.isComposing
      || (event.code !== "KeyQ" && event.key.toLowerCase() !== "q")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) toggleByShortcut("page");
  }, true);

  function updatePageFontSize(value) {
    const size = normalizePageTranslationFontSize(value);
    if (size === pageFontSize) return;
    pageFontSize = size;
    if (!active) return;
    const cssSize = `${size}px`;
    for (const entry of active.entries.values()) {
      entry.output?.style.setProperty("font-size", cssSize, "important");
    }
  }

  const pageFontSizeKey = PAGE_TRANSLATION_FONT_SIZE.key;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (Object.hasOwn(changes, pageFontSizeKey)) updatePageFontSize(changes[pageFontSizeKey].newValue);
    if (Object.hasOwn(changes, HOVER_TRANSLATION_SETTING)) {
      hoverEnabled = changes[HOVER_TRANSLATION_SETTING].newValue !== false;
      if (!hoverEnabled) clearHover();
    }
  });
  chrome.storage.local.get([HOVER_TRANSLATION_SETTING, pageFontSizeKey]).then(stored => {
    if (pageFontSize === undefined) updatePageFontSize(stored[pageFontSizeKey]);
    hoverEnabled ??= stored[HOVER_TRANSLATION_SETTING] !== false;
  }).catch(() => {});

  window.addEventListener("pointermove", handleHover, { capture: true, passive: true });
  window.addEventListener("pointerout", event => {
    if (event.isTrusted && !event.relatedTarget) clearHover();
  }, true);
  window.addEventListener("keyup", event => {
    if (event.isTrusted && event.key === "Control" && !event.ctrlKey) clearHover();
  }, true);
  window.addEventListener("pointerdown", clearHover, true);
  window.addEventListener("blur", clearHover);
  function handleViewportChange() {
    clearHover();
    if (active) active.queue = null;
  }
  window.addEventListener("resize", handleViewportChange);
  window.addEventListener("scroll", handleViewportChange, { capture: true, passive: true });

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || !["PAGE_TRANSLATION_STATUS", "SET_PAGE_TRANSLATION"].includes(message?.type)) return;
    if (message.type === "SET_PAGE_TRANSLATION") {
      if (message.enabled === undefined) toggleByShortcut("browser");
      else if (!message.enabled) stop();
      else if (!active) {
        stop();
        start();
      }
    }
    const entries = active ? [...active.entries.values()] : [];
    const count = active ? entries.filter(entry => entry.output?.isConnected).length : document.querySelectorAll(pageOutputSelector).length;
    respond({ ok: true, enabled: Boolean(active || count), pending: entries.filter(entry => !entry.done).length || Number(active?.timer != null),
      count, failed: entries.filter(entry => entry.failed).length });
  });

  globalThis.navigation?.addEventListener("currententrychange", () => {
    clearHover();
    if (!active || active.url === currentUrl()) return;
    stop();
    start();
  });
  window.addEventListener("pagehide", () => {
    clearHover();
    if (active) stop();
  });
})();
