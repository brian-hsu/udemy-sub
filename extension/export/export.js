import { UPLOAD_MODES, exportCourse, notebookSources } from "./course.js";
import { fetchCaptions } from "../background/captions.js";
import { CLIENT_ID_KEY, UPLOADS_PER_MINUTE, createNotebookClient, isClientId, redirectUrl } from "./notebook.js";

const { udemyCourseFromUrl } = UdemyDual;
const byId = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const course = udemyCourseFromUrl(params.get("course"));
const tab = Number(params.get("tab"));
const start = byId("start");
const cancel = byId("cancel");
const status = byId("status");
const progress = byId("progress");
const download = byId("download");
const upload = byId("upload");
const notebookSelect = byId("notebookSelect");
const notebookStatus = byId("notebookStatus");
const uploadProgress = byId("uploadProgress");
const refreshNotebooks = byId("refreshNotebooks");
const disconnect = byId("disconnect");
const oauthSettings = byId("oauthSettings");
const clientIdInput = byId("clientId");
const clientIdStatus = byId("clientIdStatus");
const uploadMode = byId("uploadMode");
const cancelUpload = byId("cancelUpload");
const notebook = createNotebookClient();
const UPLOAD_MODE_KEY = "geminiNotebookUploadMode";
// Free Gemini Notebook plans allow 50 sources per notebook; paid plans allow more.
const FREE_SOURCE_LIMIT = 50;
let job;
let busy = false;
let fileUrl;
let exportResult;

function showStatus(text, kind = "") {
  status.textContent = text;
  status.dataset.kind = kind;
}

function showNotebookStatus(text, kind = "") {
  notebookStatus.textContent = text;
  notebookStatus.dataset.kind = kind;
}

function setBusy(value) {
  busy = value;
  start.disabled = value;
  upload.disabled = value;
  notebookSelect.disabled = value;
  uploadMode.disabled = value;
  refreshNotebooks.disabled = value;
  disconnect.disabled = value;
}

function resetDownload() {
  if (fileUrl) URL.revokeObjectURL(fileUrl);
  fileUrl = undefined;
  download.hidden = true;
  download.removeAttribute("href");
}

async function request(path) {
  try {
    return await chrome.tabs.sendMessage(tab, { type: "COURSE_EXPORT_REQUEST", course: course.url, path }, { frameId: 0 });
  } catch {
    throw new Error("無法連線至原本的 Udemy 分頁。請重新整理課程頁，再從擴充功能開啟匯出。");
  }
}

function updateProgress({ phase, completed, total }) {
  if (phase === "curriculum") {
    progress.removeAttribute("value");
    showStatus("正在讀取課程章節…");
    return;
  }
  progress.max = Math.max(1, total);
  progress.value = completed;
  showStatus(`正在讀取字幕：${completed} / ${total} 個單元`);
}

const exportSummary = (result) =>
  `已匯出 ${result.exported} / ${result.total} 個影片單元；無英文字幕 ${result.missing} 個、讀取失敗 ${result.failed} 個。`;

// Reads the course once; both the download and the Gemini Notebook upload reuse the result.
async function runExport() {
  resetDownload();
  exportResult = undefined;
  cancel.hidden = false;
  cancel.disabled = false;
  progress.hidden = false;
  try {
    const result = await exportCourse({
      courseUrl: course.url, signal: job.signal, request, onProgress: updateProgress,
      readCaptions: async (url, signal) => (await fetchCaptions(url, { signal })).vtt,
    });
    if (!result.text) {
      showStatus(`沒有可下載的英文字幕。${exportSummary(result)}`, "warning");
      return undefined;
    }
    fileUrl = URL.createObjectURL(new Blob([result.text], { type: "text/plain;charset=utf-8" }));
    download.href = fileUrl;
    download.download = result.filename;
    download.hidden = false;
    showStatus(`${exportSummary(result)}可以下載 TXT，或直接上傳至 Gemini Notebook。`, result.missing || result.failed ? "warning" : "");
    exportResult = result;
    return result;
  } catch (error) {
    if (job.signal.aborted) showStatus("已取消匯出，未產生檔案。");
    else showStatus(error?.message || "無法匯出字幕，請稍後再試。", "error");
    return undefined;
  } finally {
    progress.hidden = true;
    cancel.hidden = true;
  }
}

async function startExport() {
  if (busy) return;
  setBusy(true);
  job = new AbortController();
  try {
    await runExport();
  } finally {
    job.abort();
    job = undefined;
    setBusy(false);
  }
}

function setConnected(connected) {
  refreshNotebooks.hidden = !connected;
  disconnect.hidden = !connected;
}

