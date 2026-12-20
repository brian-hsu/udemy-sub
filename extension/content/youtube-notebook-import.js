(() => {
  "use strict";

  if (window.top !== window || globalThis.__dualClassroomNotebookImport) return;
  globalThis.__dualClassroomNotebookImport = true;

  const { youtubeVideoFromUrl } = globalThis.UdemyDual;
  const TARGET_KEY = "geminiNotebookYouTubeTarget";
  const TARGET_TITLE_KEY = "geminiNotebookYouTubeTargetTitle";
  const BUTTON_TAG = "dual-classroom-notebook-button";
  const RESULT = "ytd-search ytd-video-renderer";
  const states = new Map();
  const buttons = new Map();
  let panel;
  let playerControl;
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

  function createPlayerControl() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ytp-button";
    button.style.cssText = "display:inline-flex;align-items:center;justify-content:center;width:52px;min-width:52px;padding:0;color:#e8b6ff;";
    button.innerHTML = `<svg viewBox="0 0 32 24" aria-hidden="true" focusable="false"
      style="width:32px;height:24px;padding:0;pointer-events:none"
      fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M19 6.5V4H7a2.5 2.5 0 0 0-2.5 2.5v11A2.5 2.5 0 0 0 7 20h12v-2.5M8.5 4v16m3.5-11h3m-3 4h2"/>
      <circle cx="24" cy="12" r="5.5"/>
      <path d="M24 9.5v5m-2.5-2.5h5"/>
    </svg>`;
    button.title = "加入 Gemini Notebook";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-expanded", "false");

    const host = document.createElement("dual-classroom-player-notebook");
    host.hidden = true;
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>${STYLE}
        :host {
          position: absolute; z-index: 80; right: 12px; bottom: 72px; width: max-content; max-width: min(300px, calc(100% - 24px));
          box-sizing: border-box; padding: 12px; border-radius: 12px; color: #fff; background: #212121;
          font: 13px/1.4 Roboto, Arial, "Noto Sans TC", sans-serif;
        }
        :host([hidden]) { display: none; }
        button { --fg: #fff; --bg: rgba(255, 255, 255, .14); --hover: rgba(255, 255, 255, .24); }
        .actions { display: flex; flex-wrap: wrap; gap: 6px; }
        p { margin: 0 0 8px; overflow-wrap: anywhere; }
        [role="status"]:empty { display: none; }
      </style>
      <section aria-label="加入 Gemini Notebook" tabindex="-1">
        <p class="target"></p>
        <p role="status"></p>
        <div class="actions">
          <button type="button" class="upload" disabled>匯入英文字幕</button>
          <button type="button" class="setup" disabled>連結 Google 帳戶</button>
        </div>
      </section>`;
    const targetText = root.querySelector(".target");
    const status = root.querySelector('[role="status"]');
    const upload = root.querySelector(".upload");
    const setup = root.querySelector(".setup");
    const control = { button, host, videoId: "", target: null, close, render, refreshTarget: refresh };
    let pendingTarget;

    function close(restoreFocus = false) {
      pendingTarget = undefined;
      host.hidden = true;
      button.setAttribute("aria-expanded", "false");
      if (restoreFocus) button.focus();
    }

    function render() {
      const entry = states.get(control.videoId);
      const duplicate = control.target && entry?.duplicateTarget === control.target.name;
      upload.disabled = !control.target || entry?.state === "running";
      upload.textContent = duplicate ? "仍要上傳" : "匯入英文字幕";
      status.textContent = entry?.duplicateTarget && !duplicate ? "" : entry?.text || entry?.message || "";
    }

    async function refresh() {
      control.target = null;
      setup.disabled = true;
      targetText.textContent = "正在確認 Google 連結狀態…";
      render();
      const request = pendingTarget = send({ type: "YT_NOTEBOOK_STATE" });
      const result = await request;
      if (pendingTarget !== request) return;
      const connected = result?.connected === true;
      control.target = connected ? result.target : null;
      targetText.textContent = control.target ? `匯入到「${control.target.displayName}」` : result?.message
        || (connected ? "Google 帳戶已連結，請選擇要記住的筆記本。" : "尚未連結 Google 帳戶。連結後可選擇並記住筆記本。");
      setup.textContent = control.target ? "切換筆記本" : connected ? "選擇筆記本" : "連結 Google 帳戶";
      setup.disabled = result?.ok === false;
      render();
    }

    button.addEventListener("click", event => {
      event.stopPropagation();
      if (!host.hidden) close();
      else {
        host.hidden = false;
        button.setAttribute("aria-expanded", "true");
        root.querySelector("section").focus();
        void refresh();
      }
    });
    host.addEventListener("click", event => event.stopPropagation());
    host.addEventListener("keydown", event => {
      if (event.key === "Escape") close(true);
      event.stopPropagation();
    });
    upload.addEventListener("click", () => {
      const videoId = youtubeVideoFromUrl(location.href)?.id;
      if (videoId === control.videoId && control.target) {
        void importVideo(videoId, { fromPlayer: true, targetName: control.target.name });
      }
    });
    setup.addEventListener("click", async () => {
      const result = await send({ type: "YT_NOTEBOOK_SETUP" });
      if (!result?.ok) status.textContent = result?.message || "無法開啟設定，請稍後再試。";
    });
    return control;
  }

  function syncPlayer() {
    const videoId = location.pathname === "/watch" && youtubeVideoFromUrl(location.href)?.id;
    const player = videoId && document.querySelector("#movie_player");
    const controls = player && player.querySelector(".ytp-chrome-controls .ytp-right-controls");
    if (!controls) {
      playerControl?.close();
      playerControl?.host.remove();
      playerControl?.button.remove();
      return;
    }
    playerControl ||= createPlayerControl();
    const { button, host } = playerControl;
    if (button.parentElement !== controls) controls.prepend(button);
    if (host.parentElement !== player) player.append(host);
    if (playerControl.videoId !== videoId) {
      playerControl.close();
      playerControl.videoId = videoId;
    }
  }

  // ---- Import state shared by search and player controls ----------------------------------------------------
  function label({ state, text } = {}) {
    if (state === "running") return text || "匯入中…";
    if (state === "done") return "✓ 已匯入筆記本";
    if (state === "duplicate") return "已在筆記本 · 再按重新上傳";
    if (state === "error") return "⚠ 匯入失敗，再試一次";
    return "⇪ 匯入筆記本";
  }

  function render(videoId) {
    const entry = states.get(videoId);
    if (playerControl?.videoId === videoId && !playerControl.host.hidden) playerControl.render();
    for (const [button, id] of buttons) {
      if (id !== videoId) continue;
      button.textContent = label(entry);
      button.dataset.state = entry?.state || "";
      button.disabled = entry?.state === "running";
      button.title = entry?.message || "將這部影片的英文字幕加入 Gemini Notebook 筆記本";
    }
  }

  async function importVideo(videoId, options) {
    const previous = states.get(videoId);
    if (previous?.state === "running") return;
    states.set(videoId, { state: "running", text: "排入佇列…" });
    render(videoId);
    const result = await send({ type: "YT_IMPORT", videoId, duplicateTarget: previous?.duplicateTarget, ...options });
    const state = result?.ok ? "done" : result?.code === "DUPLICATE" ? "duplicate" : result?.code === "SETUP" ? "" : "error";
    states.set(videoId, { state, message: result?.message, duplicateTarget: result?.duplicateTarget });
    render(videoId);
    if (panel && result?.message) panel.status.textContent = result.message;
    if (result?.code === "SETUP" || result?.code === "SIGNED_OUT") void refreshTarget();
    if (options?.fromPlayer && ["SETUP", "SIGNED_OUT", "TARGET_CHANGED"].includes(result?.code)
      && playerControl?.videoId === videoId && !playerControl.host.hidden) void playerControl.refreshTarget();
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
    syncPlayer();
    for (const [button] of buttons) if (!button.isConnected) buttons.delete(button);
    if (!isResultsPage()) {
      panel?.host.remove();
      return;
    }
    if (!panel) {
      panel = createPanel();
      void refreshTarget();
    } else if (!panel.host.isConnected) document.documentElement.append(panel.host);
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
    if (area !== "local") return;
    if (changes[TARGET_KEY] || changes[TARGET_TITLE_KEY]) void refreshTarget();
    if (playerControl && !playerControl.host.hidden
      && (changes[TARGET_KEY] || changes[TARGET_TITLE_KEY] || changes.geminiNotebookConnected)) {
      void playerControl.refreshTarget();
    }
  });
  document.addEventListener("click", event => {
    if (playerControl && !playerControl.host.hidden
      && !event.composedPath().includes(playerControl.button) && !event.composedPath().includes(playerControl.host)) {
      playerControl.close();
    }
  }, true);

  new MutationObserver(schedule).observe(document, { childList: true, subtree: true });
  document.addEventListener("yt-navigate-finish", schedule);
  schedule();
})();
