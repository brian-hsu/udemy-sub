import test from "node:test";
import assert from "node:assert/strict";
import { YOUTUBE_TARGET_KEY, YOUTUBE_TARGET_TITLE_KEY, createYouTubeImporter, isYouTubeSender }
  from "../extension/background/youtube-import.js";

const NOTEBOOK = "notebooks/abc";
const raw = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: "Hello world" }] }] });

function fakeChrome({ stored = {}, transcript = { status: "ok", title: "Demo", raw } } = {}) {
  const data = { ...stored };
  const calls = { created: [], removed: [], updated: [], asked: 0 };
  const chromeApi = {
    runtime: { id: "ext", getURL: path => `chrome-extension://ext/${path}` },
    storage: { local: {
      get: async keys => Object.fromEntries([keys].flat().filter(key => key in data).map(key => [key, data[key]])),
      set: async values => Object.assign(data, values),
    } },
    tabs: {
      create: async options => { calls.created.push(options); return { id: 900 + calls.created.length }; },
      update: async (id, options) => { calls.updated.push([id, options]); },
      remove: async id => { calls.removed.push(id); },
      sendMessage: async (tabId, message) => {
        if (message.type !== "YOUTUBE_EXPORT_REQUEST") return undefined;
        calls.asked += 1;
        return { status: 200, data: transcript };
      },
    },
  };
  return { chromeApi, data, calls };
}

function fakeNotebook({ connected = true, sources = [] } = {}) {
  const uploads = [];
  return {
    uploads,
    isConnected: async () => connected,
    listSources: async () => sources,
    uploadText: async (name, title, text) => { uploads.push({ name, title, text }); return { name: `${name}/sources/1` }; },
    listNotebooks: async () => [{ name: NOTEBOOK, displayName: "Study" }],
    createNotebook: async displayName => ({ name: "notebooks/new", displayName }),
  };
}

const tab = { id: 7, index: 2 };
const saved = { [YOUTUBE_TARGET_KEY]: NOTEBOOK, [YOUTUBE_TARGET_TITLE_KEY]: "Study" };

test("only the extension's own top-level YouTube pages may ask for imports", () => {
  const sender = { id: "ext", frameId: 0, tab: { id: 1, url: "https://www.youtube.com/results?search_query=x" } };
  assert.equal(isYouTubeSender(sender, "ext"), true);
  assert.equal(isYouTubeSender({ ...sender, id: "other" }, "ext"), false);
  assert.equal(isYouTubeSender({ ...sender, frameId: 3 }, "ext"), false);
  assert.equal(isYouTubeSender({ ...sender, tab: { id: 1, url: "https://youtube.com.evil.test/" } }, "ext"), false);
  assert.equal(isYouTubeSender({ id: "ext", frameId: 0, url: "https://www.youtube.com/" }, "ext"), false);
});

test("without a remembered notebook the setup page opens instead of a video tab", async () => {
  const { chromeApi, calls } = fakeChrome();
  const importer = createYouTubeImporter({ chromeApi, notebook: fakeNotebook() });
  const result = await importer.importVideo({ videoId: "aircAruvnKk" }, tab);
  assert.equal(result.code, "SETUP");
  assert.deepEqual(calls.created, [{ url: "chrome-extension://ext/export/notebook-setup.html", openerTabId: 7, index: 3 }]);
});

test("imports through a muted background tab that is always closed", async () => {
  const { chromeApi, calls } = fakeChrome({ stored: saved });
  const notebook = fakeNotebook();
  const importer = createYouTubeImporter({ chromeApi, notebook });
  const progress = [];
  const result = await importer.importVideo({ videoId: "aircAruvnKk" }, tab, text => progress.push(text));
  assert.equal(result.ok, true, result.message);
  assert.match(result.message, /Study/);
  assert.deepEqual(calls.created[0], { url: "https://www.youtube.com/watch?v=aircAruvnKk", active: false, openerTabId: 7, index: 3 });
  assert.deepEqual(calls.updated, [[901, { muted: true }]]);
  assert.deepEqual(calls.removed, [901]);
  assert.equal(notebook.uploads.length, 1);
  assert.equal(notebook.uploads[0].name, NOTEBOOK);
  assert.equal(notebook.uploads[0].title, "Demo");
  assert.match(notebook.uploads[0].text, /\[0:00\] Hello world/);
  assert.deepEqual(progress, ["讀取字幕…", "檢查筆記本…", "上傳中…"]);
});

