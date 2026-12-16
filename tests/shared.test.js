import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../extension/shared.js';

const { SITES, siteFromUrl, normalizeSiteSettings, normalizeSettings, normalizeCaption, DEFAULT_SETTINGS } = globalThis.UdemyDual;

test('site settings use separate keys and only match the supported HTTPS domains', () => {
  assert.equal(siteFromUrl('https://udemy.com/course/test'), 'udemy');
  assert.equal(siteFromUrl('https://business.udemy.com/'), 'udemy');
  assert.equal(siteFromUrl('https://www.youtube.com/watch?v=test'), 'youtube');
  assert.equal(siteFromUrl('https://youtube.com/'), 'youtube');
  assert.equal(siteFromUrl('https://tv.apple.com/tw/movie/example'), 'appleTv');
  for (const url of ['https://notyoutube.com/', 'https://www.youtube.com.example.com/', 'https://youtube.com@fake.test/',
    'http://www.youtube.com/', 'https://youtu.be/test', 'https://udemy.com.example.com/', 'https://apple.com/',
    'https://amp-account.tv.apple.com/', 'https://tv.apple.com.example.com/', 'http://tv.apple.com/', undefined]) {
    assert.equal(siteFromUrl(url), null);
  }
  assert.equal(SITES.udemy.settingsKey, 'settings');
  const sites = Object.values(SITES);
  assert.equal(new Set(sites.map(site => site.settingsKey)).size, sites.length);
  assert.equal(new Set(sites.map(site => site.cacheRevisionKey)).size, sites.length);
  assert.equal(normalizeSiteSettings('udemy', { enabled: true, fontSize: 32 }).fontSize, 32);
  for (const site of ['youtube', 'appleTv']) {
    assert.deepEqual(normalizeSiteSettings(site, { enabled: 'true' }), { ...DEFAULT_SETTINGS, enabled: false });
    assert.equal(normalizeSiteSettings(site, { enabled: true }).enabled, true);
  }
});

test('corrupted settings revert to safe defaults and discard unknown properties', () => {
  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeSettings({ enabled: 'false', fontSize: NaN, bottomOffset: Infinity,
    backgroundOpacity: null, displayMode: 'bad', secret: 'discard' }), DEFAULT_SETTINGS);
});

test('saved Google 2 selections fall back to Google without changing other site settings', () => {
  const settings = { enabled: true, translationProvider: 'google2', fontSize: 32 };
  for (const site of Object.keys(SITES)) {
    assert.deepEqual(normalizeSiteSettings(site, settings), normalizeSiteSettings(site, { ...settings, translationProvider: 'google' }));
  }
});

test('subtitle settings enforce visible size and position bounds', () => {
  assert.deepEqual(normalizeSettings({ enabled: false, fontSize: 99, bottomOffset: -10,
    backgroundOpacity: 5, styleVersion: 1, displayMode: 'translated' }), {
    ...DEFAULT_SETTINGS, enabled: false, fontSize: 40, originalFontSize: 40, bottomOffset: 5, backgroundOpacity: 1, displayMode: 'translated',
  });
});

test('Apple TV can move subtitles to the player edge without changing the other sites’ minimum', () => {
  assert.equal(normalizeSiteSettings('appleTv', { bottomOffset: 0 }).bottomOffset, 0);
  assert.equal(normalizeSiteSettings('appleTv', { bottomOffset: -10 }).bottomOffset, 0);
  assert.equal(normalizeSiteSettings('appleTv', { bottomOffset: 50 }).bottomOffset, 45);
  assert.equal(normalizeSiteSettings('appleTv').bottomOffset, DEFAULT_SETTINGS.bottomOffset);
  for (const site of ['udemy', 'youtube']) {
    assert.equal(normalizeSiteSettings(site, { bottomOffset: 0 }).bottomOffset, 5);
  }
});

test('appearance defaults match reference and migrate previous stored settings', () => {
  const migrated = normalizeSettings({ enabled: false, fontSize: 26, backgroundOpacity: 0.78, bottomOffset: 20 });
  assert.equal(migrated.originalFontSize, 26);
  assert.equal(migrated.originalColor, '#ffffff');
  assert.equal(migrated.translatedColor, '#ffe566');
  assert.equal(migrated.backgroundColor, '#000000');
  assert.equal(migrated.backgroundOpacity, 0.5);
  assert.equal(migrated.lineHeight, 1.3);
  assert.equal(migrated.enabled, false);
  assert.equal(migrated.bottomOffset, 20);
  assert.equal(normalizeSettings({ ...migrated, backgroundOpacity: 0.2 }).backgroundOpacity, 0.2);
});

test('appearance inputs reject arbitrary CSS and clamp layout values', () => {
  const result = normalizeSettings({ originalColor: 'red;position:fixed', translatedColor: '#ABCDEF',
    backgroundColor: 'url(https://example.test)', lineHeight: 99, paddingVertical: -5,
    paddingHorizontal: 99, originalFontSize: NaN, textShadow: 'false' });
  assert.equal(result.originalColor, '#ffffff');
  assert.equal(result.translatedColor, '#abcdef');
  assert.equal(result.backgroundColor, '#000000');
  assert.equal(result.lineHeight, 2);
  assert.equal(result.paddingVertical, 0);
  assert.equal(result.paddingHorizontal, 40);
  assert.equal(result.originalFontSize, 24);
  assert.equal(result.textShadow, true);
});

test('captions normalize whitespace without interpreting markup', () => {
  assert.equal(normalizeCaption('  Hello\n  world\u200b!  '), 'Hello world!');
  assert.equal(normalizeCaption('<script>alert(1)</script>'), '<script>alert(1)</script>');
  assert.equal(normalizeCaption(undefined), '');
});
