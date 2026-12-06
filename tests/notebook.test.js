import test from "node:test";
import assert from "node:assert/strict";
import { BUILTIN_CLIENT_ID, CLIENT_ID_KEY, CONNECTED_KEY, NOTEBOOK_SCOPE, apiError, createNotebookClient, isClientId } from "../extension/export/notebook.js";

const CLIENT = "123456789-abcdefgh12345678.apps.googleusercontent.com";
const EXTENSION = "nechhkffmicnoombhcghblgfebbpjpdp";

function area(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(key) { return key in data ? { [key]: data[key] } : {}; },
    async set(values) { Object.assign(data, values); },
    async remove(key) { delete data[key]; },
  };
}

function fakeChrome({ grant = true, auth } = {}) {
  const calls = { auth: [], permissions: 0 };
  const chromeApi = {
    runtime: { id: EXTENSION },
    storage: { local: area({ [CLIENT_ID_KEY]: CLIENT }), session: area() },
    permissions: {
      contains: async () => grant,
      request: async () => { calls.permissions += 1; return grant; },
    },
    identity: {
      async launchWebAuthFlow(details) {
        const url = new URL(details.url);
        calls.auth.push({ url, interactive: details.interactive });
        return auth(url, details.interactive);
      },
    },
  };
  return { chromeApi, calls };
}

const grantToken = (token = "token-1") => (url) => {
  const params = new URLSearchParams({ access_token: token, expires_in: "3600", scope: NOTEBOOK_SCOPE, state: url.searchParams.get("state") });
  return `https://${EXTENSION}.chromiumapp.org/#${params}`;
};

function json(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function client(chromeApi, responses, extra = {}) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url: new URL(url), init });
    const next = responses.shift();
    assert(next, `unexpected request ${url}`);
    return typeof next === "function" ? next(new URL(url), init) : next;
  };
  return { requests, notebook: createNotebookClient({ chromeApi, fetchImpl, sleep: async () => {}, randomId: () => "state-1", ...extra }) };
}

test("validates OAuth client IDs", () => {
  assert(isClientId(CLIENT));
  assert(!isClientId("https://evil.example/apps.googleusercontent.com"));
  assert(!isClientId(""));
});

test("signs in with the implicit flow, pins the redirect URI and caches the token for the session", async () => {
  const { chromeApi, calls } = fakeChrome({ auth: (url, interactive) => interactive ? grantToken()(url) : Promise.reject(new Error("interaction required")) });
  const { notebook, requests } = client(chromeApi, [
    json(200, { notebooks: [{ name: "notebooks/abc", displayName: "Course" }, { name: "../bad" }], nextPageToken: "p2" }),
    json(200, { notebooks: [{ name: "notebooks/def" }] }),
  ]);
  await notebook.connect();
  const [silent, interactive] = calls.auth;
  assert.equal(silent.interactive, false);
  assert.equal(silent.url.searchParams.get("prompt"), "none");
  assert.equal(interactive.url.origin + interactive.url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(interactive.url.searchParams.get("client_id"), CLIENT);
  assert.equal(interactive.url.searchParams.get("redirect_uri"), `https://${EXTENSION}.chromiumapp.org/`);
  assert.equal(interactive.url.searchParams.get("response_type"), "token");
  assert.equal(interactive.url.searchParams.get("scope"), NOTEBOOK_SCOPE);
  assert.equal(interactive.url.searchParams.get("prompt"), "select_account");
  assert.equal(chromeApi.storage.local.data[CONNECTED_KEY], true);
  assert.equal(await notebook.isConnected(), true);

  const notebooks = await notebook.listNotebooks();
  assert.deepEqual(notebooks, [{ name: "notebooks/abc", displayName: "Course" }, { name: "notebooks/def", displayName: "未命名筆記本" }]);
  assert.equal(calls.auth.length, 2, "cached token is reused");
  assert.equal(requests[0].init.headers.Authorization, "Bearer token-1");
  assert.equal(requests[0].init.credentials, "omit");
  assert.equal(requests[1].url.searchParams.get("pageToken"), "p2");
});

test("rejects a sign-in response with a mismatched state or missing scope", async () => {
  const forged = fakeChrome({ auth: () => `https://${EXTENSION}.chromiumapp.org/#access_token=x&state=other&scope=${encodeURIComponent(NOTEBOOK_SCOPE)}` });
  await assert.rejects(client(forged.chromeApi, []).notebook.connect(), { code: "AUTH_STATE" });
  const narrow = fakeChrome({ auth: (url) => `https://${EXTENSION}.chromiumapp.org/#access_token=x&state=${url.searchParams.get("state")}&scope=email` });
  await assert.rejects(client(narrow.chromeApi, []).notebook.connect(), { code: "AUTH_SCOPE" });
  assert.equal(narrow.chromeApi.storage.session.data.geminiNotebookToken, undefined);
});

test("uses the built-in client ID unless a valid custom one is saved", async () => {
  const { chromeApi, calls } = fakeChrome({ auth: grantToken() });
  const { notebook } = client(chromeApi, []);
  assert.equal(await notebook.clientId(), CLIENT);
  chromeApi.storage.local.data[CLIENT_ID_KEY] = "not-a-client-id";
  assert.equal(await notebook.clientId(), BUILTIN_CLIENT_ID);
  delete chromeApi.storage.local.data[CLIENT_ID_KEY];
  assert(isClientId(BUILTIN_CLIENT_ID));
  await notebook.connect();
  assert.equal(calls.auth.at(-1).url.searchParams.get("client_id"), BUILTIN_CLIENT_ID);
});

test("uploads plain text to the notebook and polls until the source is active", async () => {
  const { chromeApi } = fakeChrome({ auth: grantToken() });
  const source = "notebooks/abc/sources/src1";
  const { notebook, requests } = client(chromeApi, [
    json(200, { name: "notebooks/abc", displayName: "My course" }),
    json(200, { source: { name: source, state: "PROCESSING" } }),
    json(200, { sources: [{ name: source, state: "PROCESSING" }] }),
    json(200, { sources: [{ name: "notebooks/abc/sources/old", state: "ACTIVE" }, { name: source, state: "ACTIVE" }] }),
  ]);
  const created = await notebook.createNotebook("My course");
  assert.deepEqual(created, { name: "notebooks/abc", displayName: "My course" });
  assert.deepEqual(JSON.parse(requests[0].init.body), { displayName: "My course" });
  const uploaded = await notebook.uploadText(created.name, "My course - 英文字幕", "Hello\n世界");
  assert.equal(uploaded.name, source);
  const upload = requests[1];
  assert.equal(upload.url.pathname, "/upload/v1/notebooks/abc/sources:upload");
  assert.equal(upload.url.searchParams.get("uploadType"), "media");
  assert.equal(upload.url.searchParams.get("source.displayName"), "My course - 英文字幕");
  assert.equal(upload.init.headers["Content-Type"], "text/plain");
  assert.equal(await upload.init.body.text(), "Hello\n世界");
  const progress = [];
  assert.deepEqual(await notebook.waitForSources(created.name, [source], { onProgress: (...args) => progress.push(args) }),
    { processing: 0, failed: [] });
  assert.equal(requests[3].url.pathname, "/v1/notebooks/abc/sources");
  assert.equal(requests[3].url.searchParams.get("pageSize"), "100");
  assert.deepEqual(progress, [[0, 1], [1, 1]]);
});

test("refuses unexpected notebook or source names", async () => {
  const { chromeApi } = fakeChrome({ auth: grantToken() });
  const { notebook } = client(chromeApi, [json(200, { source: { name: "notebooks/other/sources/x" } })]);
  await assert.rejects(notebook.uploadText("notebooks/../x", "t", "x"), { code: "NO_NOTEBOOK" });
  await assert.rejects(notebook.uploadText("notebooks/abc", "t", "x"), { code: "UNEXPECTED" });
});

test("reports processing failures and leaves slow sources as processing", async () => {
  const { chromeApi } = fakeChrome({ auth: grantToken() });
  let clock = 0;
  const failed = { name: "notebooks/a/sources/b", state: "FAILED", error: { code: 8 } };
  const slow = { name: "notebooks/a/sources/c", state: "PROCESSING" };
  const { notebook, requests } = client(chromeApi, [
    json(200, { sources: [failed], nextPageToken: "next" }),
    json(200, { sources: [slow] }),
    json(200, { sources: [failed, slow] }),
  ], { now: () => clock, sleep: async (ms) => { clock += ms; } });
  const result = await notebook.waitForSources("notebooks/a", [failed.name, slow.name], { timeoutMs: 3000 });
  assert.equal(result.processing, 1);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].error.code, "SOURCE_LIMIT");
  assert.equal(requests[1].url.searchParams.get("pageToken"), "next");
  assert.equal(requests.length, 3, "one paginated list per poll, not one request per source");
});

