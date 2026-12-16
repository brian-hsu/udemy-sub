import assert from 'node:assert/strict';
import { readFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = join(root, 'artifacts');
await mkdir(artifacts, { recursive: true });
const videoPath = join(artifacts, 'test-clip.mp4');
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i',
  'color=c=0x132e25:s=640x360:r=10:d=12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', videoPath]);
const profile = await mkdtemp(join(tmpdir(), 'udemy-dual-test-'));
const extension = join(root, 'extension');
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    headless: true,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-sandbox'],
    ignoreDefaultArgs: ['--disable-extensions'],
    viewport: { width: 1100, height: 850 },
  });
  context.setDefaultTimeout(8000);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extensionId = new URL(worker.url()).hostname;
  await worker.evaluate(() => {
    globalThis.testCalls = [];
    globalThis.fetch = async (input, options) => {
      const url = new URL(input);
      let provider;
      if (url.origin === 'https://translate.googleapis.com' && url.pathname === '/translate_a/single') provider = 'google';
      else if (url.origin === 'https://translate.googleapis.com' && url.pathname === '/translate_a/t'
        && url.searchParams.get('client') === 'dict-chrome-ex') provider = 'googledict';
      else if (url.origin === 'https://api.mymemory.translated.net' && url.pathname === '/get') provider = 'mymemory';
      else if (url.origin === 'https://edge.microsoft.com' && url.pathname === '/translate/translatetext') provider = 'microsoft';
      else throw new Error(`Unexpected translation URL: ${url.href}`);
      const text = provider === 'microsoft' ? JSON.parse(options.body)[0] : url.searchParams.get('q');
      globalThis.testCalls.push(text);
      await new Promise(resolve => setTimeout(resolve, text.includes('Slow') ? 650 : 35));
      if (options.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (text.includes('Failure')) return new Response('failure', { status: 500 });
      const translated = text === 'A function lets us reuse the same piece of code.'
        ? '函式讓我們可以重複使用同一段程式碼。' : `繁中：${text}`;
      switch (provider) {
        case 'google': return Response.json([[[translated, text]]]);
        case 'googledict': return Response.json([`字典介面：${text}`]);
        case 'mymemory': return Response.json({ responseStatus: 200, responseData: { translatedText: `MyMemory：${text}` } });
        case 'microsoft': return Response.json([{ translations: [{ text: `Microsoft：${text}`, to: 'zh-Hant' }] }]);
      }
    };
  });
  let fixture = await readFile(join(root, 'demo/index.html'), 'utf8');
  fixture = fixture.replace(/<script[\s\S]*?<\/script>/g, '');
  fixture = fixture.replace('<section data-purpose="video-player"', '<div data-purpose="shaka-video-player"><section data-purpose="video-player"')
    .replace('</section>', '</section></div>');
  await context.route('https://www.udemy.com/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith('/test-clip.mp4')) {
      const bytes = await readFile(videoPath);
      const match = /^bytes=(\d+)-(\d*)/.exec(route.request().headers().range || '');
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Math.min(Number(match[2]), bytes.length - 1) : bytes.length - 1;
        return route.fulfill({ status: 206, contentType: 'video/mp4', body: bytes.subarray(start, end + 1),
          headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } });
      }
      return route.fulfill({ contentType: 'video/mp4', body: bytes, headers: { 'Accept-Ranges': 'bytes' } });
    }
    if (pathname.includes('icon128.png')) {
      return route.fulfill({ contentType: 'image/png', body: await readFile(join(extension, 'icons/icon128.png')) });
    }
    return route.fulfill({ contentType: 'text/html', body: fixture });
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('https://www.udemy.com/course/dual-subtitle-test/learn/lecture/1');
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
  await popup.locator('#enabled:not(:disabled)').waitFor();
  const setCue = text => page.locator('[data-purpose="captions-cue-text"]').evaluate((node, value) => { node.textContent = value; }, text);
  const translated = page.locator('#udemy-dual-subtitles .subtitle-translation');
  const original = page.locator('#udemy-dual-subtitles .subtitle-original');
  const waitText = async (locator, text) => {
    try { await locator.filter({ hasText: text }).waitFor({ state: 'visible', timeout: 6000 }); }
    catch (error) {
      console.error('Browser diagnostics:', await page.evaluate(() => {
        const host = document.querySelector('#udemy-dual-subtitles');
        return { host: host?.outerHTML, text: host?.shadowRoot?.textContent, rect: host?.getBoundingClientRect().toJSON(),
          video: document.querySelector('video')?.getBoundingClientRect().toJSON(),
          media: [...document.querySelectorAll('video')].map(v => ({readyState: v.readyState, time: v.currentTime, duration:v.duration,
            error: v.error?.message, tracks: [...v.textTracks].map(t => ({language:t.language,mode:t.mode,cues:t.cues?.length,active:t.activeCues?.length}))})) };
      }), 'Worker calls:', await worker.evaluate(() => testCalls), 'Page errors:', pageErrors);
      await page.screenshot({ path: join(artifacts, 'failure.png') });
      throw error;
    }
  };
  const status = () => popup.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://www.udemy.com/*' });
    return chrome.tabs.sendMessage(tab.id, { type: 'GET_STATUS' });
  });

  await setCue('A function lets us reuse the same piece of code.');
  await waitText(translated, '函式讓我們可以重複使用同一段程式碼。');
  assert.equal((await status()).source, 'dom');
  assert.equal(await original.innerText(), 'A function lets us reuse the same piece of code.');
  assert.equal(await page.locator('[data-purpose="captions-cue-text"]').evaluate(node => getComputedStyle(node).visibility), 'hidden');
  await page.screenshot({ path: join(artifacts, 'player-preview.png') });
  console.log('PASS actual MV3 loading, messaging, DOM bilingual overlay and native caption hiding');

  const placeCueBelow = below => page.locator('[data-purpose="shaka-video-player"]').evaluate((player, below) => {
    const videoArea = player.querySelector('[data-purpose="video-player"]');
    const overlayCue = videoArea.querySelector('[data-purpose="captions-cue-text"]');
    const text = overlayCue.textContent;
    if (below) {
      overlayCue.hidden = true;
      const well = document.createElement('div');
      well.className = 'well-module--container--9Y7tq';
      well.style.cssText = 'display:flex;justify-content:center;height:48px;overflow:hidden';
      const cue = document.createElement('span');
      cue.className = 'well-module--text--pTRTZ';
      cue.textContent = text;
      well.append(cue);
      player.append(well);
    } else {
      player.querySelector('[class^="well-module--container--"]').remove();
      overlayCue.hidden = false;
    }
  }, below);
  await placeCueBelow(true);
  const well = page.locator('[class^="well-module--container--"]');
  const wellCue = well.locator('span');
  await waitText(well.locator('.subtitle-translation'), '函式讓我們可以重複使用同一段程式碼。');
  assert.equal(await well.locator('.subtitle-original').innerText(), 'A function lets us reuse the same piece of code.');
  const videoRect = await page.locator('video').boundingBox();
  const wellRect = await well.boundingBox();
  const translationRect = await well.locator('.subtitle-translation').boundingBox();
  assert(wellRect.y >= videoRect.y + videoRect.height, 'the subtitle well starts below the video');
  assert(translationRect.y + translationRect.height <= wellRect.y + wellRect.height, 'the well does not clip the translation');
  assert.equal(await wellCue.isVisible(), false);
  await wellCue.evaluate(cue => { cue.textContent = 'Next cue below the video'; });
  await waitText(well.locator('.subtitle-translation'), '繁中：Next cue below the video');
  await popup.locator('#enabled').uncheck();
  await wellCue.waitFor({ state: 'visible' });
  await popup.locator('#enabled').check();
  await waitText(well.locator('.subtitle-translation'), '繁中：Next cue below the video');
  await placeCueBelow(false);
  await waitText(translated, '函式讓我們可以重複使用同一段程式碼。');
  assert((await original.boundingBox()).y < videoRect.y + videoRect.height);
  console.log('PASS Udemy dual captions follow the native below-video setting and restore the native cue when disabled');

  await setCue('Slow old caption');
  await waitText(original, 'Slow old caption');
  for (let attempt = 0; attempt < 30 && !await worker.evaluate(() => testCalls.includes('Slow old caption')); attempt++) {
    await page.waitForTimeout(25);
  }
  assert(await worker.evaluate(() => testCalls.includes('Slow old caption')));
  await setCue('New caption');
  await waitText(translated, '繁中：New caption');
  await page.waitForTimeout(700);
  assert.equal(await translated.innerText(), '繁中：New caption');
  await setCue('');
  await page.locator('#udemy-dual-subtitles').waitFor({ state: 'hidden' });
  console.log('PASS late translation cannot overwrite newer cue; cue gaps hide overlay');

  await setCue('Same cue after seek');
  await waitText(translated, '繁中：Same cue after seek');
  await page.evaluate(() => {
    const video = document.querySelector('video');
    video.dispatchEvent(new Event('seeking'));
    video.dispatchEvent(new Event('seeked'));
  });
  await page.waitForTimeout(750);
  await waitText(translated, '繁中：Same cue after seek');
  console.log('PASS seeking inside an unchanged DOM caption resumes the subtitle');

  await setCue('Failure caption');
  await waitText(page.locator('.subtitle-note'), '500');
  assert.equal(await original.innerText(), 'Failure caption');
  assert.equal((await status()).state, 'error');
  console.log('PASS translation failure preserves English with actionable status');

  await popup.locator('#enabled').uncheck();
  await page.locator('#udemy-dual-subtitles').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-purpose="captions-cue-text"]').evaluate(node => getComputedStyle(node).visibility), 'visible');
  await popup.locator('#enabled').check();
  await setCue('Styling test');
  await waitText(translated, '繁中：Styling test');
  await popup.locator('#fontSize').fill('32');
  await popup.locator('#displayMode').selectOption('translated');
  await page.waitForFunction(() => {
    const root = document.querySelector('#udemy-dual-subtitles')?.shadowRoot;
    return root && getComputedStyle(root.querySelector('.subtitle-translation')).fontSize === '32px'
      && root.querySelector('.subtitle-original').hidden;
  });
  assert.equal((await popup.evaluate(() => chrome.storage.local.get('settings'))).settings.fontSize, 32);
  await popup.locator('#displayMode').selectOption('dual');
  await popup.locator('#fontSize').fill('24');
  console.log('PASS popup changes persist and affect the actual content script; disable restores native captions');

  await popup.locator('.advanced summary').click();
  await popup.locator('#originalFontSize').fill('28');
  await popup.locator('#originalColor').fill('#aabbcc');
  await popup.locator('#translatedColor').fill('#ffdd22');
  await popup.locator('#backgroundColor').fill('#123456');
  await popup.locator('#backgroundOpacity').fill('60');
  await popup.locator('#lineHeight').fill('1.6');
  await popup.locator('#paddingVertical').fill('18');
  await popup.locator('#paddingHorizontal').fill('22');
  await popup.locator('#textShadow').uncheck();
  await page.waitForFunction(() => {
    const root = document.querySelector('#udemy-dual-subtitles').shadowRoot;
    const box = getComputedStyle(root.querySelector('.subtitle-box'));
    const en = getComputedStyle(root.querySelector('.subtitle-original'));
    const zh = getComputedStyle(root.querySelector('.subtitle-translation'));
    return en.fontSize === '28px' && en.color === 'rgb(170, 187, 204)'
      && zh.fontSize === '24px' && zh.color === 'rgb(255, 221, 34)'
      && box.backgroundColor === 'rgba(18, 52, 86, 0.6)' && box.padding === '18px 22px'
      && box.textShadow === 'none';
  });
  assert.equal(await popup.locator('#previewEnglish').evaluate(node => getComputedStyle(node).color), 'rgb(170, 187, 204)');
  const savedAppearance = (await popup.evaluate(() => chrome.storage.local.get('settings'))).settings;
  assert.equal(savedAppearance.textShadow, false);
  assert.equal(savedAppearance.lineHeight, 1.6);
  await popup.reload();
  await popup.locator('#enabled:not(:disabled)').waitFor();
  await popup.locator('.advanced summary').click();
  assert.equal(await popup.locator('#originalColor').inputValue(), '#aabbcc');
  await popup.locator('#resetAppearance').click();
  await page.waitForFunction(() => {
    const root = document.querySelector('#udemy-dual-subtitles').shadowRoot;
    const box = getComputedStyle(root.querySelector('.subtitle-box'));
    const en = getComputedStyle(root.querySelector('.subtitle-original'));
    const zh = getComputedStyle(root.querySelector('.subtitle-translation'));
    return en.color === 'rgb(255, 255, 255)' && en.fontSize === zh.fontSize
      && zh.color === 'rgb(255, 229, 102)' && box.backgroundColor === 'rgba(0, 0, 0, 0.5)'
      && box.borderRadius === '0px' && box.textShadow !== 'none';
  });
  await popup.screenshot({path: join(artifacts, 'appearance-controls.png'), fullPage: true});
  await popup.locator('.advanced summary').click();
  console.log('PASS independent subtitle styles, matching preview, persisted controls and reference-style reset');

  await setCue('Slow provider switch');
  await waitText(original, 'Slow provider switch');
  await popup.locator('#translationProvider').selectOption('googledict');
  await waitText(translated, '字典介面：Slow provider switch');
  await page.waitForTimeout(800);
  assert.equal(await translated.innerText(), '字典介面：Slow provider switch');
  await popup.reload();
  await popup.locator('#enabled:not(:disabled)').waitFor();
  assert.equal(await popup.locator('#translationProvider').inputValue(), 'googledict');
  await popup.locator('#resetAppearance').evaluate(node => node.click());
  assert.equal(await popup.locator('#translationProvider').inputValue(), 'googledict');
  await popup.locator('#translationProvider').selectOption('google');
  await waitText(translated, '繁中：Slow provider switch');
  await setCue('Styling test');
  await waitText(translated, '繁中：Styling test');
  console.log('PASS source selection persists, retranslates current cue and isolates late responses/cache');

  await setCue('Slow provider switch');
  await waitText(translated, '繁中：Slow provider switch');
  for (const [provider, prefix] of [['mymemory', 'MyMemory：'], ['microsoft', 'Microsoft：']]) {
    await popup.locator('#translationProvider').selectOption(provider);
    await waitText(translated, `${prefix}Slow provider switch`);
    assert.equal(await translated.innerText(), `${prefix}Slow provider switch`);
    await popup.reload();
    await popup.locator('#enabled:not(:disabled)').waitFor();
    assert.equal(await popup.locator('#translationProvider').inputValue(), provider);
    await popup.locator('#translationProvider').selectOption('google');
    await waitText(translated, '繁中：Slow provider switch');
    assert.equal(await translated.innerText(), '繁中：Slow provider switch');
    console.log(`PASS ${provider} selection retranslates current cue, persists and switches back to Google without mixing caches`);
  }
  await setCue('Styling test');
  await waitText(translated, '繁中：Styling test');

  const videoSession = await context.newCDPSession(page);
  const worlds = [];
  videoSession.on('Runtime.executionContextCreated', ({ context: world }) => worlds.push(world));
  await videoSession.send('Runtime.enable');
  const isolatedWorld = worlds.find(world => world.origin === `chrome-extension://${extensionId}`);
  assert(isolatedWorld, 'Extension content script has an isolated world');
  const mockContentTranslator = await videoSession.send('Runtime.evaluate', {
    contextId: isolatedWorld.id,
    expression: `Object.defineProperty(globalThis, 'Translator', { configurable: true, value: {
      ready: false,
      async availability() { return this.ready ? 'available' : 'downloadable'; },
      async create(options) {
        if (!this.ready && !navigator.userActivation.isActive) throw new DOMException('User activation required', 'NotAllowedError');
        if (options.sourceLanguage !== 'en' || options.targetLanguage !== 'zh-Hant') throw new Error('Unexpected model');
        this.ready = true;
        return { translate: async text => '本機：' + text, destroy() {} };
      }
    } })`,
  });
  assert(!mockContentTranslator.exceptionDetails);
  await page.bringToFront();
  await popup.reload();
  await popup.locator('#enabled:not(:disabled)').waitFor();
  await popup.evaluate(() => {
    Object.defineProperty(globalThis, 'Translator', { configurable: true, value: {
      availability: async () => 'available',
    } });
  });
  await popup.locator('#translationProvider').selectOption('chromelocal');
  await waitText(page.locator('.subtitle-note'), 'Chrome');
  await setCue('Private local caption');
  await popup.locator('#downloadLocalModel').click({ timeout: 3000 });
  await popup.locator('#localModelStatus').filter({ hasText: '模型已就緒' }).waitFor();
  await waitText(translated, '本機：Private local caption');
  assert.equal(await worker.evaluate(() => testCalls.includes('Private local caption')), false);
  await popup.locator('#translationProvider').selectOption('google');
  await waitText(translated, '繁中：Private local caption');
  console.log('PASS Chrome model setup activates the course origin even when the popup already reports the model ready');

  await page.bringToFront();
  await page.locator('#fullscreen').evaluate(button => {
    button.onclick = () => document.querySelector('[data-purpose="video-player"]').requestFullscreen();
  });
  await page.locator('#fullscreen').click();
  await page.waitForFunction(() => document.fullscreenElement?.contains(document.querySelector('#udemy-dual-subtitles')));
  assert(await translated.isVisible());
  await page.evaluate(() => document.exitFullscreen());
  console.log('PASS fullscreen overlay follows the player');

  const callsBefore = await worker.evaluate(() => testCalls.length);
  await setCue('');
  await page.locator('#udemy-dual-subtitles').waitFor({ state: 'hidden' });
  await setCue('Styling test');
  await waitText(translated, '繁中：Styling test');
  assert.equal(await worker.evaluate(() => testCalls.length), callsBefore);
  const cleared = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' }));
  assert.equal(cleared.ok, true);
  await page.waitForTimeout(100);
  await setCue('');
  await page.locator('#udemy-dual-subtitles').waitFor({ state: 'hidden' });
  await setCue('Styling test');
  await waitText(translated, '繁中：Styling test');
  assert.equal(await worker.evaluate(() => testCalls.length), callsBefore + 1);
  console.log('PASS cache reuse and clearing across background and content');

  await setCue('');
  await page.evaluate(async () => {
    const video = document.querySelector('video');
    video.src = '/test-clip.mp4';
    await new Promise((resolve, reject) => {
      video.addEventListener('loadeddata', resolve, { once: true });
      video.addEventListener('error', () => reject(new Error(video.error?.message)), { once: true });
      video.load();
    });
    const track = video.addTextTrack('captions', 'English [Auto]', 'en');
    track.addCue(new VTTCue(0, 3, 'Native track first cue'));
    track.addCue(new VTTCue(4, 8, 'Native track second cue'));
    track.mode = 'showing';
    globalThis.fixtureTrack = track;
    video.currentTime = 0.1;
  });
  await waitText(translated, '繁中：Native track first cue');
  assert.equal((await status()).source, 'track');
  await page.evaluate(() => { document.querySelector('video').currentTime = 4.2; });
  await waitText(translated, '繁中：Native track second cue');
  await page.evaluate(() => { document.querySelector('video').currentTime = 9; });
  await page.locator('#udemy-dual-subtitles').waitFor({ state: 'hidden' });
  await popup.locator('#enabled').uncheck();
  await page.waitForFunction(() => fixtureTrack.mode === 'showing');
  await popup.locator('#enabled').check();
  console.log('PASS native TextTrack reading, seek synchronization, cue expiry and track restoration');

  await page.evaluate(() => {
    const video = document.querySelector('video');
    video.currentTime = 0.1;
    const track = video.addTextTrack('captions', 'English alternate', 'en');
    track.addCue(new VTTCue(0, 3, 'Alternate English track'));
    track.mode = 'showing';
    globalThis.alternateTrack = track;
  });
  await waitText(translated, '繁中：Alternate English track');
  await page.waitForTimeout(1300);
  assert.equal(await translated.innerText(), '繁中：Alternate English track');
  assert.equal(await page.evaluate(() => fixtureTrack.mode), 'disabled');
  await popup.locator('#enabled').uncheck();
  await page.waitForFunction(() => alternateTrack.mode === 'showing' && fixtureTrack.mode === 'disabled');
  await popup.locator('#enabled').check();
  console.log('PASS English track selection remains stable and restores the selected track');

  await page.evaluate(() => {
    document.querySelector('video').replaceWith(document.createElement('video'));
    history.pushState({}, '', '/course/dual-subtitle-test/learn/lecture/2');
  });
  await page.waitForTimeout(800);
  await setCue('A new lecture');
  await waitText(translated, '繁中：A new lecture');
  assert.equal((await status()).source, 'dom');
  console.log('PASS SPA lecture navigation and replaced video');

  await context.route('https://www.youtube.com/**', route => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html lang="zh-Hant"><div id="movie_player" class="html5-video-player">
      <video width="640" height="360"></video>
      <div class="ytp-chrome-controls"><button class="ytp-subtitles-button" aria-pressed="true">CC</button></div>
      <button id="fullscreen" onclick="this.parentElement.requestFullscreen()">Fullscreen</button>
      <div id="ytp-caption-window-container"><div class="caption-window" lang="en">
        <span class="ytp-caption-segment">YouTube English</span>
        <span class="ytp-caption-segment">captions</span>
      </div></div></div><ytd-watch-metadata><div id="title"><h1>Example video</h1></div></ytd-watch-metadata></html>`,
  }));
  const youtube = await context.newPage();
  await youtube.goto('https://www.youtube.com/watch?v=first');
  await youtube.bringToFront();
  await popup.reload();
  await popup.locator('#enabled:not(:disabled)').waitFor();
  assert.equal(await popup.locator('#site').inputValue(), 'youtube');
  assert.equal(await popup.locator('#enabled').isChecked(), false);
  assert.equal(await popup.locator('#fontSize').inputValue(), '24');
  const youtubeTranslation = youtube.locator('.subtitle-translation');
  await popup.locator('#enabled').check();
  await youtubeTranslation.filter({ hasText: '繁中：YouTube English captions' }).waitFor({ state: 'visible' });
  await popup.locator('#translationProvider').selectOption('googledict');
  await youtubeTranslation.filter({ hasText: '字典介面：YouTube English captions' }).waitFor({ state: 'visible' });
  await popup.locator('#fontSize').fill('36');
  await youtube.waitForFunction(() => getComputedStyle(document.querySelector('#udemy-dual-subtitles'))
    .getPropertyValue('--subtitle-size') === '36px');
  assert.equal(await translated.innerText(), '繁中：A new lecture');
  assert.equal(await translated.evaluate(node => getComputedStyle(node).fontSize), '24px');
  await popup.locator('#site').selectOption('udemy');
  assert.equal(await popup.locator('#translationProvider').inputValue(), 'google');
  assert.equal(await popup.locator('#fontSize').inputValue(), '24');
  await popup.locator('#enabled').uncheck();
  await page.locator('#udemy-dual-subtitles').waitFor({ state: 'hidden' });
  assert(await youtubeTranslation.isVisible());
  await popup.locator('#enabled').check();
  await popup.locator('#site').selectOption('youtube');
  assert.equal(await popup.locator('#translationProvider').inputValue(), 'googledict');
  assert.equal(await popup.locator('#fontSize').inputValue(), '36');
  await youtube.locator('#fullscreen').click();
  await youtube.waitForFunction(() => document.fullscreenElement?.contains(document.querySelector('#udemy-dual-subtitles')));
  await youtube.locator('.caption-window').evaluate(node => node.setAttribute('lang', 'es'));
  await youtubeTranslation.waitFor({ state: 'hidden' });
  await youtube.locator('.caption-window').evaluate(node => node.setAttribute('lang', 'en'));
  await youtubeTranslation.filter({ hasText: '字典介面：YouTube English captions' }).waitFor({ state: 'visible' });
  await youtube.locator('.ytp-subtitles-button').evaluate(node => node.setAttribute('aria-pressed', 'false'));
  await youtubeTranslation.waitFor({ state: 'hidden' });
  await youtube.evaluate(() => document.exitFullscreen());
  await youtube.evaluate(() => {
    history.pushState({}, '', '/watch?v=second');
    document.querySelector('.caption-window').innerHTML = '<span class="ytp-caption-segment">New YouTube video</span>';
    document.querySelector('.ytp-subtitles-button').setAttribute('aria-pressed', 'true');
  });
  await youtubeTranslation.filter({ hasText: '字典介面：New YouTube video' }).waitFor({ state: 'visible' });
  const placement = youtube.getByRole('button', { name: '下方顯示字幕' });
  const besideCC = youtube.locator('.ytp-subtitles-button + button').and(placement);
  await besideCC.waitFor();
  assert.equal(await placement.getAttribute('aria-pressed'), 'false');
  const below = youtube.locator('ytd-watch-metadata #title > #udemy-dual-subtitles');
  await placement.click();
  await below.locator('.subtitle-translation').filter({ hasText: '字典介面：New YouTube video' }).waitFor();
  assert.equal(await below.locator('.subtitle-original').innerText(), 'New YouTube video');
  assert.equal(await placement.getAttribute('aria-pressed'), 'true');
  assert.equal(await youtube.locator('.ytp-caption-segment').evaluate(node => getComputedStyle(node).visibility), 'hidden');
  assert.equal(await below.locator('.subtitle-original').evaluate(node => getComputedStyle(node).textAlign), 'center');
  assert.equal(await below.locator('.subtitle-translation').evaluate(node => getComputedStyle(node).textAlign), 'center');
  assert(await below.evaluate(node => {
    const box = node.shadowRoot.querySelector('.subtitle-box');
    const heading = node.parentElement.querySelector('h1');
    return getComputedStyle(box).borderBottomWidth === '1px'
      && heading.getBoundingClientRect().top - box.getBoundingClientRect().bottom >= 16;
  }), 'The caption divider must leave at least 16px before the title');
  await youtube.locator('ytd-watch-metadata #title').screenshot({ path: join(artifacts, 'youtube-subtitles-below.png') });
  await youtube.locator('.ytp-caption-segment').evaluate(node => { node.textContent = 'Next caption below the player'; });
  await below.locator('.subtitle-translation').filter({ hasText: '字典介面：Next caption below the player' }).waitFor();
  assert.equal(await below.locator('.subtitle-original').innerText(), 'Next caption below the player');
  await youtube.locator('#fullscreen').click();
  await youtube.waitForFunction(() => document.fullscreenElement?.contains(document.querySelector('#udemy-dual-subtitles')));
  await youtube.evaluate(() => document.exitFullscreen());
  await below.locator('.subtitle-translation').filter({ hasText: '字典介面：Next caption below the player' }).waitFor();
  await youtube.reload();
  await below.locator('.subtitle-translation').filter({ hasText: '字典介面：YouTube English captions' }).waitFor();
  assert.equal(await placement.getAttribute('aria-pressed'), 'true');
  await placement.click();
  await below.waitFor({ state: 'detached' });
  await youtubeTranslation.filter({ hasText: '字典介面：YouTube English captions' }).waitFor();
  assert.equal(await placement.getAttribute('aria-pressed'), 'false');
  console.log('PASS YouTube subtitle placement toggles both lines, follows cues, falls back in fullscreen and survives reload');
  await popup.locator('#enabled').uncheck();
  await youtubeTranslation.waitFor({ state: 'hidden' });
  assert.deepEqual(await youtube.locator('.ytp-caption-segment').evaluateAll(nodes =>
    nodes.map(node => getComputedStyle(node).visibility)), ['visible', 'visible']);
  await waitText(translated, '繁中：A new lecture');
  await page.bringToFront();
  await popup.reload();
  await popup.locator('#enabled:not(:disabled)').waitFor();
  assert.equal(await popup.locator('#site').inputValue(), 'udemy');
  assert.equal(await popup.locator('#enabled').isChecked(), true);
  console.log('PASS domain detection, YouTube captions and navigation, and independent Udemy/YouTube settings');

  const appleVideo = (await readFile(videoPath)).toString('base64');
  await context.route('https://tv.apple.com/**', route => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html lang="zh-Hant">
      <style>
        video { object-fit: contain; }
        main:fullscreen video { display: block; width: 100vw; height: 100vh; }
      </style>
      <dialog style="margin: 0; top: 40px; left: 80px; transform: translate(24px, 16px)">
      <main data-testid="video-player">
      <div data-testid="video-container">
        <video width="640" height="360" src="data:video/mp4;base64,${appleVideo}"></video>
      </div>
      <button id="fullscreen" onclick="this.parentElement.requestFullscreen()">Fullscreen</button>
      <label>Subtitles <select id="captions">
        <option value="off">Off</option><option value="en">English (CC)</option><option value="zh">繁體中文</option>
      </select></label></main></dialog><script>
        document.querySelector('dialog').showModal();
        const video = document.querySelector('video');
        const en = video.addTextTrack('captions', 'English (CC)', 'en-US');
        const zh = video.addTextTrack('subtitles', '繁體中文', 'zh-Hant');
        for (const [track, start, end, text] of [
          [en, 0, 4, 'Hello from Apple TV'], [en, 5, 9, 'Next Apple TV caption'], [zh, 0, 12, '官方繁體中文字幕'],
        ]) {
          const cue = new VTTCue(start, end, text);
          cue.snapToLines = false;
          cue.line = 98;
          track.addCue(cue);
        }
        document.querySelector('#captions').onchange = ({ target: { value } }) => {
          en.mode = value === 'en' ? 'showing' : 'disabled';
          zh.mode = value === 'zh' ? 'showing' : 'disabled';
        };
      </script></html>`,
  }));
  const apple = await context.newPage();
  apple.on('pageerror', error => pageErrors.push(error.message));
  await apple.goto('https://tv.apple.com/tw/movie/example');
  await apple.bringToFront();
  await popup.reload();
  await popup.locator('#enabled:not(:disabled)').waitFor();
  assert.equal(await popup.locator('#site').inputValue(), 'appleTv');
  assert(!(await popup.locator('#enabled').isChecked()));
  assert(await popup.locator('#courseExport').isHidden());
  const appleOverlay = apple.locator('#udemy-dual-subtitles');
  const appleEnglish = appleOverlay.locator('.subtitle-original');
  const appleChinese = appleOverlay.locator('.subtitle-translation');
  const captions = apple.getByLabel('Subtitles');
  const video = apple.locator('video');
  await apple.waitForFunction(() => document.querySelector('video').readyState >= 2);
  await video.evaluate(node => { node.currentTime = 1; });
  const { x, y, width, height } = await video.boundingBox();
  const nativeRegion = () => apple.screenshot({ clip: { x, y: y + height - 40, width, height: 40 } });
  const overlayRegion = () => apple.screenshot({ clip: { x, y: y + height - 160, width, height: 120 } });
  const cleanVideo = await nativeRegion();
  const cleanSubtitleArea = await overlayRegion();
  await captions.selectOption('en');
  await apple.waitForFunction(() => document.querySelector('video').textTracks[0].activeCues.length === 1);
  await apple.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const nativeEnglish = await nativeRegion();
  assert(!nativeEnglish.equals(cleanVideo), 'Chrome should paint its native cue before the extension takes over');
  assert(await appleOverlay.isHidden());
  await popup.locator('#enabled').check();
  await appleChinese.filter({ hasText: '繁中：Hello from Apple TV' }).waitFor();
  assert.equal(await appleEnglish.innerText(), 'Hello from Apple TV');
  assert(!(await overlayRegion()).equals(cleanSubtitleArea), 'Bilingual text must be painted over the modal video');
  assert((await nativeRegion()).equals(cleanVideo), 'The native cue should not duplicate the bilingual overlay');
  assert.equal(await video.evaluate(node => node.textTracks[0].mode), 'showing');
  await apple.screenshot({ path: join(artifacts, 'apple-tv-subtitles.png') });
  await popup.locator('#displayMode').selectOption('translated');
  await appleEnglish.waitFor({ state: 'hidden' });
  assert(await appleChinese.isVisible());
  await popup.locator('#displayMode').selectOption('dual');
  await appleEnglish.waitFor({ state: 'visible' });
  const subtitlePosition = popup.getByLabel('字幕位置', { exact: true });
  await subtitlePosition.fill('0');
  assert.equal(await popup.locator('#bottomOffsetValue').innerText(), '貼齊播放器底部');
  await apple.waitForFunction(() => {
    const video = document.querySelector('video');
    const box = document.querySelector('#udemy-dual-subtitles').shadowRoot.querySelector('.subtitle-box');
    return Math.abs(box.getBoundingClientRect().bottom - video.getBoundingClientRect().bottom) < 1;
  });
  await popup.reload();
  await popup.locator('#enabled:not(:disabled)').waitFor();
  assert.equal(await subtitlePosition.inputValue(), '0');
  await apple.locator('#fullscreen').click();
  await apple.waitForFunction(() => {
    const host = document.querySelector('#udemy-dual-subtitles');
    if (!document.fullscreenElement?.contains(host)) return false;
    const video = document.querySelector('video');
    const frame = video.getBoundingClientRect();
    const pictureBottom = frame.top + (frame.height + frame.width * video.videoHeight / video.videoWidth) / 2;
    const box = host.shadowRoot.querySelector('.subtitle-box').getBoundingClientRect();
    return Math.abs(box.bottom - innerHeight) < 1 && box.top > pictureBottom;
  });
  await apple.screenshot({ path: join(artifacts, 'apple-tv-subtitles-fullscreen.png') });
  await video.evaluate(node => { node.currentTime = 6; });
  await appleChinese.filter({ hasText: '繁中：Next Apple TV caption' }).waitFor();
  await captions.selectOption('zh');
  await appleOverlay.waitFor({ state: 'hidden' });
  assert.equal(await video.evaluate(node => node.textTracks[1].mode), 'showing');
  await captions.selectOption('en');
  await appleChinese.filter({ hasText: '繁中：Next Apple TV caption' }).waitFor();
  await captions.selectOption('off');
  await appleOverlay.waitFor({ state: 'hidden' });
  await apple.evaluate(() => document.exitFullscreen());
  await video.evaluate(node => { node.currentTime = 1; });
  await captions.selectOption('en');
  await apple.locator('dialog:modal #udemy-dual-subtitles .subtitle-translation')
    .filter({ hasText: '繁中：Hello from Apple TV' }).waitFor();
  await popup.locator('#enabled').uncheck();
  await appleOverlay.waitFor({ state: 'hidden' });
  assert((await nativeRegion()).equals(nativeEnglish), 'Disabling the extension should restore Chrome’s cue');
  console.log('PASS Apple TV captions reach the player edge and stay below the picture in fullscreen, follow seeking, and restore native cues');

  await popup.setViewportSize({ width: 380, height: 800 });
  await popup.locator('body').screenshot({ path: join(artifacts, 'popup-preview.png') });
  const popupBox = await popup.locator('body').boundingBox();
  assert(popupBox.height <= 600, `Popup default height should fit Chrome: ${popupBox.height}`);
  assert.deepEqual(pageErrors, []);
  console.log('PASS no uncaught page errors; screenshots saved in artifacts/');

  const demo = await context.newPage();
  await demo.goto(new URL('../demo/index.html', import.meta.url).href);
  await demo.locator('.subtitle-translation').filter({ hasText: '學習新事物' }).waitFor({ state: 'visible' });
  await demo.locator('#error').click();
  await demo.locator('.subtitle-note').filter({ hasText: '示意：翻譯暫時無法連線' }).waitFor({ state: 'visible' });
  const staticPopup = await context.newPage();
  await staticPopup.goto(new URL('../extension/popup/popup.html', import.meta.url).href);
  assert.match(await staticPopup.locator('#statusText').innerText(), /示意預覽/);
  await staticPopup.locator('#displayMode').selectOption('translated');
  assert(await staticPopup.locator('#previewEnglish').isHidden());
  console.log('PASS standalone demo and static popup preview work without extension APIs');
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
