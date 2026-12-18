// Gemini Notebook API client: OAuth through chrome.identity, notebook listing and plain-text source uploads.
// https://developers.google.com/notebook/docs

export const NOTEBOOK_SCOPE = "https://www.googleapis.com/auth/notebook";
// OAuth "Web application" client owned by the maintainer. Its authorized redirect URI must be
// https://<extension id>.chromiumapp.org/ — the manifest key pins the extension ID.
export const BUILTIN_CLIENT_ID = "1077114635651-6g8keb8b4u0rfqg5fmlr8ahpbh5hv9ah.apps.googleusercontent.com";
export const CLIENT_ID_KEY = "geminiNotebookClientId";
export const CONNECTED_KEY = "geminiNotebookConnected";
export const NOTEBOOK_PERMISSIONS = Object.freeze({
  permissions: ["identity"],
  origins: ["https://notebook.googleapis.com/*", "https://oauth2.googleapis.com/*"],
});
const TOKEN_KEY = "geminiNotebookToken";
const API = "https://notebook.googleapis.com";
const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const REVOKE = "https://oauth2.googleapis.com/revoke";
const CLIENT_ID = /^[0-9]{6,30}-[0-9a-z]{8,64}\.apps\.googleusercontent\.com$/;
const NOTEBOOK_NAME = /^notebooks\/[A-Za-z0-9_-]{1,200}$/;
const SOURCE_NAME = /^notebooks\/[A-Za-z0-9_-]{1,200}\/sources\/[A-Za-z0-9_-]{1,200}$/;
const MAX_NOTEBOOK_PAGES = 10;
const MAX_SOURCE_PAGES = 10;
// UploadSource allows 20 uploads per user per minute; stay under it instead of waiting on 429s.
export const UPLOADS_PER_MINUTE = 18;
const MAX_RETRIES = 3;

export class NotebookError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "NotebookError";
    this.code = code;
  }
}

export const isClientId = (value) => typeof value === "string" && CLIENT_ID.test(value);
export const isNotebookName = (value) => typeof value === "string" && NOTEBOOK_NAME.test(value);
export const redirectUrl = (extensionId) => `https://${extensionId}.chromiumapp.org/`;
const clip = (value, length) => Array.from(String(value || "")).slice(0, length).join("");

function retryDelay(data) {
  const info = data?.error?.details?.find?.(item => String(item?.["@type"] || "").endsWith("RetryInfo"));
  const seconds = Number.parseFloat(info?.retryDelay);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 30) * 1000 : undefined;
}

export function apiError(status, data) {
  const error = data?.error || {};
  const reasons = (Array.isArray(error.details) ? error.details : []).map(item => item?.reason).filter(Boolean);
  const message = typeof error.message === "string" ? error.message : "";
  if (reasons.includes("WORKSPACE_ACCOUNT_NOT_SUPPORTED") || /workspace/i.test(message)) {
    return new NotebookError("Gemini Notebook API 目前只支援個人 Google 帳戶，不支援 Google Workspace 帳戶。", "WORKSPACE");
  }
  if (status === 404 && /account not found/i.test(message)) {
    return new NotebookError("這個 Google 帳戶還沒用過 Gemini Notebook。請先開啟 notebook.google.com 登入一次，再重試。", "NO_ACCOUNT");
  }
  if (reasons.includes("SERVICE_DISABLED") || reasons.includes("ACCESS_TOKEN_SCOPE_INSUFFICIENT") || status === 401) {
    return new NotebookError("Google 授權無效、已過期，或 OAuth 專案未啟用 Gemini Notebook API。請中斷連結後重新連結。", "AUTH");
  }
  if (status === 403) return new NotebookError("Google 拒絕這項操作。請確認你是這個筆記本的擁有者或編輯者。", "FORBIDDEN");
  if (status === 404) return new NotebookError("找不到這個筆記本，可能已被刪除。請重新整理清單。", "NOT_FOUND");
  if (status === 429) return new NotebookError("Gemini Notebook 暫時限制請求次數，請一分鐘後再試。", "RATE_LIMIT");
  if (status === 400) {
    const detail = message ? `（${clip(message, 200)}）` : "";
    return new NotebookError(`Gemini Notebook 拒絕這份內容${detail}`, "INVALID");
  }
  return new NotebookError("Gemini Notebook 暫時無法使用，請稍後再試。", "UNAVAILABLE");
}

function sourceFailure(source) {
  const code = source?.error?.code;
  if (code === 8) return new NotebookError("筆記本的來源數量已達上限。請改選其他筆記本，或新增筆記本。", "SOURCE_LIMIT");
  if (code === 3) return new NotebookError("Gemini Notebook 無法處理這份字幕（可能空白、過長或未通過內容檢查）。", "SOURCE_REJECTED");
  return new NotebookError("Gemini Notebook 處理字幕時失敗，請稍後再試。", "SOURCE_FAILED");
}

