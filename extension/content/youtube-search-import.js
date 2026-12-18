(() => {
  "use strict";

  // YouTube search results: an "import to notebook" button on each video and a small panel that shows and
  // switches the remembered Gemini Notebook notebook. The service worker reads the captions and uploads.
  if (window.top !== window || globalThis.__dualClassroomSearchImport) return;
  globalThis.__dualClassroomSearchImport = true;

  const { youtubeVideoFromUrl } = globalThis.UdemyDual;
  const TARGET_KEY = "geminiNotebookYouTubeTarget";
  const TARGET_TITLE_KEY = "geminiNotebookYouTubeTargetTitle";
  const BUTTON_TAG = "dual-classroom-notebook-button";
  const RESULT = "ytd-search ytd-video-renderer";
  const states = new Map();
  const buttons = new Map();
  let panel;
  let scanTimer = 0;
  let notebooksLoaded = false;

  const isResultsPage = () => location.pathname === "/results";

  const STYLE = `
    :host { all: initial; }
    button {
      font: 500 12px/1.2 Roboto, Arial, "Noto Sans TC", sans-serif; color: var(--fg, #0f0f0f);
      background: var(--bg, rgba(0, 0, 0, .05)); border: 0; border-radius: 999px; padding: 6px 12px; cursor: pointer;
    }
    button:hover:not(:disabled) { background: var(--hover, rgba(0, 0, 0, .1)); }
    button:disabled { cursor: progress; opacity: .8; }
    button:focus-visible, select:focus-visible { outline: 2px solid #3ea6ff; outline-offset: 2px; }
    button[data-state="done"] { color: #0b7a3b; }
    button[data-state="error"] { color: #c00; }
    button[data-state="duplicate"] { color: #a05a00; }
    @media (prefers-color-scheme: dark) {
      button { --fg: #f1f1f1; --bg: rgba(255, 255, 255, .1); --hover: rgba(255, 255, 255, .2); }
      button[data-state="done"] { color: #6ee7a0; }
      button[data-state="error"] { color: #ff8a80; }
      button[data-state="duplicate"] { color: #ffcc80; }
    }
  `;

  function send(message) {
    return chrome.runtime.sendMessage(message).catch(() => ({ ok: false, message: "擴充功能已更新，請重新整理這個頁面。" }));
  }

  // ---- Floating panel -------------------------------------------------------------------------------------
  function createPanel() {
    const host = document.createElement("dual-classroom-notebook-panel");
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `
      <style>${STYLE}
        .panel {
          position: fixed; right: 16px; bottom: 16px; z-index: 2200; display: grid; gap: 6px; max-width: 320px;
          padding: 10px 12px; border-radius: 12px; font: 13px/1.4 Roboto, Arial, "Noto Sans TC", sans-serif;
          color: #0f0f0f; background: #fff; box-shadow: 0 4px 16px rgba(0, 0, 0, .2);
        }
        .row { display: flex; gap: 6px; align-items: center; }
        .title { font-weight: 600; flex: 1; }
        select { flex: 1; min-width: 0; font: inherit; padding: 4px 6px; border-radius: 8px; border: 1px solid #ccc; background: #fff; color: inherit; }
        .status { margin: 0; font-size: 12px; color: #606060; overflow-wrap: anywhere; }
        .status:empty { display: none; }
        .close { padding: 2px 8px; }
        .panel[data-collapsed="true"] .body { display: none; }
        @media (prefers-color-scheme: dark) {
          .panel { color: #f1f1f1; background: #212121; }
          select { background: #121212; border-color: #555; }
          .status { color: #aaa; }
        }
      </style>
      <div class="panel" role="region" aria-label="Gemini Notebook 快速匯入">
        <div class="row"><span class="title">Gemini Notebook 快速匯入</span>
          <button class="close" type="button" aria-expanded="true" title="收合">－</button></div>
        <div class="body">
          <div class="row"><label for="target">匯入到</label><select id="target"></select></div>
          <div class="row"><button class="setup" type="button" hidden>連結 Google 帳戶並選擇筆記本</button></div>
          <p class="status" role="status" aria-live="polite"></p>
        </div>
      </div>`;
    const select = root.querySelector("select");
    const setup = root.querySelector(".setup");
    const status = root.querySelector(".status");
    const toggle = root.querySelector(".close");
    const box = root.querySelector(".panel");
    toggle.addEventListener("click", () => {
      const collapsed = box.dataset.collapsed !== "true";
      box.dataset.collapsed = String(collapsed);
      toggle.textContent = collapsed ? "＋" : "－";
      toggle.title = collapsed ? "展開" : "收合";
      toggle.setAttribute("aria-expanded", String(!collapsed));
    });
    setup.addEventListener("click", () => void send({ type: "YT_NOTEBOOK_SETUP" }));
    // The full list loads once per results page, after the remembered choice is shown.
    const loadList = async () => {
      if (notebooksLoaded) return;
      notebooksLoaded = true;
      const result = await send({ type: "YT_NOTEBOOK_LIST" });
      if (!result?.connected) {
        notebooksLoaded = false;
        showSetup(result?.message || "請先連結 Google 帳戶。");
        return;
      }
      const current = select.value;
      select.replaceChildren();
      for (const { name, displayName } of result.notebooks) select.append(new Option(displayName, name));
      select.append(new Option("＋ 新增筆記本…", "new"));
      select.value = result.notebooks.some(item => item.name === current) ? current : result.notebooks[0]?.name || "new";
    };
    select.addEventListener("change", async () => {
      let message;
      if (select.value === "new") {
        const title = prompt("新筆記本名稱", "YouTube 字幕")?.trim();
        if (!title) {
          void refreshTarget();
          return;
        }
        status.textContent = "正在建立筆記本…";
        message = { type: "YT_NOTEBOOK_SELECT", create: title };
      } else {
        message = { type: "YT_NOTEBOOK_SELECT", name: select.value, displayName: select.selectedOptions[0]?.textContent || "" };
      }
      const result = await send(message);
      if (result?.target) {
        notebooksLoaded = false;
        status.textContent = `之後會匯入到「${result.target.displayName}」。`;
      } else status.textContent = result?.message || "無法切換筆記本。";
      void refreshTarget();
    });
    function showSetup(text) {
      setup.hidden = false;
      select.disabled = true;
      status.textContent = text;
    }
    document.documentElement.append(host);
    return { host, select, setup, status, showSetup, loadList };
  }

  async function refreshTarget() {
    if (!panel) return;
    const saved = await chrome.storage.local.get([TARGET_KEY, TARGET_TITLE_KEY]);
    const name = saved[TARGET_KEY];
    if (typeof name === "string" && name) {
      if (![...panel.select.options].some(option => option.value === name)) {
        panel.select.replaceChildren(new Option(saved[TARGET_TITLE_KEY] || "上次選擇的筆記本", name), new Option("＋ 新增筆記本…", "new"));
        notebooksLoaded = false;
      }
      panel.select.value = name;
      panel.select.disabled = false;
      panel.setup.hidden = true;
      void panel.loadList();
    } else {
      panel.select.replaceChildren(new Option("尚未選擇", ""));
      panel.showSetup("第一次使用請先連結 Google 帳戶並選擇筆記本。");
    }
  }

  // ---- Result buttons -------------------------------------------------------------------------------------
  function label({ state, text } = {}) {
    if (state === "running") return text || "匯入中…";
    if (state === "done") return "✓ 已匯入筆記本";
    if (state === "duplicate") return "已在筆記本 · 再按重新上傳";
    if (state === "error") return "⚠ 匯入失敗，再試一次";
    return "⇪ 匯入筆記本";
  }

  function render(videoId) {
    const entry = states.get(videoId);
    for (const [button, id] of buttons) {
      if (id !== videoId) continue;
      button.textContent = label(entry);
      button.dataset.state = entry?.state || "";
      button.disabled = entry?.state === "running";
      button.title = entry?.message || "將這部影片的英文字幕加入 Gemini Notebook 筆記本";
    }
  }

  async function importVideo(videoId) {
    const previous = states.get(videoId);
    if (previous?.state === "running") return;
    const force = previous?.state === "duplicate";
    states.set(videoId, { state: "running", text: "排入佇列…" });
    render(videoId);
    const result = await send({ type: "YT_IMPORT", videoId, force });
    const state = result?.ok ? "done" : result?.code === "DUPLICATE" ? "duplicate" : result?.code === "SETUP" ? "" : "error";
    states.set(videoId, { state, message: result?.message });
    render(videoId);
    if (panel && result?.message) panel.status.textContent = result.message;
    if (result?.code === "SETUP" || result?.code === "SIGNED_OUT") void refreshTarget();
  }

  function attach(renderer) {
    const link = renderer.querySelector("a#video-title, a#thumbnail");
    const videoId = youtubeVideoFromUrl(link?.href)?.id;
    let host = renderer.querySelector(BUTTON_TAG);
    if (!videoId) {
      host?.remove();
      return;
    }
    if (!host) {
      host = document.createElement(BUTTON_TAG);
      host.style.cssText = "display:block;margin-top:8px;";
      const root = host.attachShadow({ mode: "closed" });
      root.innerHTML = `<style>${STYLE}</style><button type="button"></button>`;
      const button = root.querySelector("button");
      host.button = button;
      button.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        const id = buttons.get(button);
        if (id) void importVideo(id);
      });
      const anchor = renderer.querySelector("ytd-video-meta-block") || renderer.querySelector("#meta");
      if (!anchor) return;
      anchor.after(host);
    }
    // YouTube reuses result elements for new searches, so the button follows the current link.
    if (buttons.get(host.button) !== videoId) {
      buttons.set(host.button, videoId);
      render(videoId);
    }
  }

  function scan() {
    scanTimer = 0;
    if (!isResultsPage()) {
      panel?.host.remove();
      return;
    }
    if (!panel) {
      panel = createPanel();
      void refreshTarget();
    } else if (!panel.host.isConnected) document.documentElement.append(panel.host);
    for (const [button] of buttons) if (!button.isConnected) buttons.delete(button);
    document.querySelectorAll(RESULT).forEach(attach);
  }

  function schedule() {
    if (!scanTimer) scanTimer = setTimeout(scan, 300);
  }

  chrome.runtime.onMessage.addListener(message => {
    if (message?.type !== "YT_IMPORT_PROGRESS" || typeof message.text !== "string") return false;
    const entry = states.get(message.videoId);
    if (entry?.state === "running") {
      entry.text = message.text.slice(0, 40);
      render(message.videoId);
    }
    return false;
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes[TARGET_KEY] || changes[TARGET_TITLE_KEY])) void refreshTarget();
  });

  new MutationObserver(schedule).observe(document, { childList: true, subtree: true });
  document.addEventListener("yt-navigate-finish", schedule);
  schedule();
})();