function renderNotebooks(notebooks, selected = notebookSelect.value) {
  notebookSelect.replaceChildren(notebookSelect.options[0]);
  for (const { name, displayName } of notebooks) notebookSelect.append(new Option(displayName, name));
  notebookSelect.value = notebooks.some(item => item.name === selected) ? selected : "new";
}

async function loadNotebooks({ quiet = false } = {}) {
  try {
    const notebooks = await notebook.listNotebooks();
    renderNotebooks(notebooks);
    setConnected(true);
    if (!quiet) showNotebookStatus(`已載入 ${notebooks.length} 個筆記本。`);
  } catch (error) {
    if (error?.code === "SIGNED_OUT") setConnected(false);
    if (!quiet || error?.code !== "SIGNED_OUT") showNotebookStatus(error?.message || "無法載入筆記本清單。", "error");
  }
}

function handleNotebookError(error, uploaded) {
  const done = uploaded ? `已加入 ${uploaded.done} / ${uploaded.total} 個來源，其餘未上傳，已加入的來源會保留在筆記本中。` : "";
  if (job?.signal.aborted) {
    showNotebookStatus(`已停止上傳。${done}`, "warning");
    return;
  }
  if (error?.code === "NO_CLIENT") oauthSettings.open = true;
  showNotebookStatus(`${error?.message || "無法上傳至 Gemini Notebook，請稍後再試。"}${done ? ` ${done}` : ""}`, "error");
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
}

async function uploadToNotebook() {
  if (busy) return;
  // chrome.permissions.request must start inside the click gesture, before any other await.
  const permitted = notebook.requestPermissions().catch(() => false);
  setBusy(true);
  job = new AbortController();
  const { signal } = job;
  let uploaded;
  showNotebookStatus("正在連結 Google 帳戶…");
  try {
    if (!await permitted) {
      showNotebookStatus("需要允許擴充功能存取 Google 帳戶與 Gemini Notebook，才能上傳。", "error");
      return;
    }
    await notebook.connect();
    setConnected(true);
    showNotebookStatus(exportResult ? "正在準備上傳…" : "正在匯出課程字幕…");
    const result = exportResult || await runExport();
    if (!result) {
      showNotebookStatus("沒有可上傳的字幕，請查看上方的匯出狀態。", "warning");
      return;
    }
    const parts = notebookSources(result, uploadMode.value);
    if (!parts.length) {
      showNotebookStatus("沒有可上傳的英文字幕。", "warning");
      return;
    }
    let target = notebookSelect.value;
    let targetName = notebookSelect.selectedOptions[0]?.textContent || "";
    const existing = target === "new" ? 0 : (await notebook.listSources(target, { signal })).length;
    if (existing + parts.length > FREE_SOURCE_LIMIT) {
      const where = existing ? `筆記本已有 ${existing} 個來源，` : "";
      const proceed = confirm(`這次要上傳 ${parts.length} 個來源，${where}超過免費方案每個筆記本 ${FREE_SOURCE_LIMIT} 個來源的上限。\n\n`
        + "付費方案（Plus、Pro、Ultra）的上限較高，可以繼續；免費方案超過的部分會上傳失敗，建議改用「每個章節一個來源」。\n\n仍要繼續上傳嗎？");
      if (!proceed) {
        showNotebookStatus("已取消上傳。可以把「上傳方式」改成「每個章節一個來源」後再試。");
        return;
      }
    }
    if (target === "new") {
      showNotebookStatus("正在建立筆記本…");
      const created = await notebook.createNotebook(result.title, { signal });
      notebookSelect.append(new Option(created.displayName, created.name));
      notebookSelect.value = created.name;
      target = created.name;
      targetName = created.displayName;
    }
    uploadProgress.hidden = false;
    uploadProgress.max = parts.length;
    uploadProgress.value = 0;
    cancelUpload.hidden = false;
    cancelUpload.disabled = false;
    uploaded = { done: 0, total: parts.length };
    const sources = [];
    const recent = [];
    for (const [index, part] of parts.entries()) {
      // Keep sequential uploads in course order and under the per-minute upload quota.
      while (recent.length >= UPLOADS_PER_MINUTE) {
        const delay = recent[0] + 60000 - Date.now();
        if (delay > 0) {
          showNotebookStatus(`已上傳 ${index} / ${parts.length} 個來源。Gemini Notebook 每分鐘最多上傳 20 個，${Math.ceil(delay / 1000)} 秒後繼續…`);
          await wait(delay, signal);
        }
        recent.shift();
      }
      recent.push(Date.now());
      showNotebookStatus(`正在上傳第 ${index + 1} / ${parts.length} 個來源：${part.title}`);
      sources.push(await notebook.uploadText(target, part.title, part.text, { signal }));
      uploaded.done = index + 1;
      uploadProgress.value = index + 1;
    }
    uploaded = undefined;
    showNotebookStatus("已全部上傳，Gemini Notebook 正在處理字幕…");
    const { processing, failed } = await notebook.waitForSources(target, sources.map(source => source.name), {
      signal, onProgress: (done, total) => showNotebookStatus(`Gemini Notebook 正在處理字幕：${done} / ${total} 個來源完成`),
    });
    const notes = [];
    if (failed.length) notes.push(`其中 ${failed.length} 個來源處理失敗：${failed[0].error.message}`);
    if (processing) notes.push(`還有 ${processing} 個來源仍在處理，稍後即可在筆記本中使用。`);
    const skipped = result.missing + result.failed;
    if (skipped && uploadMode.value !== "course") notes.push(`${skipped} 個單元沒有英文字幕，未建立來源。`);
    else if (skipped) notes.push(`有 ${skipped} 個單元沒有字幕內容。`);
    showNotebookStatus(`已將 ${parts.length} 個來源加入「${targetName}」。${notes.join("")}`, notes.length ? "warning" : "");
  } catch (error) {
    handleNotebookError(error, uploaded);
  } finally {
    uploadProgress.hidden = true;
    cancelUpload.hidden = true;
    job.abort();
    job = undefined;
    setBusy(false);
  }
}