export function createNotebookClient({
  chromeApi = globalThis.chrome,
  fetchImpl = (...args) => globalThis.fetch(...args),
  sleep = (ms, signal) => new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  }),
  now = () => Date.now(),
  randomId = () => crypto.randomUUID(),
} = {}) {
  const local = chromeApi.storage.local;
  const session = chromeApi.storage.session;

  async function clientId() {
    const custom = (await local.get(CLIENT_ID_KEY))[CLIENT_ID_KEY];
    if (isClientId(custom)) return custom;
    return isClientId(BUILTIN_CLIENT_ID) ? BUILTIN_CLIENT_ID : "";
  }

  const hasPermissions = () => chromeApi.permissions.contains(NOTEBOOK_PERMISSIONS);
  // chrome.permissions.request needs a user gesture: call it before any other await in a click handler.
  const requestPermissions = () => chromeApi.permissions.request(NOTEBOOK_PERMISSIONS);

  async function authorize(interactive) {
    const id = await clientId();
    if (!id) throw new NotebookError("尚未設定 OAuth Client ID。請在「進階設定」填入你的 Client ID。", "NO_CLIENT");
    const state = randomId();
    const url = new URL(AUTH);
    url.search = new URLSearchParams({
      client_id: id, redirect_uri: redirectUrl(chromeApi.runtime.id), response_type: "token",
      scope: NOTEBOOK_SCOPE, state, include_granted_scopes: "true", prompt: interactive ? "select_account" : "none",
    }).toString();
    let response;
    try {
      response = await chromeApi.identity.launchWebAuthFlow({ url: url.href, interactive });
    } catch {
      if (!interactive) return null;
      throw new NotebookError("未完成 Google 登入。", "AUTH_CANCELLED");
    }
    let params;
    try { params = new URLSearchParams(new URL(response).hash.slice(1)); }
    catch { params = new URLSearchParams(); }
    if (params.get("state") !== state) {
      if (!interactive) return null;
      throw new NotebookError("Google 登入回應無法驗證，請重試。", "AUTH_STATE");
    }
    const error = params.get("error");
    const accessToken = params.get("access_token");
    if (error || !accessToken) {
      if (!interactive) return null;
      throw new NotebookError(error === "access_denied" ? "你拒絕了 Google 授權。" : "Google 登入失敗，請重試。", "AUTH_DENIED");
    }
    if (!String(params.get("scope") || "").split(" ").includes(NOTEBOOK_SCOPE)) {
      throw new NotebookError("沒有授與 Gemini Notebook 權限。請重新連結並勾選允許存取筆記本。", "AUTH_SCOPE");
    }
    const expiresIn = Number(params.get("expires_in"));
    const token = {
      accessToken, clientId: id,
      expiresAt: now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600) * 1000 - 60000,
    };
    await session.set({ [TOKEN_KEY]: token });
    await local.set({ [CONNECTED_KEY]: true });
    return token;
  }

  async function accessToken({ interactive = false } = {}) {
    const id = await clientId();
    const stored = (await session.get(TOKEN_KEY))[TOKEN_KEY];
    if (stored?.clientId === id && stored.expiresAt > now() && typeof stored.accessToken === "string") return stored.accessToken;
    const token = (await authorize(false)) || (interactive ? await authorize(true) : null);
    if (!token) throw new NotebookError("請先連結 Google 帳戶。", "SIGNED_OUT");
    return token.accessToken;
  }

  async function isConnected() {
    return (await local.get(CONNECTED_KEY))[CONNECTED_KEY] === true && await hasPermissions();
  }

  async function call(method, path, { body, headers = {}, interactive = false, signal } = {}) {
    for (let attempt = 0; ; attempt += 1) {
      signal?.throwIfAborted();
      const token = await accessToken({ interactive });
      let response;
      try {
        response = await fetchImpl(`${API}${path}`, {
          method, body, signal, credentials: "omit", referrerPolicy: "no-referrer",
          headers: { Authorization: `Bearer ${token}`, ...headers },
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        throw new NotebookError("無法連線至 Gemini Notebook，請檢查網路後再試。", "NETWORK");
      }
      const data = await response.json().catch(() => null);
      if (response.ok) return data;
      if (response.status === 401 && attempt === 0) {
        await session.remove(TOKEN_KEY);
        continue;
      }
      if (response.status === 429 && attempt < MAX_RETRIES) {
        await sleep(retryDelay(data) ?? 2000 * 2 ** attempt, signal);
        continue;
      }
      throw apiError(response.status, data);
    }
  }

  async function connect() {
    await accessToken({ interactive: true });
  }

  async function disconnect() {
    const token = (await session.get(TOKEN_KEY))[TOKEN_KEY]?.accessToken;
    await session.remove(TOKEN_KEY);
    await local.remove(CONNECTED_KEY);
    if (!token) return;
    try {
      await fetchImpl(REVOKE, {
        method: "POST", credentials: "omit", referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }).toString(),
      });
    } catch { /* The local token is already gone; revocation is best effort. */ }
  }

  async function listNotebooks({ signal } = {}) {
    const notebooks = [];
    let pageToken = "";
    for (let page = 0; page < MAX_NOTEBOOK_PAGES; page += 1) {
      const query = new URLSearchParams({ pageSize: "100", ...(pageToken ? { pageToken } : {}) });
      const data = await call("GET", `/v1/notebooks?${query}`, { signal });
      for (const notebook of Array.isArray(data?.notebooks) ? data.notebooks : []) {
        if (isNotebookName(notebook?.name)) {
          notebooks.push({ name: notebook.name, displayName: clip(notebook.displayName, 200) || "未命名筆記本" });
        }
      }
      pageToken = typeof data?.nextPageToken === "string" ? data.nextPageToken : "";
      if (!pageToken) break;
    }
    return notebooks;
  }

  async function createNotebook(displayName, { signal } = {}) {
    const notebook = await call("POST", "/v1/notebooks", {
      signal, interactive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ displayName: clip(displayName, 200) }),
    });
    if (!isNotebookName(notebook?.name)) throw new NotebookError("Gemini Notebook 回傳無法辨識的筆記本。", "UNEXPECTED");
    return { name: notebook.name, displayName: clip(notebook.displayName || displayName, 200) };
  }

  async function uploadText(notebook, displayName, text, { signal } = {}) {
    if (!isNotebookName(notebook)) throw new NotebookError("請選擇要上傳的筆記本。", "NO_NOTEBOOK");
    const query = new URLSearchParams({ uploadType: "media", "source.displayName": clip(displayName, 500) });
    const data = await call("POST", `/upload/v1/${notebook}/sources:upload?${query}`, {
      signal, interactive: true,
      headers: { "Content-Type": "text/plain" },
      body: new Blob([text], { type: "text/plain" }),
    });
    const source = data?.source;
    if (!SOURCE_NAME.test(source?.name || "") || !source.name.startsWith(`${notebook}/`)) {
      throw new NotebookError("Gemini Notebook 回傳無法辨識的來源。", "UNEXPECTED");
    }
    if (source.state === "FAILED") throw sourceFailure(source);
    return source;
  }

  async function listSources(notebook, { signal } = {}) {
    if (!isNotebookName(notebook)) throw new NotebookError("請選擇要上傳的筆記本。", "NO_NOTEBOOK");
    const sources = [];
    let pageToken = "";
    for (let page = 0; page < MAX_SOURCE_PAGES; page += 1) {
      const query = new URLSearchParams({ pageSize: "100", ...(pageToken ? { pageToken } : {}) });
      const data = await call("GET", `/v1/${notebook}/sources?${query}`, { signal });
      for (const source of Array.isArray(data?.sources) ? data.sources : []) {
        if (SOURCE_NAME.test(source?.name || "")) {
          sources.push({ name: source.name, displayName: clip(source.displayName, 500), state: source.state, error: source.error });
        }
      }
      pageToken = typeof data?.nextPageToken === "string" ? data.nextPageToken : "";
      if (!pageToken) break;
    }
    return sources;
  }

  // Polls the notebook's source list (one request for every upload) until each source is ACTIVE or FAILED.
  // Sources still PROCESSING at the timeout landed in the notebook and keep indexing on Google's side.
  async function waitForSources(notebook, names, { signal, timeoutMs = 300000, onProgress = () => {} } = {}) {
    const pending = new Set(names);
    const failed = [];
    const deadline = now() + timeoutMs;
    let delay = 2000;
    while (true) {
      for (const source of await listSources(notebook, { signal })) {
        if (!pending.has(source.name) || !["ACTIVE", "FAILED"].includes(source.state)) continue;
        pending.delete(source.name);
        if (source.state === "FAILED") failed.push({ name: source.name, error: sourceFailure(source) });
      }
      onProgress(names.length - pending.size, names.length);
      if (!pending.size || now() + delay > deadline) return { processing: pending.size, failed };
      await sleep(delay, signal);
      delay = Math.min(delay * 1.5, 10000);
    }
  }

  return {
    clientId, hasPermissions, requestPermissions, isConnected, connect, disconnect,
    listNotebooks, createNotebook, uploadText, listSources, waitForSources,
  };
}