test("refreshes an expired token once and backs off on rate limits", async () => {
  let count = 0;
  const { chromeApi, calls } = fakeChrome({ auth: (url) => grantToken(`token-${++count}`)(url) });
  const delays = [];
  const { notebook, requests } = client(chromeApi, [
    json(401, { error: { code: 401 } }),
    json(429, { error: { details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "3s" }] } }),
    json(200, { notebooks: [] }),
  ], { sleep: async (ms) => { delays.push(ms); } });
  assert.deepEqual(await notebook.listNotebooks(), []);
  assert.equal(calls.auth.length, 2);
  assert.equal(requests[2].init.headers.Authorization, "Bearer token-2");
  assert.deepEqual(delays, [3000]);
});

test("does not open an interactive sign-in for background reads", async () => {
  const { chromeApi, calls } = fakeChrome({ auth: () => { throw new Error("interaction required"); } });
  await assert.rejects(client(chromeApi, []).notebook.listNotebooks(), { code: "SIGNED_OUT" });
  assert.deepEqual(calls.auth.map(call => call.interactive), [false]);
});

test("maps Gemini Notebook API errors to actionable messages", () => {
  assert.equal(apiError(403, { error: { details: [{ reason: "WORKSPACE_ACCOUNT_NOT_SUPPORTED" }] } }).code, "WORKSPACE");
  assert.equal(apiError(404, { error: { message: "Account not found for user." } }).code, "NO_ACCOUNT");
  assert.equal(apiError(404, { error: { message: "Notebook not found" } }).code, "NOT_FOUND");
  assert.equal(apiError(403, { error: { details: [{ reason: "SERVICE_DISABLED" }] } }).code, "AUTH");
  assert.match(apiError(400, { error: { message: "text too long" } }).message, /text too long/);
  assert.equal(apiError(500, null).code, "UNAVAILABLE");
});

test("disconnect clears local state and revokes the token", async () => {
  const { chromeApi } = fakeChrome({ auth: grantToken() });
  const { notebook, requests } = client(chromeApi, [json(200, {})]);
  await notebook.connect();
  await notebook.disconnect();
  assert.equal(requests[0].url.href, "https://oauth2.googleapis.com/revoke");
  assert.equal(requests[0].init.body, "token=token-1");
  assert.equal(chromeApi.storage.local.data[CONNECTED_KEY], undefined);
  assert.equal(await notebook.isConnected(), false);
});
