export const MAX_CAPTION_BYTES = 2 * 1024 * 1024;

export function isAllowedCaptionUrl(value) {
  if (typeof value !== "string" || value.length > 8192 || value.trim() !== value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port
      && ["udemy.com", "udemycdn.com"].some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`))
      && /\.vtt$/i.test(url.pathname);
  } catch {
    return false;
  }
}

function failure(code, error) {
  return { ok: false, code, error };
}

export async function fetchCaptions(url, {
  fetchImpl = (...args) => globalThis.fetch(...args),
  timeoutMs = 10000,
  signal,
} = {}) {
  if (!isAllowedCaptionUrl(url)) return failure("INVALID_CAPTION_URL", "無法讀取這個字幕來源。");
  const aborted = () => failure("CAPTION_ABORTED", "已取消讀取字幕。");
  if (signal?.aborted) return aborted();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, timeoutMs);
  let reader;
  const cancelReader = () => { void reader?.cancel().catch(() => {}); };
  controller.signal.addEventListener("abort", cancelReader, { once: true });
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal: controller.signal,
    });
    if (response.redirected || (response.url && !isAllowedCaptionUrl(response.url))) {
      return failure("CAPTION_REDIRECT", "字幕來源重新導向，已保留即時翻譯模式。");
    }
    if (!response.ok) return failure("CAPTION_HTTP_ERROR", "無法預讀字幕，已保留即時翻譯模式。");
    const type = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (type && !["text/vtt", "text/plain", "application/octet-stream", "binary/octet-stream", "application/x-webvtt"].includes(type)) {
      return failure("INVALID_CAPTION_TYPE", "字幕來源不是可辨識的文字字幕。");
    }
    if (Number(response.headers.get("content-length")) > MAX_CAPTION_BYTES) {
      await response.body?.cancel();
      return failure("CAPTION_TOO_LARGE", "字幕檔案過大，已保留即時翻譯模式。");
    }
    if (!response.body?.getReader) return failure("EMPTY_CAPTION", "字幕來源沒有可讀取的內容。");
    reader = response.body.getReader();
    if (controller.signal.aborted) cancelReader();
    const chunks = [];
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_CAPTION_BYTES) {
        await reader.cancel();
        return failure("CAPTION_TOO_LARGE", "字幕檔案過大，已保留即時翻譯模式。");
      }
      chunks.push(value);
    }
    if (signal?.aborted) return aborted();
    if (controller.signal.aborted) return failure("CAPTION_TIMEOUT", "字幕預讀逾時，已保留即時翻譯模式。");
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    let vtt;
    try {
      vtt = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return failure("INVALID_CAPTION", "字幕來源不是有效的 UTF-8 字幕。");
    }
    if (!/^\uFEFF?WEBVTT(?:[\t ]|\r?\n|$)/.test(vtt)) {
      return failure("INVALID_CAPTION", "字幕來源不是有效的 WebVTT 字幕。");
    }
    return { ok: true, vtt };
  } catch {
    if (signal?.aborted) return aborted();
    return controller.signal.aborted
      ? failure("CAPTION_TIMEOUT", "字幕預讀逾時，已保留即時翻譯模式。")
      : failure("CAPTION_NETWORK_ERROR", "字幕暫時無法預讀，已保留即時翻譯模式。");
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
    controller.signal.removeEventListener("abort", cancelReader);
    controller.abort();
    reader?.releaseLock();
  }
}
