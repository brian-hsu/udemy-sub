import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = join(root, 'artifacts');
await mkdir(artifacts, { recursive: true });
const clip = join(artifacts, 'prefetch-test-clip.mp4');
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i',
  'color=c=0x132e25:s=640x360:r=5:d=90', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', clip]);
const videoBytes = await readFile(clip);
const profile = await mkdtemp(join(tmpdir(), 'udemy-prefetch-test-'));
const extension = join(root, 'extension');
const captionURL = 'https://vtt-a.udemycdn.com/test/en.vtt';
const unrelatedURL = 'https://vtt-a.udemycdn.com/test/unrelated.vtt';
const validVtt = `WEBVTT

00:00.000 --> 00:04.000
DOM first sentence

00:05.000 --> 00:08.000
DOM warmed second sentence

00:10.000 --> 00:13.000
DOM warmed third sentence
`;
const unrelatedVtt = `WEBVTT

00:00.000 --> 00:04.000
A different lecture entirely

00:05.000 --> 00:08.000
Unrelated future sentence
`;
const fixture = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Subtitle prefetch fixture</title>
<style>body{margin:30px;background:#f6f5f0}section{width:800px;height:450px;position:relative;background:#132e25}video{width:100%;height:100%}[data-purpose=captions-cue-text]{position:absolute;bottom:20px;color:white;text-align:center;width:100%}</style></head>
<body><section data-purpose="video-player"><video muted playsinline></video><div lang="en" data-purpose="captions-cue-text"></div></section></body></html>`;
const metrics = { simulatedTranslationDelayMs: 2000 };
const pageErrors = [];
let context;
let worker;
let page;
let popup;

async function eventually(check, message, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 35));
  }
  assert.fail(message);
}

async function status() {
  return popup.evaluate(async hostname => {
    const [tab] = await chrome.tabs.query({ url: `https://${hostname}/*` });
    return chrome.tabs.sendMessage(tab.id, { type: 'GET_STATUS' });
  }, new URL(page.url()).hostname);
}

async function setEnabled(enabled) {
  await popup.evaluate(async enabled => {
    const { settings = {} } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, enabled } });
  }, enabled);
  await eventually(async () => (await status()).enabled === enabled, 'Content did not apply enabled setting');
}

async function loadVideo(selector = 'video') {
  await page.evaluate(async selector => {
    const video = document.querySelector(selector);
    video.src = '/prefetch-test-clip.mp4';
    await new Promise((resolve, reject) => {
      video.addEventListener('loadeddata', resolve, { once: true });
      video.addEventListener('error', () => reject(new Error(video.error?.message)), { once: true });
      video.load();
    });
    video.currentTime = 0.1;
    await new Promise(resolve => video.addEventListener('seeked', resolve, { once: true }));
  }, selector);
}