async function initOAuthSettings() {
  byId("redirectUri").textContent = redirectUrl(chrome.runtime.id);
  const custom = (await chrome.storage.local.get(CLIENT_ID_KEY))[CLIENT_ID_KEY];
  clientIdInput.value = isClientId(custom) ? custom : "";
  if (!await notebook.clientId()) {
    clientIdStatus.textContent = "這個版本沒有內建 OAuth Client ID，請填入你自己的 Client ID。";
  }
  byId("saveClientId").addEventListener("click", async () => {
    const value = clientIdInput.value.trim();
    if (!isClientId(value)) {
      clientIdStatus.textContent = "格式不正確。Client ID 應以 .apps.googleusercontent.com 結尾。";
      clientIdStatus.dataset.kind = "error";
      return;
    }
    await notebook.disconnect();
    await chrome.storage.local.set({ [CLIENT_ID_KEY]: value });
    renderNotebooks([]);
    setConnected(false);
    clientIdStatus.textContent = "已儲存。下次上傳時會用這個 Client ID 重新登入。";
    clientIdStatus.dataset.kind = "";
  });
  byId("clearClientId").addEventListener("click", async () => {
    await notebook.disconnect();
    await chrome.storage.local.remove(CLIENT_ID_KEY);
    clientIdInput.value = "";
    renderNotebooks([]);
    setConnected(false);
    clientIdStatus.dataset.kind = "";
    clientIdStatus.textContent = await notebook.clientId()
      ? "已改回內建設定。"
      : "已清除。這個版本沒有內建 OAuth Client ID，請填入你自己的 Client ID。";
  });
}

if (course && Number.isSafeInteger(tab) && tab > 0) {
  const link = byId("courseLink");
  link.href = course.url;
  link.hidden = false;
  setBusy(false);
  start.addEventListener("click", startExport);
  upload.addEventListener("click", uploadToNotebook);
  cancelUpload.addEventListener("click", () => {
    cancelUpload.disabled = true;
    showNotebookStatus("正在停止上傳…");
    job?.abort();
  });
  void (async () => {
    try {
      const saved = (await chrome.storage.local.get(UPLOAD_MODE_KEY))[UPLOAD_MODE_KEY];
      if (UPLOAD_MODES.includes(saved) && !busy) uploadMode.value = saved;
    } catch { /* Keep the default mode. */ }
  })();
  uploadMode.addEventListener("change", () => {
    void chrome.storage.local.set({ [UPLOAD_MODE_KEY]: uploadMode.value }).catch(() => {});
  });
  cancel.addEventListener("click", () => {
    cancel.disabled = true;
    showStatus("正在取消…");
    job?.abort();
  });
  refreshNotebooks.addEventListener("click", async () => {
    if (busy) return;
    setBusy(true);
    try { await loadNotebooks(); } finally { setBusy(false); }
  });
  disconnect.addEventListener("click", async () => {
    if (busy) return;
    setBusy(true);
    try {
      await notebook.disconnect();
      renderNotebooks([]);
      setConnected(false);
      showNotebookStatus("已中斷 Google 連結。");
    } finally { setBusy(false); }
  });
  window.addEventListener("pagehide", () => {
    job?.abort();
    resetDownload();
  });
  void initOAuthSettings();
  void (async () => {
    if (await notebook.isConnected()) await loadNotebooks({ quiet: true });
  })();
} else {
  setBusy(true);
  showStatus("請在 Udemy 課程頁開啟「雙語課堂」面板，按「課程字幕匯出」的「匯出／上傳」。", "error");
}
