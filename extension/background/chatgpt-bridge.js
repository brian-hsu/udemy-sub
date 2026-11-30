const HOST = "org.dual_classroom.chatgpt";
const INSTALLATION_KEY = "chatgptInstallationId";
const MESSAGES = {
  NATIVE_PERMISSION: "請在擴充功能設定允許與 ChatGPT 本機助手通訊。",
  NATIVE_UNAVAILABLE: "找不到 ChatGPT 本機助手。請安裝助手，再開啟設定。",
  SIGN_IN_REQUIRED: "請在擴充功能設定登入 ChatGPT。",
  SIGN_IN_CANCELLED: "ChatGPT 登入已取消。",
  SIGN_IN_EXPIRED: "登入視窗已逾時，請重新開始。",
  AUTH_FAILED: "ChatGPT 登入未完成，請重試。",
  INVALID_IDENTITY: "無法驗證 ChatGPT 身分，請重新登入。",
  PLAN_PERMISSION_REQUIRED: "請授權雙語課堂使用你的 ChatGPT 訂閱用量。",
  PLAN_INELIGIBLE: "這個帳號或工作區目前無法授權 ChatGPT 訂閱用量。",
  PLAN_USAGE_LIMIT: "ChatGPT 訂閱用量已達上限。請在設定查看用量。",
  PLAN_FORBIDDEN: "ChatGPT 目前不接受這個連線的翻譯請求。",
  MODEL_NOT_SUPPORTED: "目前模型無法處理字幕，請在設定切換模型。",
  MODELS_UNAVAILABLE: "目前帳號沒有可用的 ChatGPT 模型。",
  INVALID_TRANSLATION: "ChatGPT 回傳的譯文無法配對到字幕，請稍後再試。",
  TEMPORARY: "ChatGPT 翻譯暫時無法使用，請稍後再試。",
  TIMEOUT: "ChatGPT 翻譯連線逾時，請稍後再試。",
  REVOCATION_UNCONFIRMED: "已在本機登出。請在 ChatGPT 設定確認連線是否已撤銷。",
};

function failure(code) {
  return { ok: false, code, error: MESSAGES[code] || MESSAGES.TEMPORARY };
}

export function createChatGPTBridge(onChange) {
  let port = null;
  let installation = null;
  const requests = new Map();

  function getInstallation() {
    installation ||= (async () => {
      const stored = await chrome.storage.local.get(INSTALLATION_KEY);
      if (typeof stored[INSTALLATION_KEY] === "string") return stored[INSTALLATION_KEY];
      const id = crypto.randomUUID();
      await chrome.storage.local.set({ [INSTALLATION_KEY]: id });
      return id;
    })().catch(error => { installation = null; throw error; });
    return installation;
  }

  function getPort() {
    if (port) return port;
    const connection = chrome.runtime.connectNative(HOST);
    port = connection;
    connection.onMessage.addListener(message => {
      if (message?.event === "connection-changed") {
        void onChange().catch(() => {});
        return;
      }
      const request = requests.get(message?.id);
      if (request?.port !== connection) return;
      const result = message.ok
        ? { ...message, ...(message.errorCode || message.issue ? { error: failure(message.errorCode || message.issue).error } : {}) }
        : failure(message.code);
      request.finish(result);
    });
    connection.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (port === connection) port = null;
      for (const request of requests.values()) {
        if (request.port === connection) request.finish(failure("NATIVE_UNAVAILABLE"));
      }
    });
    return connection;
  }

  async function call(action, payload = {}, signal) {
    if (!await chrome.permissions.contains({ permissions: ["nativeMessaging"] })) return failure("NATIVE_PERMISSION");
    if (signal?.aborted) return failure("CANCELLED");
    const installationId = await getInstallation();
    try {
      const connection = getPort();
      const id = crypto.randomUUID();
      return await new Promise(resolve => {
        const finish = result => {
          clearTimeout(timeout);
          signal?.removeEventListener("abort", abort);
          requests.delete(id);
          resolve(result);
        };
        const cancel = code => {
          try { connection.postMessage({ action: "cancel", id, installationId }); } catch {}
          finish(failure(code));
        };
        const abort = () => cancel("CANCELLED");
        const timeout = setTimeout(() => cancel("TIMEOUT"), 55000);
        requests.set(id, { port: connection, finish });
        if (signal?.aborted) return abort();
        signal?.addEventListener("abort", abort, { once: true });
        try {
          connection.postMessage({ ...payload, action, id, installationId });
        } catch {
          finish(failure("NATIVE_UNAVAILABLE"));
        }
      });
    } catch {
      return failure("NATIVE_UNAVAILABLE");
    }
  }

  return { call };
}
