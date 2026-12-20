// Import English captions from the current YouTube player or from a muted tab opened for a search result.
import { createNotebookClient, isNotebookName, UPLOADS_PER_MINUTE } from "../export/notebook.js";
import { exportYouTubeVideo, youtubeSources } from "../export/youtube.js";

const { youtubeVideoFromUrl } = UdemyDual;

export const YOUTUBE_TARGET_KEY = "geminiNotebookYouTubeTarget";
export const YOUTUBE_TARGET_TITLE_KEY = "geminiNotebookYouTubeTargetTitle";
const VIDEO_ID = /^[\w-]{6,64}$/;
const READ_TIMEOUT_MS = 75000;
const SETUP_PAGE = "export/notebook-setup.html";

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

export function isYouTubeSender(sender, runtimeId = chrome.runtime.id) {
  if (sender?.id !== runtimeId || !Number.isInteger(sender.tab?.id) || sender.frameId !== 0) return false;
  try {
    const url = new URL(sender.tab.url || sender.url);
    return url.protocol === "https:" && (url.hostname === "youtube.com" || url.hostname.endsWith(".youtube.com"));
  } catch {
    return false;
  }
}

export function createYouTubeImporter({ chromeApi = globalThis.chrome, notebook = createNotebookClient({ chromeApi }) } = {}) {
  const local = chromeApi.storage.local;
  const recentUploads = [];
  let queue = Promise.resolve();

  async function target() {
    const saved = await local.get([YOUTUBE_TARGET_KEY, YOUTUBE_TARGET_TITLE_KEY]);
    const name = saved[YOUTUBE_TARGET_KEY];
    if (!isNotebookName(name)) return null;
    const title = typeof saved[YOUTUBE_TARGET_TITLE_KEY] === "string" ? saved[YOUTUBE_TARGET_TITLE_KEY].slice(0, 200) : "";
    return { name, displayName: title || "上次選擇的筆記本" };
  }

  async function state() {
    return { connected: await notebook.isConnected(), target: await target() };
  }

  async function select(name, displayName) {
    if (!isNotebookName(name)) throw new Error("請選擇有效的筆記本。");
    await local.set({ [YOUTUBE_TARGET_KEY]: name, [YOUTUBE_TARGET_TITLE_KEY]: String(displayName || "").slice(0, 200) });
    return target();
  }

  async function openSetup(openerTab) {
    await chromeApi.tabs.create({ url: chromeApi.runtime.getURL(SETUP_PAGE), openerTabId: openerTab?.id,
      ...(Number.isInteger(openerTab?.index) ? { index: openerTab.index + 1 } : {}) });
  }

  // Asks the video tab's content script until the player has loaded the video (and any ad is over).
  async function readFromTab(tabId, videoId) {
    const deadline = Date.now() + READ_TIMEOUT_MS;
    let last = { status: 503 };
    while (Date.now() < deadline) {
      await wait(1500);
      let response;
      try {
        response = await chromeApi.tabs.sendMessage(tabId, { type: "YOUTUBE_EXPORT_REQUEST", videoId }, { frameId: 0 });
      } catch {
        continue;
      }
      last = response || last;
      if (response?.status === 200 && ["ok", "missing"].includes(response.data?.status)) return response;
    }
    return last;
  }

  async function readSearchResult(videoUrl, videoId, openerTab) {
    const tab = await chromeApi.tabs.create({
      url: videoUrl, active: false, openerTabId: openerTab?.id,
      ...(Number.isInteger(openerTab?.index) ? { index: openerTab.index + 1 } : {}),
    });
    try {
      await chromeApi.tabs.update(tab.id, { muted: true }).catch(() => {});
      return await readFromTab(tab.id, videoId);
    } finally {
      await chromeApi.tabs.remove(tab.id).catch(() => {});
    }
  }

  async function throttle() {
    while (recentUploads.length >= UPLOADS_PER_MINUTE) {
      const delay = recentUploads[0] + 60000 - Date.now();
      if (delay > 0) await wait(delay);
      recentUploads.shift();
    }
    recentUploads.push(Date.now());
  }

  async function importVideo({ videoId, fromPlayer, targetName, duplicateTarget }, tab, report = () => {}) {
    if (!VIDEO_ID.test(videoId || "")) return { ok: false, message: "無法辨識這部影片。" };
    if (fromPlayer && youtubeVideoFromUrl(tab.url)?.id !== videoId) {
      return { ok: false, message: "YouTube 分頁已切換影片，請從要匯入的影片再試一次。" };
    }
    const chosen = await target();
    if (fromPlayer && chosen && targetName !== chosen.name) {
      return { ok: false, code: "TARGET_CHANGED", message: "目標筆記本已變更，請確認後再匯入。" };
    }
    if (!chosen || !await notebook.isConnected()) {
      await openSetup(tab);
      return { ok: false, code: "SETUP", message: "請先在新開的分頁連結 Google 帳戶並選擇筆記本。" };
    }
    report("讀取字幕…");
    const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const result = await exportYouTubeVideo({ videoUrl, request: () => fromPlayer
      ? chromeApi.tabs.sendMessage(tab.id, { type: "YOUTUBE_EXPORT_REQUEST", videoId }, { frameId: 0 })
      : readSearchResult(videoUrl, videoId, tab) });
    if (!result.text) return { ok: false, message: result.message || "這部影片沒有可匯入的英文字幕。" };
    const parts = youtubeSources(result);
    report("檢查筆記本…");
    const existing = await notebook.listSources(chosen.name);
    const titles = new Set(parts.map(part => part.title));
    if (duplicateTarget !== chosen.name && existing.some(source => titles.has(source.displayName))) {
      return { ok: false, code: "DUPLICATE", duplicateTarget: chosen.name,
        message: `「${chosen.displayName}」已有這部影片。再次確認才會重新上傳。` };
    }
    for (const [index, part] of parts.entries()) {
      report(parts.length > 1 ? `上傳中 ${index + 1}/${parts.length}…` : "上傳中…");
      await throttle();
      await notebook.uploadText(chosen.name, part.title, part.text);
    }
    const kind = result.automatic ? "（自動產生字幕）" : "";
    return { ok: true, message: `已加入「${chosen.displayName}」${kind}，Gemini Notebook 會在背景處理字幕。` };
  }

  // Imports share the per-minute upload quota.
  function enqueue(request, tab, report) {
    const run = queue.then(() => importVideo(request, tab, report));
    queue = run.catch(() => {});
    return run;
  }

  async function handle(message, sender) {
    if (message.type === "YT_NOTEBOOK_STATE") return state();
    if (message.type === "YT_NOTEBOOK_LIST") {
      if (!await notebook.isConnected()) return { connected: false, notebooks: [] };
      return { connected: true, notebooks: await notebook.listNotebooks(), target: await target() };
    }
    if (message.type === "YT_NOTEBOOK_SELECT") {
      if (message.create) {
        const created = await notebook.createNotebook(String(message.create).slice(0, 200));
        return { target: await select(created.name, created.displayName) };
      }
      return { target: await select(message.name, message.displayName) };
    }
    if (message.type === "YT_NOTEBOOK_SETUP") {
      await openSetup(sender.tab);
      return { ok: true };
    }
    if (message.type === "YT_IMPORT") {
      const report = (text) => {
        void chromeApi.tabs.sendMessage(sender.tab.id, { type: "YT_IMPORT_PROGRESS", videoId: message.videoId, text },
          { frameId: 0 }).catch(() => {});
      };
      return enqueue({
        videoId: message.videoId, fromPlayer: message.fromPlayer === true,
        targetName: message.targetName, duplicateTarget: message.duplicateTarget,
      }, sender.tab, report);
    }
    return undefined;
  }

  const TYPES = new Set(["YT_NOTEBOOK_STATE", "YT_NOTEBOOK_LIST", "YT_NOTEBOOK_SELECT", "YT_NOTEBOOK_SETUP", "YT_IMPORT"]);

  // Returns true when it answers the message asynchronously.
  function onMessage(message, sender, respond) {
    if (!TYPES.has(message?.type) || !isYouTubeSender(sender, chromeApi.runtime.id)) return false;
    handle(message, sender).then(respond, error => respond({ ok: false, code: error?.code, message: error?.message || "匯入失敗，請稍後再試。" }));
    return true;
  }

  return { state, select, importVideo, onMessage };
}
