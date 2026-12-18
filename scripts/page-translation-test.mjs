import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const profile = await mkdtemp(join(tmpdir(), 'udemy-page-translation-test-'));
const marker = '[data-udemy-dual-page-translation]';
const hoverMarker = '[data-udemy-dual-hover-translation]';
const lecture = 'https://www.udemy.com/course/example/learn/lecture/1';
let context;

try {
  context = await chromium.launchPersistentContext(profile, {
    headless: true,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-sandbox'],
    ignoreDefaultArgs: ['--disable-extensions'],
    viewport: { width: 1000, height: 700 },
  });
  context.setDefaultTimeout(12000);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const command = await worker.evaluate(async () => (await chrome.commands.getAll()).find(item => item.name === 'toggle-page-translation'));
  assert.equal(command.shortcut, 'Alt+Q');
  await worker.evaluate(() => {
    globalThis.translationRequests = [];
    globalThis.translationBatches = [];
    globalThis.abortedBatches = [];
    globalThis.fetch = async (input, { signal }) => {
      const url = new URL(input);
      if (url.origin !== 'https://translate.googleapis.com' || url.searchParams.get('sl') !== 'auto'
        || url.searchParams.get('tl') !== 'zh-TW') throw new Error('Unexpected translation request');
      const texts = url.searchParams.getAll('q');
      const isBatch = url.pathname === '/translate_a/t';
      translationRequests.push(...texts);
      if (isBatch) translationBatches.push(texts);
      if (texts.some(text => text.startsWith('A deliberately slow '))) {
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 700);
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            abortedBatches.push(...texts);
            resolve();
          }, { once: true });
        });
      }
      return Response.json(isBatch ? texts.map(text => [`譯文：${text}`, 'en']) : [[[`譯文：${texts[0]}`, texts[0]]]]);
    };
  });

  const longText = 'A longer paragraph contains several sentences. '.repeat(25).trim();
  await context.route('https://www.udemy.com/**', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><style>
      p { margin: 0; font: 16px/20px sans-serif; }
      p, a span { color: rgb(30, 40, 50) !important; background: white !important; }
      #below { margin-top: 1000px; }
      #outline { position: fixed; right: 0; top: 0; }
    </style><main>
      <h1 id="title">Reading a course outline</h1>
      <p id="lead">Read the <a href="/example">full paragraph</a> below.</p>
      <p id="traditional" lang="zh-Hant">這是繁體中文。</p>
      <p id="simplified">这是一个简体中文示例。</p>
      <p hidden>Hidden content</p>
      <p translate="no">Opted out content</p>
      <div contenteditable><p>Editable content</p></div>
      <div><span contenteditable>Nested editable content</span></div>
      ${Array.from({ length: 9 }, (_, i) => `<p>Lesson paragraph ${i + 1}.</p>`).join('')}
      <div class="well-module--container--9Y7tq"><span class="well-module--text--pTRTZ">A live subtitle below the video.</span></div>
      <div id="below">An offscreen paragraph rendered as a div.</div>
      <p id="long">${longText}</p>
    </main><aside><nav><h2 id="outline">Course contents</h2><ul>
      <li><a id="outlineLink" href="/lesson-2">Preparing for a meeting</a></li>
      <li><button id="outlineButton" style="display:flex" aria-expanded="false"><span>Beginning a meeting</span></button></li>
      <li id="dynamicItem" hidden><div>Confirm the agenda.</div></li>
    </ul></nav></aside></html>`,
  }));

  const page = context.pages()[0] || await context.newPage();
  await page.goto(lecture);
  const translations = page.locator(marker);
  const tooltip = page.locator(hoverMarker);
  const requests = () => worker.evaluate(() => translationRequests);
  assert.equal(await translations.count(), 0);
  assert.deepEqual(await requests(), []);

  // Chromium dispatches this trusted key to the page, exercising the Udemy fallback.
  await page.keyboard.press('Alt+q');
  await translations.nth(16).waitFor();
  assert.equal(await translations.count(), 17);
  assert.equal(await page.locator(`#title + ${marker}`).textContent(), '譯文：Reading a course outline');
  assert.equal(await page.locator(`#lead + ${marker}`).textContent(), '譯文：Read the full paragraph below.');
  assert.equal(await page.locator('#lead a').textContent(), 'full paragraph');
  assert.equal(await page.locator(`#traditional + ${marker}`).count(), 0);
  assert.equal(await page.locator(`#below ${marker}`).textContent(), '譯文：An offscreen paragraph rendered as a div.');
  assert.equal(await page.locator(`#outlineLink ${marker}`).textContent(), '譯文：Preparing for a meeting');
  const colors = element => {
    const { color, backgroundColor } = getComputedStyle(element);
    return [color, backgroundColor];
  };
  const translationColors = ['rgb(255, 229, 102)', 'rgba(0, 0, 0, 0.9)'];
  assert.deepEqual(await page.locator('#lead').evaluate(colors), ['rgb(30, 40, 50)', 'rgb(255, 255, 255)']);
  for (const selector of [`#lead + ${marker}`, `#outlineLink ${marker}`]) {
    assert.deepEqual(await page.locator(selector).evaluate(colors), translationColors);
  }
  assert.equal(await page.locator(`#lead + ${marker}`).evaluate(output =>
    output.getBoundingClientRect().top - output.previousElementSibling.getBoundingClientRect().bottom), 20);
  const initial = await requests();
  const batches = await worker.evaluate(() => translationBatches);
  assert.equal(batches[0].length, 12);
  assert(initial.indexOf('Course contents') < initial.indexOf('An offscreen paragraph rendered as a div.'));
  assert(!batches[0].includes('An offscreen paragraph rendered as a div.'));
  assert(initial.every(text => text.length <= 900 && !text.includes('譯文：')));
  const longRequests = initial.filter(text => text.includes('paragraph contains several sentences.'));
  assert.equal(longRequests.length, 2);
  assert.equal(longRequests.join(' '), longText);
  assert(!initial.some(text => /hidden|opted out|editable|繁體中文|live subtitle/i.test(text)));
  console.log('PASS Alt+Q fallback turns on translation of headings, paragraphs, list labels and offscreen content');

  await page.locator('#dynamicItem').evaluate(item => { item.hidden = false; });
  await page.locator(`#dynamicItem ${marker}`).waitFor();
  assert.equal(await translations.count(), 18);
  await page.locator('#outlineButton span').first().evaluate(label => { label.firstChild.data = 'Ending a meeting'; });
  await page.locator(`#outlineButton ${marker}`).filter({ hasText: '譯文：Ending a meeting' }).waitFor();
  assert.equal(await page.locator(`#outlineButton ${marker}`).count(), 1);
  assert.deepEqual((await requests()).slice(initial.length), ['Confirm the agenda.', 'Ending a meeting']);
  await page.evaluate(() => {
    history.pushState({}, '', '/course/example/learn/lecture/2');
    document.body.innerHTML = '<main><h1>Next lesson</h1><p>Prepare the agenda.</p></main>';
  });
  await translations.filter({ hasText: '譯文：Prepare the agenda.' }).waitFor();
  assert.equal(await translations.count(), 2);
  console.log('PASS new and changed text is translated once and the switch stays on during Udemy navigation');

  await page.keyboard.press('Alt+q');
  assert.equal(await translations.count(), 0);
  await page.locator('main').evaluate(main => {
    main.innerHTML = '<p>A deliberately slow paragraph.</p>'
      + Array.from({ length: 11 }, (_, index) => `<p>Also in the first batch ${index}.</p>`).join('')
      + '<p>Never request this after switching off.</p>';
  });
  await page.keyboard.press('Alt+q');
  for (let attempt = 0; attempt < 50 && !(await requests()).includes('A deliberately slow paragraph.'); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert((await requests()).includes('A deliberately slow paragraph.'));
  await page.keyboard.press('Alt+q');
  await new Promise(resolve => setTimeout(resolve, 750));
  assert.equal(await translations.count(), 0);
  assert(!(await requests()).includes('Never request this after switching off.'));
  assert((await worker.evaluate(() => abortedBatches)).includes('A deliberately slow paragraph.'));
  console.log('PASS Alt+Q turns translation off and discards an in-flight response');

  await page.locator('main').evaluate(main => {
    main.innerHTML = '<p>Text on a tab left open during an update.</p><p data-udemy-dual-page-translation>舊版譯文</p>';
  });
  const beforeCleanup = await requests();
  await page.keyboard.press('Alt+q');
  assert.equal(await translations.count(), 0);
  assert.deepEqual(await requests(), beforeCleanup);
  await page.keyboard.press('Alt+q');
  await translations.filter({ hasText: '譯文：Text on a tab left open during an update.' }).waitFor();
  assert.equal(await translations.count(), 1);
  await page.keyboard.press('Alt+q');
  console.log('PASS Alt+Q clears translations left by the previous extension instance and can start again');

  await page.locator('main').evaluate(main => {
    main.innerHTML = `<p><span id="first">A standalone</span> <em>inline phrase.</em></p>
      <p><button id="second">Second target</button></p>
      <p><span id="slow">A deliberately slow hover.</span></p>
      <p><span id="optOut" translate="no">An opted out target.</span></p>`;
  });
  const moveToText = async id => {
    const box = await page.locator(id).boundingBox();
    const point = { x: Math.ceil(box.x) + 8, y: Math.round(box.y + box.height / 2) };
    await page.mouse.move(point.x, point.y);
    return point;
  };
  await moveToText('#first');
  await new Promise(resolve => setTimeout(resolve, 200));
  assert(!(await requests()).includes('A standalone inline phrase.'));
  await page.keyboard.down('Control');
  await moveToText('#optOut');
  await new Promise(resolve => setTimeout(resolve, 200));
  const point = await moveToText('#first');
  await tooltip.filter({ hasText: '譯文：A standalone inline phrase.' }).waitFor();
  assert.deepEqual(await tooltip.evaluate(colors), translationColors);
  const { y } = await tooltip.boundingBox();
  assert.equal(y, point.y + 16);
  assert.equal(await translations.count(), 0);
  await page.keyboard.up('Control');
  await tooltip.waitFor({ state: 'detached' });
  assert.equal((await requests()).filter(text => text === 'A standalone inline phrase.').length, 1);
  assert(!(await requests()).includes('An opted out target.'));

  await page.keyboard.down('Control');
  await moveToText('#slow');
  for (let attempt = 0; attempt < 50 && !(await requests()).includes('A deliberately slow hover.'); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert((await requests()).includes('A deliberately slow hover.'));
  await moveToText('#second');
  await tooltip.filter({ hasText: '譯文：Second target' }).waitFor();
  await page.mouse.move(700, 120);
  await tooltip.waitFor({ state: 'detached' });
  await page.keyboard.up('Control');
  await new Promise(resolve => setTimeout(resolve, 750));
  assert.equal(await tooltip.count(), 0);
  console.log('PASS Ctrl translates hovered text below the pointer, ignores opted-out text and discards stale results');

  await page.locator('main').evaluate(main => {
    main.innerHTML = `<article><h3 id="firstCourse"><a href="/course/first/">Building reliable agents</a></h3></article>
      <article><h3 id="secondCourse"><a href="/course/second/">Designing useful workflows</a></h3></article>`;
    const toolbar = document.createElement('div');
    toolbar.className = 'uct-toolbar';
    toolbar.innerHTML = '<button>Open course comparison</button>';
    main.append(toolbar);
    window.addCourseInfo = id => {
      const heading = document.getElementById(id);
      const info = document.createElement('div');
      info.className = 'uct-card-info';
      info.innerHTML = '<span>距今 17 天</span><span class="uct-badge">sub:auto</span><button>Compare course</button>';
      // udemy-tool keeps its info row immediately after the course heading.
      const placeInfo = () => {
        if (info.previousElementSibling !== heading) heading.after(info);
      };
      new MutationObserver(placeInfo).observe(heading.parentElement, { childList: true });
      placeInfo();
    };
    window.addCourseInfo('firstCourse');
  });
  const beforeCards = (await requests()).length;
  await page.keyboard.press('Alt+q');
  const firstCourseTranslation = page.locator(`#firstCourse + .uct-card-info + ${marker}`);
  const secondCourseTranslation = await page.locator(`#secondCourse + ${marker}`).elementHandle();
  await firstCourseTranslation.waitFor({ timeout: 2000 });
  const firstCourseOutput = await firstCourseTranslation.elementHandle();
  await page.evaluate(() => window.addCourseInfo('secondCourse'));
  await page.locator('#firstCourse + .uct-card-info .uct-badge').evaluate(badge => { badge.textContent = 'sub:cc'; });
  await new Promise(resolve => setTimeout(resolve, 450));
  for (const [current, original, expected] of [
    [firstCourseTranslation, firstCourseOutput, '譯文：Building reliable agents'],
    [page.locator(`#secondCourse + .uct-card-info + ${marker}`), secondCourseTranslation, '譯文：Designing useful workflows'],
  ]) {
    assert.equal(await current.evaluate((output, original) => output === original, original), true);
    assert.equal(await current.textContent(), expected);
  }
  assert.equal(await translations.count(), 2);
  assert.deepEqual((await requests()).slice(beforeCards), ['Building reliable agents', 'Designing useful workflows']);
  await page.keyboard.press('Alt+q');
  assert.equal(await translations.count(), 0);
  assert.equal(await page.locator('.uct-card-info button').count(), 2);
  console.log('PASS course title translations stay after udemy-tool rows without translating or moving the controls');

  const popup = await context.newPage();
  await page.bringToFront();
  await popup.goto(`chrome-extension://${new URL(worker.url()).hostname}/popup/popup.html`);
  const hoverSwitch = popup.getByRole('switch', { name: 'Ctrl 懸停翻譯' });
  const pageSwitch = popup.getByRole('switch', { name: /^翻譯網頁/ });
  const pageFontSize = popup.getByRole('slider', { name: '整頁譯文字體大小' });
  const fontSize = element => getComputedStyle(element).fontSize;
  await popup.locator('#pageTranslation:enabled').waitFor();
  await popup.getByRole('button', { name: '設定翻譯快捷鍵' }).waitFor();
  assert.equal(await hoverSwitch.isChecked(), true);
  assert.equal(await pageSwitch.isChecked(), false);
  assert.equal(await pageFontSize.isEnabled(), true);
  assert.equal(await pageFontSize.inputValue(), '16');

  await hoverSwitch.uncheck();
  await popup.locator('#hoverTranslation:enabled').waitFor();
  await page.locator('main').evaluate(main => {
    main.innerHTML = '<p><span id="switchTarget">Independent translation settings</span></p>';
  });
  await page.keyboard.down('Control');
  await moveToText('#switchTarget');
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(await tooltip.count(), 0);
  assert(!(await requests()).includes('Independent translation settings'));
  await page.keyboard.up('Control');

  await pageSwitch.check();
  const pageOutput = translations.filter({ hasText: '譯文：Independent translation settings' });
  await pageOutput.waitFor();
  assert.equal(await pageOutput.evaluate(fontSize), '16px');
  const initialHeight = (await pageOutput.boundingBox()).height;
  const beforeResize = await requests();
  for (const [key, size] of [['Home', 12], ['End', 32]]) {
    await pageFontSize.press(key);
    await page.waitForFunction(([selector, size]) =>
      getComputedStyle(document.querySelector(selector)).fontSize === `${size}px`, [marker, size]);
    assert.equal(await popup.locator('output[for="pageTranslationFontSize"]').textContent(), `${size} px`);
  }
  assert((await pageOutput.boundingBox()).height > initialHeight);
  assert.equal(await page.locator('#switchTarget').evaluate(fontSize), '16px');
  assert.equal(await popup.locator('#fontSize').inputValue(), '24');
  assert.deepEqual(await requests(), beforeResize);
  assert.equal(await hoverSwitch.isChecked(), false);
  await hoverSwitch.check();
  await popup.locator('#hoverTranslation:enabled').waitFor();
  assert.equal(await pageSwitch.isChecked(), true);
  await pageSwitch.uncheck();
  await translations.waitFor({ state: 'detached' });
  assert.equal(await hoverSwitch.isChecked(), true);
  await page.keyboard.down('Control');
  await page.mouse.move(700, 120);
  await moveToText('#switchTarget');
  await tooltip.filter({ hasText: '譯文：Independent translation settings' }).waitFor();
  assert.equal(await tooltip.evaluate(fontSize), '14px');
  await page.keyboard.up('Control');

  await hoverSwitch.uncheck();
  await popup.locator('#hoverTranslation:enabled').waitFor();
  await page.reload();
  await popup.reload();
  await popup.locator('#hoverTranslation:enabled').waitFor();
  assert.equal(await hoverSwitch.isChecked(), false);
  await page.keyboard.down('Control');
  await moveToText('#title');
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(await tooltip.count(), 0);
  await page.keyboard.up('Control');
  console.log('PASS popup switches control the two translation modes independently and preserve the Ctrl preference after reload');
  assert.equal(await pageFontSize.inputValue(), '32');
  await pageSwitch.check();
  const reloadedOutput = page.locator(`#title + ${marker}`);
  await reloadedOutput.waitFor();
  assert.equal(await reloadedOutput.evaluate(fontSize), '32px');
  console.log('PASS the full-page slider resizes existing translations without retranslating, leaves other text alone, and persists after reload');
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