test("asks before uploading a video the notebook already has, and uploads when forced", async () => {
  const { chromeApi } = fakeChrome({ stored: saved });
  const notebook = fakeNotebook({ sources: [{ name: `${NOTEBOOK}/sources/9`, displayName: "Demo" }] });
  const importer = createYouTubeImporter({ chromeApi, notebook });
  const first = await importer.importVideo({ videoId: "aircAruvnKk" }, tab);
  assert.equal(first.code, "DUPLICATE");
  assert.equal(notebook.uploads.length, 0);
  const second = await importer.importVideo({ videoId: "aircAruvnKk", duplicateTarget: first.duplicateTarget }, tab);
  assert.equal(second.ok, true);
  assert.equal(notebook.uploads.length, 1);
});

test("player imports refuse a stale video or a notebook the viewer did not confirm", async () => {
  const { chromeApi, calls } = fakeChrome({ stored: saved });
  const notebook = fakeNotebook();
  const importer = createYouTubeImporter({ chromeApi, notebook });
  const request = { videoId: "aircAruvnKk", fromPlayer: true, targetName: "notebooks/old" };
  const watchTab = { ...tab, url: "https://www.youtube.com/watch?v=aircAruvnKk" };
  assert.equal((await importer.importVideo(request, watchTab)).code, "TARGET_CHANGED");
  assert.equal((await importer.importVideo({ ...request, targetName: NOTEBOOK, videoId: "other123" }, watchTab)).ok, false);
  assert.equal(calls.asked, 0);
  assert.deepEqual(calls.created, []);
  assert.deepEqual(notebook.uploads, []);
});

test("a video without English captions is reported and its tab closed", async () => {
  const { chromeApi, calls } = fakeChrome({ stored: saved, transcript: { status: "missing", title: "Other language" } });
  const notebook = fakeNotebook();
  const result = await createYouTubeImporter({ chromeApi, notebook }).importVideo({ videoId: "aircAruvnKk" }, tab);
  assert.equal(result.ok, false);
  assert.match(result.message, /沒有英文字幕/);
  assert.deepEqual(calls.removed, [901]);
  assert.equal(notebook.uploads.length, 0);
});

test("messages select, create and list notebooks for the search page", async () => {
  const { chromeApi, data } = fakeChrome();
  const importer = createYouTubeImporter({ chromeApi, notebook: fakeNotebook() });
  const sender = { id: "ext", frameId: 0, tab: { id: 1, url: "https://www.youtube.com/results?search_query=x" } };
  const ask = message => new Promise(resolve => assert.equal(importer.onMessage(message, sender, resolve), true));
  assert.deepEqual((await ask({ type: "YT_NOTEBOOK_LIST" })).notebooks, [{ name: NOTEBOOK, displayName: "Study" }]);
  assert.deepEqual((await ask({ type: "YT_NOTEBOOK_SELECT", name: NOTEBOOK, displayName: "Study" })).target,
    { name: NOTEBOOK, displayName: "Study" });
  assert.equal((await ask({ type: "YT_NOTEBOOK_SELECT", create: "New one" })).target.name, "notebooks/new");
  assert.equal(data[YOUTUBE_TARGET_TITLE_KEY], "New one");
  assert.equal((await ask({ type: "YT_NOTEBOOK_SELECT", name: "bad" })).ok, false);
  assert.equal(importer.onMessage({ type: "YT_IMPORT" }, { ...sender, id: "other" }, () => {}), false);
});
