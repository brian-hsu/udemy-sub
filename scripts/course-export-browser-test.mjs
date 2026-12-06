import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const profile = await mkdtemp(join(tmpdir(), 'udemy-course-export-test-'));
const courseUrl = 'https://www.udemy.com/course/fixture/';
const notebookUrl = 'https://notebook.google.com/';
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    headless: true,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-sandbox'],
    ignoreDefaultArgs: ['--disable-extensions'],
  });
  context.setDefaultTimeout(8000);
  await context.addCookies([{ name: 'access_token', value: 'fixture-session', url: 'https://www.udemy.com/', httpOnly: true }]);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extensionId = new URL(worker.url()).hostname;
  const popupUrl = `chrome-extension://${extensionId}/popup/popup.html`;
  const pages = [];
  const errors = [];
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  await context.route('https://www.udemy.com/**', async route => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith('/api-2.0/')) {
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta property="og:title" content="測試課程"><body><main id="udemy" data-module-args=\'{"courseId":123}\'></main></body>' });
    }
    pages.push(url.pathname);
    assert.match((await route.request().allHeaders()).cookie, /access_token=fixture-session/);
    if (url.pathname === '/api-2.0/courses/123/cached-subscriber-curriculum-items') {
      return route.fulfill({ json: { next: null, results: [
        { _class: 'chapter', title: '第一章' },
        { _class: 'lecture', id: 1, title: 'Welcome', asset: { asset_type: 'Video' } },
        { _class: 'lecture', id: 2, title: 'No English captions', asset: { asset_type: 'Video' } },
      ] } });
    }
    if (url.pathname === '/api-2.0/users/me/subscribed-courses/123/lectures/1/') {
      return route.fulfill({ json: { asset: { captions: [{ locale: { locale: 'en_US' }, url: 'https://vtt-a.udemycdn.com/fixture.vtt?signature=private' }] } } });
    }
    if (url.pathname === '/api-2.0/users/me/subscribed-courses/123/lectures/2/') {
      return route.fulfill({ json: { asset: { captions: [] } } });
    }
    throw new Error(`Unexpected Udemy path: ${url.pathname}`);
  });
  await context.route('https://vtt-a.udemycdn.com/**', async route => {
    const headers = await route.request().allHeaders();
    assert(!headers.cookie && !headers.referer);
    return route.fulfill({ contentType: 'text/vtt', body: 'WEBVTT\n\n00:00.000 --> 00:02.000\n<v Teacher>Welcome to the course.</v>\n' });
  });
  await context.route(notebookUrl, route => route.fulfill({ contentType: 'text/html', body: '<title>Gemini Notebook fixture</title>' }));
  const course = await context.newPage();
  const popup = await context.newPage();
  await course.goto(`${courseUrl}learn/lecture/1`);
  await course.bringToFront();
  await popup.goto(popupUrl);
  const opened = context.waitForEvent('page');
  await popup.locator('#openCourseExport').click();
  const exporter = await opened;
  await exporter.waitForURL('**/export/export.html?*');
  assert.equal(pages.length, 0, 'opening the page must not start reading subtitles');
  await exporter.locator('#start').click();
  await exporter.locator('#status').filter({ hasText: '已匯出 1 / 2 個影片單元' }).waitFor();
  const downloading = exporter.waitForEvent('download');
  await exporter.locator('#download').click();
  const download = await downloading;
  assert.equal(download.suggestedFilename(), '測試課程 - 英文字幕.txt');
  const transcript = await readFile(await download.path(), 'utf8');
  assert.match(transcript, /【第一章】\n\n1\. Welcome\nWelcome to the course\./);
  assert.match(transcript, /2\. No English captions\n［無可匯出的英文字幕］/);
  assert.doesNotMatch(transcript, /WEBVTT|signature/);
  // One-click upload: OAuth consent and optional-permission prompts are stubbed; the Gemini Notebook API is mocked.
  const notebookCalls = [];
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST' };
  await context.route('https://notebook.googleapis.com/**', async route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const url = new URL(request.url());
    notebookCalls.push({ method: request.method(), path: url.pathname, query: url.searchParams, auth: (await request.allHeaders()).authorization, body: request.postData() });
    const json = (body) => route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    if (request.method() === 'POST' && url.pathname === '/v1/notebooks') return json({ name: 'notebooks/nb1', displayName: JSON.parse(request.postData()).displayName });
    if (request.method() === 'POST' && url.pathname === '/upload/v1/notebooks/nb1/sources:upload') return json({ source: { name: 'notebooks/nb1/sources/s1', state: 'PROCESSING' } });
    if (request.method() === 'GET' && url.pathname === '/v1/notebooks/nb1/sources') return json({ sources: [{ name: 'notebooks/nb1/sources/s1', state: 'ACTIVE' }] });
    throw new Error(`Unexpected Gemini Notebook call: ${request.method()} ${url.pathname}`);
  });
  assert.equal(await exporter.locator('#clientIdStatus').textContent(), '', 'the built-in OAuth client needs no setup');
  assert.equal(await exporter.locator('#redirectUri').textContent(), `https://${extensionId}.chromiumapp.org/`);
  await exporter.locator('#oauthSettings summary').click();
  await exporter.locator('#clientId').fill('123456789-fixture1234.apps.googleusercontent.com');
  await exporter.locator('#saveClientId').click();
  await exporter.locator('#clientIdStatus').filter({ hasText: '已儲存' }).waitFor();
  await exporter.evaluate(() => {
    chrome.permissions.request = async () => true;
    chrome.permissions.contains = async () => true;
    chrome.identity = { async launchWebAuthFlow({ url, interactive }) {
      const auth = new URL(url);
      if (!interactive) throw new Error('interaction_required');
      const scope = encodeURIComponent('https://www.googleapis.com/auth/notebook');
      return `${auth.searchParams.get('redirect_uri')}#access_token=fixture-token&expires_in=3600&scope=${scope}&state=${auth.searchParams.get('state')}`;
    } };
  });
  await exporter.locator('#upload').click();
  assert.equal(await exporter.locator('#uploadMode').inputValue(), 'lecture');
  await exporter.locator('#notebookStatus').filter({ hasText: '已將 1 個來源加入「測試課程」' }).waitFor();
  assert.match(await exporter.locator('#notebookStatus').textContent(), /1 個單元沒有英文字幕，未建立來源/);
  assert.deepEqual(notebookCalls.map(call => `${call.method} ${call.path}`), [
    'POST /v1/notebooks', 'POST /upload/v1/notebooks/nb1/sources:upload', 'GET /v1/notebooks/nb1/sources',
  ]);
  assert(notebookCalls.every(call => call.auth === 'Bearer fixture-token'));
  assert.equal(notebookCalls[1].query.get('source.displayName'), '1. Welcome');
  assert.equal(notebookCalls[1].body, `測試課程\n${courseUrl}\n章節：第一章｜單元 1\n\n1. Welcome\nWelcome to the course.\n`);
  assert.equal(await exporter.locator('#notebookSelect').inputValue(), 'notebooks/nb1');
  assert(await exporter.locator('#disconnect').isVisible());

  const openingNotebook = context.waitForEvent('page');
  await exporter.locator('#notebook').click();
  const notebook = await openingNotebook;
  await notebook.waitForURL(notebookUrl);
  assert.equal(await notebook.title(), 'Gemini Notebook fixture');
  assert.deepEqual(errors, []);
  console.log('PASS Udemy popup → authenticated course reads → UTF-8 TXT download → one-click Gemini Notebook upload → Gemini Notebook handoff (mocked sites)');
} finally {
  if (context) await context.close();
  await rm(profile, { recursive: true, force: true });
}
