import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const profile = await mkdtemp(join(tmpdir(), 'youtube-notebook-test-'));
const watchUrl = 'https://www.youtube.com/watch?v=video123';
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    headless: true,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-sandbox'],
    ignoreDefaultArgs: ['--disable-extensions'],
  });
  context.setDefaultTimeout(5000);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  await worker.evaluate(() => {
    chrome.permissions.contains = async () => true;
    globalThis.uploads = [];
    globalThis.fetch = async (input, { method, body, headers }) => {
      const url = new URL(input);
      if (url.origin !== 'https://notebook.googleapis.com' || headers.Authorization !== 'Bearer test-token') {
        throw new Error(`Unexpected request: ${method} ${input}`);
      }
      if (url.pathname === '/v1/notebooks/demo/sources' && method === 'GET') {
        return Response.json({ sources: uploads.map(({ title }, index) => ({
          name: `notebooks/demo/sources/source${index + 1}`, displayName: title,
        })) });
      }
      if (url.pathname === '/upload/v1/notebooks/demo/sources:upload' && method === 'POST') {
        uploads.push({ title: url.searchParams.get('source.displayName'), text: await body.text() });
        return Response.json({ source: { name: `notebooks/demo/sources/source${uploads.length}`, state: 'PROCESSING' } });
      }
      throw new Error(`Unexpected request: ${method} ${input}`);
    };
  });
  const playerUI = `<div class="ytp-chrome-controls"><div class="ytp-right-controls">
    <button onclick="document.querySelector('#movie_player').requestFullscreen()">全螢幕</button>
  </div></div>`;
  let captionReads = 0;
  await context.route('https://www.youtube.com/**', route => {
    if (new URL(route.request().url()).pathname === '/api/timedtext') {
      captionReads++;
      return route.fulfill({ json: { events: [{ tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: 'Hello from the video.' }] }] } });
    }
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html lang="zh-Hant">
      <style>
        #movie_player { position: relative; width: 640px; height: 360px; background: #101010; }
        #movie_player:fullscreen { width: 100%; height: 100%; }
        .ytp-chrome-controls { position: absolute; right: 12px; bottom: 12px; }
        .ytp-button { height: 36px; color: white; background: transparent; border: 0; }
      </style>
      <div id="movie_player"><video muted autoplay></video>${playerUI}</div>
      <script>
        const player = document.querySelector('#movie_player');
        player.getPlayerResponse = () => {
          const videoId = new URL(location.href).searchParams.get('v');
          const videoDetails = { videoId, title: 'Fixture video', author: 'Fixture channel', lengthSeconds: '30' };
          const captions = videoId === 'video123' ? { playerCaptionsTracklistRenderer: {
            captionTracks: [{ languageCode: 'en', baseUrl: '/api/timedtext?v=video123&lang=en' }],
          } } : undefined;
          return { videoDetails, captions };
        };
        const canvas = document.createElement('canvas');
        canvas.getContext('2d').fillRect(0, 0, 10, 10);
        player.querySelector('video').srcObject = canvas.captureStream();
      </script>` });
  });
  const youtube = await context.newPage();
  await youtube.goto(watchUrl);
  await youtube.waitForFunction(() => !document.querySelector('video').paused);
  const button = youtube.locator('.ytp-right-controls').getByRole('button', { name: '加入 Gemini Notebook' });
  const panel = youtube.getByRole('region', { name: '加入 Gemini Notebook' });
  await button.click();
  await panel.getByText('尚未連結 Google 帳戶。連結後可選擇並記住筆記本。').waitFor();
  assert(await panel.getByRole('button', { name: '匯入英文字幕' }).isDisabled());
  assert.equal(captionReads, 0);

  const opened = context.waitForEvent('page');
  await panel.getByRole('button', { name: '連結 Google 帳戶', exact: true }).click();
  const setup = await opened;
  await setup.waitForURL('**/export/notebook-setup.html');
  await setup.evaluate(() => {
    chrome.permissions.request = async () => true;
    chrome.identity = { async launchWebAuthFlow({ url, interactive }) {
      if (!interactive) throw new Error('interaction_required');
      const params = new URL(url).searchParams;
      const token = new URLSearchParams({ access_token: 'test-token', scope: params.get('scope'), state: params.get('state') });
      return `${params.get('redirect_uri')}#${token}`;
    } };
    globalThis.fetch = async input => {
      if (!input.startsWith('https://notebook.googleapis.com/v1/notebooks?')) throw new Error(`Unexpected request: ${input}`);
      return Response.json({ notebooks: [{ name: 'notebooks/demo', displayName: '練習筆記' }] });
    };
  });
  await setup.getByRole('button', { name: '連結 Google 帳戶' }).click();
  await panel.getByText('Google 帳戶已連結，請選擇要記住的筆記本。').waitFor();
  assert(await panel.getByRole('button', { name: '選擇筆記本', exact: true }).isEnabled());
  assert(await panel.getByRole('button', { name: '匯入英文字幕' }).isDisabled());
  await setup.locator('#notebookSelect').selectOption('notebooks/demo');
  await setup.getByRole('button', { name: '儲存選擇' }).click();
  await setup.getByText(/已儲存.*練習筆記/).waitFor();
  await setup.close();

  await panel.getByText('匯入到「練習筆記」').waitFor();
  await youtube.reload();
  await button.click();
  await panel.getByText('匯入到「練習筆記」').waitFor();
  assert.equal(captionReads, 0, 'opening the panel and choosing a notebook must not read subtitles');
  await panel.getByRole('button', { name: '切換筆記本' }).waitFor();
  await panel.getByRole('button', { name: '匯入英文字幕' }).click();
  await panel.getByRole('status').filter({ hasText: '已加入「練習筆記」' }).waitFor();
  const uploads = () => worker.evaluate(() => globalThis.uploads);
  assert.deepEqual(await uploads(), [{ title: 'Fixture video', text: `Fixture video\n${watchUrl}\n頻道：Fixture channel｜長度：0:30｜英文字幕\n\n[0:00] Hello from the video.\n` }]);
  assert.equal(captionReads, 1);
  await panel.getByRole('button', { name: '匯入英文字幕' }).click();
  await panel.getByRole('status').filter({ hasText: '已有這部影片' }).waitFor();
  assert.equal((await uploads()).length, 1);
  await panel.getByRole('button', { name: '仍要上傳' }).click();
  await panel.getByRole('status').filter({ hasText: '已加入「練習筆記」' }).waitFor();
  assert.equal((await uploads()).length, 2);

  await youtube.evaluate(html => {
    history.pushState({}, '', '/watch?v=other123');
    document.querySelector('.ytp-chrome-controls').outerHTML = html;
    document.dispatchEvent(new Event('yt-navigate-finish'));
  }, playerUI);
  await panel.waitFor({ state: 'hidden' });
  await youtube.getByRole('button', { name: '全螢幕' }).click();
  await button.click();
  await panel.getByText('匯入到「練習筆記」').waitFor();
  assert(await panel.evaluate(node => document.fullscreenElement?.contains(node.getRootNode().host)));
  await panel.getByRole('button', { name: '匯入英文字幕' }).click();
  await panel.getByRole('status').filter({ hasText: '沒有英文字幕' }).waitFor();
  assert.equal((await uploads()).length, 2);
  assert(context.pages().every(page => page === youtube || page.url() === 'about:blank'), 'player import must not open another video');
  await youtube.evaluate(() => {
    history.pushState({}, '', '/results?search_query=test');
    document.dispatchEvent(new Event('yt-navigate-finish'));
  });
  await button.waitFor({ state: 'detached' });
  console.log('PASS YouTube player → Google connection → remembered notebook after reload → caption upload, duplicate confirmation, fullscreen, and SPA navigation');
} finally {
  if (context) await context.close();
  await rm(profile, { recursive: true, force: true });
}
