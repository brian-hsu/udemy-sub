import { createNotebookClient, isNotebookName } from "./notebook.js";
import { YOUTUBE_TARGET_KEY, YOUTUBE_TARGET_TITLE_KEY } from "../background/youtube-import.js";

const byId = (id) => document.getElementById(id);
const notebook = createNotebookClient();
const connect = byId("connect");
const disconnect = byId("disconnect");
const select = byId("notebookSelect");
const save = byId("save");
const newName = byId("newName");
const newNameField = byId("newNameField");
const connectStatus = byId("connectStatus");
const targetStatus = byId("targetStatus");
let busy = false;

function show(element, text, kind = "") {
  element.textContent = text;
  element.dataset.kind = kind;
}

function setBusy(value) {
  busy = value;
  connect.disabled = value;
  disconnect.disabled = value;
  select.disabled = value || connect.hidden === false;
  save.disabled = value || connect.hidden === false;
  newName.disabled = value;
}

function setConnected(connected) {
  connect.hidden = connected;
  disconnect.hidden = !connected;
  setBusy(busy);
}

function syncNewName() {
  newNameField.hidden = select.value !== "new";
}

async function loadNotebooks() {
  const notebooks = await notebook.listNotebooks();
  const saved = (await chrome.storage.local.get(YOUTUBE_TARGET_KEY))[YOUTUBE_TARGET_KEY];
  select.replaceChildren(select.options[0]);
  for (const { name, displayName } of notebooks) select.append(new Option(displayName, name));
  select.value = notebooks.some(item => item.name === saved) ? saved : notebooks[0]?.name || "new";
  syncNewName();
  setConnected(true);
  const current = notebooks.find(item => item.name === saved);
  show(connectStatus, `已連結 Google 帳戶，載入 ${notebooks.length} 個筆記本。`);
  show(targetStatus, current ? `目前快速匯入到「${current.displayName}」。` : "請選擇筆記本並儲存，下次匯入會自動選用。");
}

connect.addEventListener("click", async () => {
  if (busy) return;
  // chrome.permissions.request must start inside the click gesture, before any other await.
  const permitted = notebook.requestPermissions().catch(() => false);
  setBusy(true);
  show(connectStatus, "正在連結 Google 帳戶…");
  try {
    if (!await permitted) {
      show(connectStatus, "需要允許擴充功能存取 Google 帳戶與 Gemini Notebook。", "error");
      return;
    }
    await notebook.connect();
    await loadNotebooks();
  } catch (error) {
    show(connectStatus, error?.message || "無法連結 Google 帳戶，請稍後再試。", "error");
  } finally {
    setBusy(false);
  }
});

disconnect.addEventListener("click", async () => {
  if (busy) return;
  setBusy(true);
  try {
    await notebook.disconnect();
    select.replaceChildren(select.options[0]);
    syncNewName();
    setConnected(false);
    show(connectStatus, "已中斷 Google 連結。");
  } finally {
    setBusy(false);
  }
});

select.addEventListener("change", syncNewName);

save.addEventListener("click", async () => {
  if (busy) return;
  setBusy(true);
  try {
    let name = select.value;
    let displayName = select.selectedOptions[0]?.textContent || "";
    if (name === "new") {
      const title = newName.value.trim();
      if (!title) {
        show(targetStatus, "請輸入新筆記本名稱。", "error");
        return;
      }
      show(targetStatus, "正在建立筆記本…");
      const created = await notebook.createNotebook(title);
      select.append(new Option(created.displayName, created.name));
      select.value = created.name;
      syncNewName();
      ({ name, displayName } = created);
    }
    if (!isNotebookName(name)) throw new Error("請選擇有效的筆記本。");
    await chrome.storage.local.set({ [YOUTUBE_TARGET_KEY]: name, [YOUTUBE_TARGET_TITLE_KEY]: displayName.slice(0, 200) });
    show(targetStatus, `已儲存。從 YouTube 快速匯入的字幕會加入「${displayName}」。可以關閉這個分頁。`);
  } catch (error) {
    show(targetStatus, error?.message || "無法儲存選擇，請稍後再試。", "error");
  } finally {
    setBusy(false);
  }
});

syncNewName();
setBusy(false);
void (async () => {
  try {
    if (await notebook.isConnected()) {
      setBusy(true);
      await loadNotebooks();
    }
  } catch (error) {
    if (error?.code !== "SIGNED_OUT") show(connectStatus, error?.message || "無法載入筆記本清單。", "error");
    setConnected(false);
  } finally {
    setBusy(false);
  }
})();
