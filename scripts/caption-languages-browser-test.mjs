import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const profile = await mkdtemp(join(tmpdir(), 'caption-languages-test-'));
let context;
try {
  const clip = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=320x180:d=4:r=10',
    '-an', '-c:v', 'libx264', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']).toString('base64');
  context = await chromium.launchPersistentContext(profile, {
    headless: true,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-sandbox'],
    ignoreDefaultArgs: ['--disable-extensions'],
  });
  context.setDefaultTimeout(6000);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  await worker.evaluate(async () => {
    await chrome.storage.local.set({ youtubeSettings: { enabled: true }, appleTvSettings: { enabled: true } });
    globalThis.requests = [];
    globalThis.fetch = async input => {
      const url = new URL(input);
      const language = url.searchParams.get('sl');
      const text = url.searchParams.get('q');
      if (url.pathname !== '/translate_a/single' || url.searchParams.get('tl') !== 'zh-TW') throw new Error(`Unexpected URL ${url}`);
      requests.push({ language, text });
      return Response.json([[[`繁中 ${language}：${text}`, text]]]);
    };
  });
  const html = '<!doctype html><meta charset="utf-8">';
  const video = `<video width="320" height="180" preload="auto" src="data:video/mp4;base64,${clip}"></video>`;
  const nativeTracks = `<select aria-label="字幕"><option value="off">Off</option><option value="en">English</option>
    <option value="ja">日本語</option><option value="ko">한국어</option><option value="fr">Français</option></select><script>
    const video = document.querySelector('video');
    const tracks = Object.fromEntries([['en', 'English', 'Hello'], ['ja-JP', '日本語', '確認'], ['ko-KR', '한국어', '確認'],
      ['fr', 'Français', 'Bonjour']].map(([lang, label, text]) => {
      const track = video.addTextTrack('captions', label, lang);
      track.addCue(new VTTCue(0, 3, text));
      return [lang.slice(0,2), track];
    }));
    document.querySelector('select').onchange = event => {
      for (const [lang, track] of Object.entries(tracks)) track.mode = lang === event.target.value ? 'showing' : 'disabled';
    };
  </script>`;
  await context.route('https://www.udemy.com/**', route => route.fulfill({ contentType: 'text/html', body:
    `${html}<div data-purpose="video-player">${video}</div>${nativeTracks}` }));
  await context.route('https://tv.apple.com/**', route => route.fulfill({ contentType: 'text/html', body:
    `${html}<dialog><div data-testid="video-container">${video}</div>${nativeTracks}</dialog><script>document.querySelector('dialog').showModal();</script>` }));

  async function expectSubtitle(page, language, text, local = false) {
    const original = page.locator('#udemy-dual-subtitles .subtitle-original');
    const translated = page.locator('#udemy-dual-subtitles .subtitle-translation');
    const expected = `${local ? '本機繁中' : '繁中'} ${language}：${text}`;
    await translated.filter({ hasText: expected }).waitFor();
    assert.equal(await translated.innerText(), expected);
    assert.equal(await original.innerText(), text);
    assert.equal(await original.getAttribute('lang'), language);
  }
  const page = await context.newPage();
  for (const url of ['https://www.udemy.com/course/fixture/learn/lecture/1', 'https://tv.apple.com/tw/movie/fixture']) {
    await page.goto(url);
    await page.locator('video').evaluate(video => { video.currentTime = 1; });
    const select = page.getByRole('combobox', { name: '字幕', exact: true });
    for (const [language, text] of [['ja', '確認'], ['ko', '確認'], ['en', 'Hello']]) {
      await select.selectOption(language);
      await expectSubtitle(page, language, text);
    }
    await select.selectOption('fr');
    await page.locator('#udemy-dual-subtitles .subtitle-translation').waitFor({ state: 'hidden' });
    assert(!await worker.evaluate(() => requests.some(({ text }) => text === 'Bonjour')));
  }

  await context.route('https://www.youtube.com/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/timedtext') {
      const language = url.searchParams.get('tlang') || url.searchParams.get('lang');
      return route.fulfill({ json: { events: [
        { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: '確認' }] },
        { tStartMs: 2000, dDurationMs: 1500, segs: [{ utf8: `${language} next` }] },
      ] } });
    }
    const id = url.pathname.startsWith('/shorts/') ? 'shorts-player' : 'movie_player';
    const player = `<div id="${id}" class="html5-video-player">${video}<button class="ytp-subtitles-button" aria-pressed="true">CC</button>
      <div class="caption-window"><span class="ytp-caption-segment"></span></div></div>`;
    return route.fulfill({ contentType: 'text/html', body: html + (id === 'movie_player' ? player
      : `<ytd-reel-video-renderer video-id="short123" is-active>${player}</ytd-reel-video-renderer>`) });
  });
  const loadTrack = (id, language, translated = '') => page.evaluate(async ({ id, language, translated }) => {
    await (await fetch(`/api/timedtext?v=${id}&lang=${language}&fmt=json3${translated ? `&tlang=${translated}` : ''}`)).json();
  }, { id, language, translated });
  const seek = time => page.locator('video').evaluate(async (video, time) => {
    if (video.readyState < 2) await new Promise(resolve => video.addEventListener('loadeddata', resolve, { once: true }));
    video.currentTime = time;
  }, time);
  await page.goto('https://www.youtube.com/watch?v=watch123');
  const popup = await context.newPage();
  await popup.goto(new URL('/popup/popup.html', worker.url()).href);
  await page.bringToFront();
  await popup.reload();
  await popup.locator('#statusText').filter({ hasText: '等待下一句字幕' }).waitFor();
  await loadTrack('watch123', 'ja-JP');
  await expectSubtitle(page, 'ja', '確認');
  await popup.locator('#statusText').filter({ hasText: '已預備 1 / 1 句' }).waitFor();
  assert(await worker.evaluate(() => requests.some(({ language, text }) => language === 'ja' && text === 'ja-JP next')));
  await loadTrack('watch123', 'ko');
  await expectSubtitle(page, 'ko', '確認');
  await seek(2.2);
  await expectSubtitle(page, 'ko', 'ko next');
  await page.locator('.caption-window').evaluate(node => {
    node.lang = 'ja';
    node.firstElementChild.textContent = 'DOM 字幕';
  });
  await expectSubtitle(page, 'ja', 'DOM 字幕');

  await page.goto('https://www.youtube.com/shorts/short123');
  await popup.reload();
  await popup.locator('#statusText').filter({ hasText: '等待下一句字幕' }).waitFor();
  await loadTrack('short123', 'en', 'ko');
  await expectSubtitle(page, 'ko', '確認');
  await seek(2.2);
  await expectSubtitle(page, 'ko', 'ko next');
  await page.locator('.ytp-subtitles-button').evaluate(node => node.setAttribute('aria-pressed', 'false'));
  await page.locator('.subtitle-translation').waitFor({ state: 'hidden' });

  await page.goto('https://www.youtube.com/watch?v=watch123');
  const cdp = await context.newCDPSession(page);
  const worlds = [];
  cdp.on('Runtime.executionContextCreated', ({ context }) => worlds.push(context));
  await cdp.send('Runtime.enable');
  const extensionOrigin = `chrome-extension://${new URL(worker.url()).host}`;
  const isolated = worlds.find(world => world.origin === extensionOrigin);
  assert(isolated, 'video must have an extension content world');
  const installTranslator = () => {
    const installed = new Set();
    Object.defineProperty(globalThis, 'Translator', { configurable: true, value: {
      async availability({ sourceLanguage, targetLanguage }) {
        if (targetLanguage !== 'zh-Hant') throw new Error('Wrong target');
        return installed.has(sourceLanguage) ? 'available' : 'downloadable';
      },
      async create({ sourceLanguage, targetLanguage, monitor }) {
        if (targetLanguage !== 'zh-Hant' || !['ja', 'ko'].includes(sourceLanguage)) throw new Error('Wrong model');
        if (monitor) installed.add(sourceLanguage);
        if (!installed.has(sourceLanguage)) throw new Error('Model not downloaded');
        return { translate: async text => `本機繁中 ${sourceLanguage}：${text}`, destroy() {} };
      },
    } });
  };
  const mocked = await cdp.send('Runtime.evaluate', { contextId: isolated.id, expression: `(${installTranslator})()` });
  assert(!mocked.exceptionDetails);
  await popup.reload();
  await popup.locator('#statusText').filter({ hasText: '等待下一句字幕' }).waitFor();
  await loadTrack('watch123', 'ja');
  await expectSubtitle(page, 'ja', '確認');
  await popup.locator('#translationProvider').selectOption('chromelocal');
  for (const [language, name] of [['ja', '日文'], ['ko', '韓文']]) {
    if (language === 'ko') await loadTrack('watch123', 'ko');
    await popup.locator('#localModelStatus').filter({ hasText: `請下載${name} → 繁中模型` }).waitFor();
    await popup.getByRole('button', { name: '下載模型' }).click();
    await expectSubtitle(page, language, '確認', true);
  }
  console.log('PASS Japanese/Korean to Traditional Chinese on Udemy, Apple TV, YouTube and Shorts; English, track changes, lookahead, and per-language Chrome models');
} finally {
  if (context) await context.close();
  await rm(profile, { recursive: true, force: true });
}