function routeVideo(route) {
  const match = /^bytes=(\d+)-(\d*)/.exec(route.request().headers().range || '');
  if (!match) return route.fulfill({ contentType: 'video/mp4', body: videoBytes, headers: { 'Accept-Ranges': 'bytes' } });
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), videoBytes.length - 1) : videoBytes.length - 1;
  return route.fulfill({ status: 206, contentType: 'video/mp4', body: videoBytes.subarray(start, end + 1),
    headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${videoBytes.length}` } });
}

async function networkStarted(text) {
  return worker.evaluate(text => testCalls.some(call => call.text === text), text);
}

async function translationReady(text) {
  return worker.evaluate(text => testCompleted.some(call => call.text === text), text);
}

async function measureDisplay(text, time, dom = false, selector = 'video') {
  return page.evaluate(({ text, time, dom, selector }) => new Promise((resolve, reject) => {
    const start = performance.now();
    const deadline = setTimeout(() => { observer.disconnect(); reject(new Error('Translation did not appear')); }, 5000);
    const host = document.querySelector('#udemy-dual-subtitles');
    const inspect = () => {
      const translated = host?.shadowRoot?.querySelector('.subtitle-translation');
      if (translated?.textContent === `繁中：${text}` && !host.hidden && !translated.hidden) {
        clearTimeout(deadline);
        observer.disconnect();
        resolve(performance.now() - start);
      }
    };
    const observer = new MutationObserver(inspect);
    observer.observe(host.shadowRoot, { subtree: true, childList: true, characterData: true, attributes: true });
    observer.observe(host, { attributes: true });
    const video = document.querySelector(selector);
    if (dom) video.addEventListener('seeked', () => {
      document.querySelector('[data-purpose="captions-cue-text"]').textContent = text;
      inspect();
    }, { once: true });
    video.currentTime = time;
    inspect();
  }), { text, time, dom, selector });
}

try {
  context = await chromium.launchPersistentContext(profile, {
    headless: true,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-sandbox'],
    ignoreDefaultArgs: ['--disable-extensions'],
    viewport: { width: 1000, height: 700 },
  });
  context.setDefaultTimeout(10000);
  worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extensionId = new URL(worker.url()).hostname;
  await worker.evaluate(({ validVtt, unrelatedVtt }) => {
    globalThis.testCalls = [];
    globalThis.testCompleted = [];
    globalThis.captionLoads = 0;
    globalThis.fetch = async (input, options = {}) => {
      const url = new URL(input);
      if (url.pathname.endsWith('.vtt')) {
        globalThis.captionLoads += 1;
        return new Response(url.pathname.includes('unrelated') ? unrelatedVtt : validVtt, {
          status: 200, headers: { 'content-type': 'text/vtt' },
        });
      }
      if (url.hostname !== 'translate.googleapis.com') throw new Error('Unexpected network destination');
      const text = url.searchParams.get('q');
      globalThis.testCalls.push({ text, at: Date.now() });
      await new Promise(resolve => setTimeout(resolve, 2000));
      if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      globalThis.testCompleted.push({ text, at: Date.now() });
      return Response.json([[[`繁中：${text}`, text]]]);
    };
  }, { validVtt, unrelatedVtt });

  await context.route('https://www.udemy.com/**', async route => {
    if (new URL(route.request().url()).pathname.endsWith('/prefetch-test-clip.mp4')) return routeVideo(route);
    return route.fulfill({ contentType: 'text/html', body: fixture });
  });
  await context.route('https://vtt-a.udemycdn.com/**', route => route.fulfill({
    contentType: 'text/vtt', body: route.request().url().includes('unrelated') ? unrelatedVtt : validVtt,
    headers: { 'Access-Control-Allow-Origin': '*' },
  }));

  page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('https://www.udemy.com/course/prefetch-fixture/learn/lecture/1');
  popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
  await popup.locator('#enabled:not(:disabled)').waitFor();
  await page.bringToFront();
  await loadVideo();
  const coldStart = Date.now();
  await page.evaluate(() => {
    const track = document.querySelector('video').addTextTrack('captions', 'English [Auto]', 'en');
    track.addCue(new VTTCue(0, 4, 'Native cold first sentence'));
    track.addCue(new VTTCue(5, 8, 'Native warmed second sentence'));
    track.addCue(new VTTCue(10, 13, 'Native warmed third sentence'));
    track.addCue(new VTTCue(70, 74, 'Seek cold sentence'));
    track.addCue(new VTTCue(75, 79, 'Seek warmed sentence'));
    track.mode = 'showing';
    globalThis.fixtureTrack = track;
  });
  await page.locator('.subtitle-translation').filter({ hasText: '繁中：Native cold first sentence' }).waitFor({ state: 'visible' });
  metrics.coldCaptionMs = Date.now() - coldStart;
  assert(metrics.coldCaptionMs >= 1900, 'Cold caption must exercise the simulated two-second backend');
  await eventually(() => translationReady('Native warmed second sentence'), 'Upcoming native caption was never prefetched');
  await eventually(async () => (await status()).prefetch?.ready >= 1, 'Native prefetched result was not available to the player');
  assert((await page.evaluate(() => document.querySelector('video').currentTime)) < 1, 'Warmup must occur before playback reaches the next cue');
  await page.waitForTimeout(100);
  metrics.nativeWarmCaptionMs = await measureDisplay('Native warmed second sentence', 5.1);
  assert(metrics.nativeWarmCaptionMs < 150, `Native warm-hit latency was ${metrics.nativeWarmCaptionMs.toFixed(1)}ms`);
  console.log(`PASS native prefetch: cold ${metrics.coldCaptionMs}ms, warm ${metrics.nativeWarmCaptionMs.toFixed(1)}ms with a 2000ms backend`);

  await page.evaluate(() => {
    for (let i = 0; i < 8; i++) fixtureTrack.addCue(new VTTCue(15 + i * 5, 18 + i * 5, `Old queued sentence ${i}`));
  });
  await eventually(() => networkStarted('Old queued sentence 0'), 'Test did not create speculative work before seeking');
  const seekStartedAt = Date.now();
  await page.evaluate(() => { document.querySelector('video').currentTime = 70.1; });
  await eventually(() => networkStarted('Seek cold sentence'), 'Foreground seek caption was blocked by old prefetch work', 1000);
  await page.locator('.subtitle-translation').filter({ hasText: '繁中：Seek cold sentence' }).waitFor({ state: 'visible' });
  await eventually(() => translationReady('Seek warmed sentence'), 'New seek destination was not prefetched');
  await page.waitForTimeout(100);
  const obsoleteStarts = await worker.evaluate(since => testCalls.filter(call => call.text.startsWith('Old queued sentence') && call.at > since).length, seekStartedAt);
  assert(obsoleteStarts <= 1, `${obsoleteStarts} stale speculative requests started after seeking`);
  metrics.seekWarmCaptionMs = await measureDisplay('Seek warmed sentence', 75.1);
  assert(metrics.seekWarmCaptionMs < 150, `Post-seek warm hit was ${metrics.seekWarmCaptionMs.toFixed(1)}ms`);
  console.log(`PASS seek cancels stale queued work and warms the new location (${metrics.seekWarmCaptionMs.toFixed(1)}ms)`);

  await setEnabled(false);
  const callsWhenDisabled = await worker.evaluate(() => testCalls.length);
  await page.waitForTimeout(2300);
  assert.equal(await worker.evaluate(() => testCalls.length), callsWhenDisabled);
  console.log('PASS disabling prevents new speculative network requests');

  await page.goto('https://www.udemy.com/course/prefetch-fixture/learn/lecture/2');
  await loadVideo();
  await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' }));
  await setEnabled(true);
  await page.locator('[data-purpose="captions-cue-text"]').evaluate(node => { node.textContent = 'DOM first sentence'; });
  await page.evaluate(async url => { await (await fetch(url)).text(); }, unrelatedURL);
  await eventually(() => worker.evaluate(() => captionLoads > 0), 'The unrelated candidate was not inspected');
  await page.waitForTimeout(500);
  assert.equal((await status()).prefetch?.available, false, 'Unrelated lecture timeline must not enable prefetch');
  assert.equal(await networkStarted('Unrelated future sentence'), false);
  console.log('PASS unrelated WebVTT is rejected before speculative translation');

  await page.evaluate(async url => { await (await fetch(url)).text(); }, captionURL);
  await eventually(async () => (await status()).prefetch?.mode === 'vtt', 'Matching WebVTT was not adopted');
  await eventually(() => translationReady('DOM warmed second sentence'), 'Matching WebVTT did not prefetch the upcoming caption');
  await eventually(async () => (await status()).prefetch?.ready >= 1, 'DOM prefetch result not returned to content');
  await page.waitForTimeout(100);
  metrics.domWarmCaptionMs = await measureDisplay('DOM warmed second sentence', 5.1, true);
  assert(metrics.domWarmCaptionMs < 350, `DOM warm-hit latency was ${metrics.domWarmCaptionMs.toFixed(1)}ms`);
  console.log(`PASS passive WebVTT discovery and DOM warm-hit (${metrics.domWarmCaptionMs.toFixed(1)}ms)`);

  await eventually(() => translationReady('DOM warmed third sentence'), 'Third DOM caption was not prefetched');
  await page.waitForTimeout(100);
  const domOnly = await page.evaluate(async () => {
    const video = document.querySelector('video');
    const cue = document.querySelector('[data-purpose="captions-cue-text"]');
    const host = document.querySelector('#udemy-dual-subtitles');
    const mediaEvents = [];
    const recordEvent = event => mediaEvents.push(event.type);
    const eventTypes = ['timeupdate', 'seeking', 'seeked', 'loadedmetadata', 'play', 'pause'];
    eventTypes.forEach(type => video.addEventListener(type, recordEvent));
    const latencies = [];
    try {
      for (const [index, delay] of [37, 83, 41, 67, 29, 101].entries()) {
        await new Promise(resolve => setTimeout(resolve, delay));
        const text = index % 2 === 0 ? 'DOM warmed third sentence' : 'DOM warmed second sentence';
        latencies.push(await new Promise((resolve, reject) => {
          const start = performance.now();
          const observer = new MutationObserver(() => {
            const original = host.shadowRoot.querySelector('.subtitle-original');
            const translated = host.shadowRoot.querySelector('.subtitle-translation');
            if (original?.textContent === text && translated?.textContent === `繁中：${text}`
              && !host.hidden && !translated.hidden) {
              clearTimeout(deadline);
              observer.disconnect();
              resolve(performance.now() - start);
            }
          });
          const deadline = setTimeout(() => {
            observer.disconnect();
            reject(new Error('DOM-only subtitle change was not rendered'));
          }, 1000);
          observer.observe(host.shadowRoot, { subtree: true, childList: true, characterData: true, attributes: true });
          observer.observe(host, { attributes: true });
          cue.textContent = text;
        }));
      }
    } finally {
      eventTypes.forEach(type => video.removeEventListener(type, recordEvent));
    }
    return { latencies, mediaEvents };
  });
  metrics.domTextOnlyCaptionMs = domOnly.latencies;
  assert.deepEqual(domOnly.mediaEvents, [], 'DOM observer test must not receive media events');
  assert(domOnly.latencies.every(ms => ms < 100),
    `DOM-only updates must avoid the 250ms polling interval: ${domOnly.latencies.map(ms => ms.toFixed(1)).join(', ')}ms`);
  console.log(`PASS six DOM-only warmed caption changes without media events (${domOnly.latencies.map(ms => ms.toFixed(1)).join(', ')}ms)`);

  const youtubeFixture = `<!doctype html><html lang="en"><div id="movie_player" class="html5-video-player">
    <video width="640" height="360" muted></video>
    <button class="ytp-subtitles-button" aria-pressed="true">CC</button>
    <div class="caption-window" lang="en"><span class="ytp-caption-segment"></span></div>
  </div>`;
  const youtubeEvents = [
    { tStartMs: 0, dDurationMs: 3500, segs: [{ utf8: 'YouTube first caption' }] },
    { tStartMs: 6000, dDurationMs: 4000, segs: [{ utf8: 'YouTube warmed' }, { utf8: ' caption' }] },
    { tStartMs: 12000, dDurationMs: 2000, segs: [{ utf8: 'YouTube third caption' }] },
  ];
  const shortsFixture = `<!doctype html><html lang="en">
    <ytd-reel-video-renderer video-id="first-short">
      <div id="shorts-player" class="html5-video-player"><video width="220" height="375" muted></video>
        <button class="ytp-subtitles-button" aria-pressed="true">CC</button>
        <div class="caption-window" lang="en"><span class="ytp-caption-segment">Shorts first caption</span></div>
      </div>
    </ytd-reel-video-renderer>
    <ytd-reel-video-renderer id="next-reel" video-id="next-short">
      <div id="next-player" class="html5-video-player"><video width="640" height="360" muted></video>
        <button class="ytp-subtitles-button" aria-pressed="true">CC</button>
        <div class="caption-window" lang="en"><span class="ytp-caption-segment">Inactive Shorts cue</span></div>
      </div>
    </ytd-reel-video-renderer>`;
  const shortsEvents = [
    { tStartMs: 0, dDurationMs: 3500, segs: [{ utf8: 'Shorts first caption' }] },
    { tStartMs: 6000, dDurationMs: 4000, segs: [{ utf8: 'Shorts recovered caption' }] },
  ];
  const nextShortVtt = 'WEBVTT\n\n00:00.000 --> 00:03.500\nNext Shorts first caption\n\n00:06.000 --> 00:10.000\nNext Shorts prepared caption\n';
  let captionRequests = 0;
  let shortsReloads = 0;
  await context.route('https://www.youtube.com/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/prefetch-test-clip.mp4') return routeVideo(route);
    if (url.pathname === '/api/timedtext') {
      if (url.searchParams.get('v') === 'first-short') {
        if (url.searchParams.has('reload')) {
          shortsReloads += 1;
          return route.fulfill({ json: { events: shortsEvents } });
        }
        return route.fulfill({ contentType: 'application/json', body: '' });
      }
      if (url.searchParams.get('v') === 'next-short') {
        return route.fulfill({ contentType: 'text/vtt', body: nextShortVtt });
      }
      captionRequests += 1;
      if (url.searchParams.get('name') === 'Alternate') {
        return route.fulfill({ contentType: 'text/xml', body: '<timedtext><body><p t="6000" d="4000">English XHR caption</p></body></timedtext>' });
      }
      return route.fulfill({ json: { events: youtubeEvents } });
    }
    return route.fulfill({ contentType: 'text/html', body: url.pathname.startsWith('/shorts/') ? shortsFixture : youtubeFixture });
  });
  await popup.evaluate(() => chrome.storage.local.set({ youtubeSettings: { enabled: true } }));
  await page.goto('https://www.youtube.com/watch?v=prefetch-video');
  await loadVideo();
  await eventually(async () => (await status()).enabled, 'YouTube site settings did not load');
  await page.evaluate(async () => { await (await fetch('/api/timedtext?v=other-video&lang=en&fmt=json3')).json(); });
  assert.equal((await status()).prefetch.available, false, 'A request for another video cannot enable prefetch');
  const firstCaptionResponse = await page.evaluate(async () => (await fetch('/api/timedtext?v=prefetch-video&lang=en&fmt=json3')).json());
  assert.deepEqual(firstCaptionResponse.events, youtubeEvents);
  await eventually(async () => (await status()).prefetch.mode === 'youtube', 'YouTube fetch capture did not create a timeline');
  await eventually(() => translationReady('YouTube warmed caption'), 'YouTube cue did not translate before it appeared');
  await eventually(async () => (await status()).prefetch.ready >= 1, 'YouTube warm result did not reach the page');
  metrics.youtubeWarmCaptionMs = await measureDisplay('YouTube warmed caption', 6.1);
  assert(metrics.youtubeWarmCaptionMs < 150, `YouTube warm-hit latency was ${metrics.youtubeWarmCaptionMs.toFixed(1)}ms`);
  assert.equal(captionRequests, 2, 'Observing captions must not download them again');
  assert.equal(await page.locator('.ytp-caption-segment').textContent(), '', 'YouTube warm hit must work before any DOM caption');

  await page.evaluate(() => new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('GET', '/api/timedtext?v=prefetch-video&lang=en&name=Alternate&fmt=srv3');
    request.onload = resolve;
    request.onerror = reject;
    request.send();
  }));
  await page.locator('.subtitle-translation').filter({ hasText: '繁中：English XHR caption' }).waitFor({ state: 'visible' });
  const subtitle = page.locator('.subtitle-translation');
  await page.evaluate(async () => { await (await fetch('/api/timedtext?v=prefetch-video&lang=es&fmt=json3')).json(); });
  await subtitle.waitFor({ state: 'hidden' });
  assert.equal((await status()).prefetch.available, false, 'Changing to another language must invalidate the English timeline');
  await page.evaluate(async () => { await (await fetch('/api/timedtext?v=prefetch-video&lang=en&fmt=json3')).json(); });
  await subtitle.filter({ hasText: '繁中：YouTube warmed caption' }).waitFor({ state: 'visible' });
  await page.evaluate(() => history.pushState({}, '', '/watch?v=other-video'));
  await subtitle.waitFor({ state: 'hidden' });
  assert.equal((await status()).prefetch.available, false, 'The prior video timeline must be discarded on navigation');
  console.log(`PASS YouTube fetch and XHR timelines, prepared caption in ${metrics.youtubeWarmCaptionMs.toFixed(1)}ms, track and video isolation`);

  await page.goto('https://www.youtube.com/shorts/first-short');
  await page.evaluate(() => {
    const player = document.querySelector('#shorts-player');
    player.getVideoData = () => ({ video_id: 'first-short' });
    player.isSubtitlesOn = () => true;
    player.getOption = () => ({ languageCode: 'en', kind: 'asr' });
    player.setOption = (module, option, value) => {
      if (module === 'captions' && option === 'reload' && value === true) {
        void fetch('/api/timedtext?v=first-short&lang=en&kind=asr&fmt=json3&reload=1');
      }
    };
  });
  await loadVideo('#shorts-player video');
  await eventually(async () => (await status()).enabled, 'Shorts site settings did not load');
  await page.evaluate(() => fetch('/api/timedtext?v=first-short&lang=en&kind=asr&fmt=json3'));
  await eventually(async () => (await status()).prefetch.mode === 'youtube', 'Shorts player did not recover the missing timeline');
  await eventually(() => translationReady('Shorts recovered caption'), 'Shorts did not prepare the next caption');
  await eventually(async () => (await status()).prefetch.ready >= 1, 'Shorts warm result did not reach the page');
  metrics.shortsWarmCaptionMs = await measureDisplay('Shorts recovered caption', 6.1, false, '#shorts-player video');
  assert(metrics.shortsWarmCaptionMs < 150, `Shorts warm-hit latency was ${metrics.shortsWarmCaptionMs.toFixed(1)}ms`);
  assert.equal(shortsReloads, 1, 'The active player should reload captions once');
  assert.equal(await networkStarted('Inactive Shorts cue'), false, 'The larger inactive player must never drive translation');

  await page.evaluate(() => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Next Shorts capture did not arrive')), 5000);
    const receive = event => {
      if (event.data?.type === 'captions' && event.data.videoId === 'next-short') {
        clearTimeout(timeout);
        window.removeEventListener('message', receive);
        resolve();
      }
    };
    window.addEventListener('message', receive);
    void fetch('/api/timedtext?v=next-short&lang=en&fmt=vtt');
  }));
  assert.equal(await networkStarted('Next Shorts first caption'), false, 'Inactive timelines must not send text for translation');
  await page.evaluate(() => {
    history.pushState({}, '', '/shorts/next-short');
    document.dispatchEvent(new Event('yt-navigate-finish'));
  });
  await subtitle.waitFor({ state: 'hidden' });
  await loadVideo('#next-player video');
  await page.locator('#next-reel').evaluate(reel => reel.setAttribute('is-active', ''));
  await eventually(async () => (await status()).prefetch.mode === 'youtube', 'Preloaded timeline was lost during Shorts navigation');
  await eventually(() => translationReady('Next Shorts prepared caption'), 'Next Shorts timeline did not prepare captions');
  await eventually(async () => (await status()).prefetch.ready >= 1, 'Next Shorts warm result did not reach the page');
  metrics.shortsAfterSwipeWarmCaptionMs = await measureDisplay('Next Shorts prepared caption', 6.1, false, '#next-player video');
  assert(metrics.shortsAfterSwipeWarmCaptionMs < 150, `Next Shorts warm-hit latency was ${metrics.shortsAfterSwipeWarmCaptionMs.toFixed(1)}ms`);
  console.log(`PASS Shorts active player, native reload and pre-navigation timeline (${metrics.shortsWarmCaptionMs.toFixed(1)}ms / ${metrics.shortsAfterSwipeWarmCaptionMs.toFixed(1)}ms)`);

  await page.evaluate(() => {
    const reel = document.querySelector('#next-reel');
    reel.setAttribute('video-id', 'rolling-short');
    reel.querySelector('.ytp-caption-segment').textContent = '';
    history.pushState({}, '', '/shorts/rolling-short');
    document.dispatchEvent(new Event('yt-navigate-finish'));
  });
  await eventually(async () => (await status()).prefetch.available === false, 'Rolling-caption fixture must fall back to the DOM');
  const rollingTexts = ['Shorts rolling', 'Shorts rolling words', 'Shorts rolling words have settled'];
  await page.evaluate(async texts => {
    const caption = document.querySelector('#next-player .ytp-caption-segment');
    for (const text of texts) {
      caption.textContent = text;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
  }, rollingTexts);
  await subtitle.filter({ hasText: `繁中：${rollingTexts.at(-1)}` }).waitFor({ state: 'visible' });
  for (const fragment of rollingTexts.slice(0, -1)) assert.equal(await networkStarted(fragment), false);
  console.log('PASS Shorts DOM fallback sends the settled caption instead of queuing every rolling word');

  assert.deepEqual(pageErrors, []);
  await writeFile(join(artifacts, 'prefetch-metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`);
  console.log('PASS no uncaught page errors; latency measurements saved in artifacts/prefetch-metrics.json');
} catch (error) {
  if (page && popup) {
    console.error('Prefetch diagnostics:', await status().catch(() => null));
    console.error('Translation request texts:', await worker.evaluate(() => testCalls).catch(() => []));
    await page.screenshot({ path: join(artifacts, 'prefetch-failure.png') }).catch(() => {});
  }
  throw error;
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
