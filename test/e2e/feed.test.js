'use strict';
// Feed shaping: home hide/reorder/mix, search hide, pause reveal, SPA nav.
// If this fails: the content script did not reshape a fixture feed (selectors,
// classify/compose wiring, storage listener, or yt-navigate-finish handling).
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');

let ctx;
let extPage;
let server;

test.before(async () => {
  server = await H.startFixtureServer();
  ctx = await H.launchBrowser();
  const id = await H.extensionId(ctx.browser);
  ctx.id = id;
  extPage = await ctx.browser.newPage();
  await extPage.goto(H.extUrl(id, 'src/popup/popup.html'));
  await H.seedStorage(extPage);
});

test.after(async () => {
  try { if (ctx) await H.closeBrowser(ctx); } catch (e) {}
  try { if (server) await server.close(); } catch (e) {}
});

async function homePage() {
  const page = await ctx.browser.newPage();
  const errors = H.watchErrors(page);
  await page.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded' });
  return { page, errors };
}

function stats() {
  return Array.from(document.querySelectorAll('ytd-rich-item-renderer')).map((el) => ({
    title: (el.querySelector('#video-title-link') || {}).textContent || '',
    hidden: el.style.display === 'none',
  }));
}

test('home hides blocked cards and the visible mix approximates dial weights', async () => {
  // If this fails: hideCard/classify/compose wiring broke (blocked visible)
  // or the weighted mix drifted off the 75/25 dials.
  const { page, errors } = await homePage();
  try {
    await H.poll(page, () => Array.from(document.querySelectorAll('ytd-rich-item-renderer'))
      .filter((el) => el.style.display === 'none').length >= 8,
      { message: '8 blocked cards hidden' });
    const cards = await page.evaluate(stats);
    assert.equal(cards.length, 24);
    for (const c of cards.filter((c) => c.title.includes('e2e-blocked'))) assert.ok(c.hidden, `blocked visible: ${c.title}`);
    const visible = cards.filter((c) => !c.hidden);
    const tech = visible.filter((c) => c.title.includes('e2e-tech')).length;
    const cook = visible.filter((c) => c.title.includes('e2e-cook')).length;
    assert.ok(cook >= 1, `cook bucket starved: ${JSON.stringify(visible.map((v) => v.title))}`);
    const share = tech / visible.length;
    assert.ok(share >= 0.65 && share <= 0.9, `tech share ${share} off 75/25 dials`);
    // Source order is blocked,cook,tech: tech-first visible output proves reorder.
    assert.ok(visible[0].title.includes('e2e-tech'), `first visible not tech: ${visible[0].title}`);
    H.failOnErrors(errors, 'home feed');
  } finally {
    await page.close();
  }
});

test('search hides blocked cards', async () => {
  // If this fails: the search surface (container/card selectors) regressed.
  const page = await ctx.browser.newPage();
  const errors = H.watchErrors(page);
  try {
    await page.goto('https://www.youtube.com/results?search_query=e2e', { waitUntil: 'domcontentloaded' });
    await H.poll(page, () => {
      const els = Array.from(document.querySelectorAll('ytd-video-renderer'));
      return els.length === 5 && els.some((el) => el.style.display === 'none') ? true : false;
    }, { message: 'search blocked card hidden' });
    const cards = await page.evaluate(() => Array.from(document.querySelectorAll('ytd-video-renderer'))
      .map((el) => ({ t: el.textContent, hidden: el.style.display === 'none' })));
    assert.ok(cards.find((c) => c.t.includes('e2e-blocked')).hidden);
    assert.ok(cards.filter((c) => !c.hidden).length === 4);
    H.failOnErrors(errors, 'search');
  } finally {
    await page.close();
  }
});

test('pausing via storage un-hides everything without reload', async () => {
  // If this fails: the storage onChanged listener in content-entry broke.
  const { page, errors } = await homePage();
  try {
    await H.poll(page, () => Array.from(document.querySelectorAll('ytd-rich-item-renderer'))
      .filter((el) => el.style.display === 'none').length >= 8,
      { message: 'blocked hidden before pause' });
    await H.setPaused(extPage, true);
    await H.poll(page, () => Array.from(document.querySelectorAll('ytd-rich-item-renderer'))
      .every((el) => el.style.display !== 'none'),
      { message: 'all cards revealed while paused' });
    await page.screenshot({ path: path.join(H.outDir(), 'home.png') });
    await H.setPaused(extPage, false);
    await H.poll(page, () => Array.from(document.querySelectorAll('ytd-rich-item-renderer'))
      .filter((el) => el.style.display === 'none').length >= 8,
      { message: 'blocked hidden again after unpause' });
    H.failOnErrors(errors, 'pause toggle');
  } finally {
    await page.close();
  }
});

test('SPA yt-navigate-finish to a blocked watch shows the overlay; leaving removes it', async () => {
  // If this fails: handleSpaNavigation / watch-block enforcement regressed.
  const { page, errors } = await homePage();
  try {
    await H.poll(page, () => document.querySelectorAll('ytd-rich-item-renderer').length === 24,
      { message: 'home cards present' });
    await page.evaluate((vid) => {
      const s = document.createElement('script');
      s.id = 'e2e-player';
      s.textContent = 'var ytInitialPlayerResponse = ' + JSON.stringify({
        videoDetails: { videoId: vid, title: 'e2e-blocked forbidden video', shortDescription: 'd', author: 'Blocked Channel', channelId: 'UC1' },
      }) + ';';
      document.head.appendChild(s);
      history.pushState({}, '', '/watch?v=' + vid);
      document.dispatchEvent(new Event('yt-navigate-finish'));
    }, H.BLOCKED_VIDEO_ID);
    await H.poll(page, () => !!document.getElementById('ratio-blocked-overlay'),
      { timeoutMs: 15000, message: 'blocked overlay after SPA nav' });
    const overlayVid = await page.evaluate(() =>
      document.getElementById('ratio-blocked-overlay') &&
      document.getElementById('ratio-blocked-overlay').getAttribute('data-video-id'));
    // The home fixture has no <video> element to pause (pause is covered
    // by the full-reload watch test); here the overlay identity is the signal.
    assert.equal(overlayVid, H.BLOCKED_VIDEO_ID);
    await page.evaluate(() => {
      document.getElementById('e2e-player').remove();
      history.pushState({}, '', '/');
      document.dispatchEvent(new Event('yt-navigate-finish'));
    });
    await H.poll(page, () => !document.getElementById('ratio-blocked-overlay'),
      { message: 'overlay removed after leaving' });
    H.failOnErrors(errors, 'spa navigation');
  } finally {
    await page.close();
  }
});

test('deficit is filled by injected cards without ever reloading the page', async () => {
  // If this fails: a starved dial bucket either never gets targeted cards
  // injected, or the extension reloaded/navigated the page to fetch more.
  const nature = { id: 'e2e-nature', name: 'Nature', color: '#0000ff', weight: 50,
    rules: [{ type: 'keyword', value: 'e2e-nature' }] };
  const tech = { id: 'e2e-tech', name: 'Tech', color: '#ff0000', weight: 50,
    rules: [{ type: 'keyword', value: 'e2e-tech' }] };
  await H.seedStorage(extPage, [tech, nature]);
  const { page, errors } = await homePage();
  try {
    await page.evaluate(() => { window.__ratioNoReloadMarker = true; });
    await H.poll(page, () => Array.from(document.querySelectorAll('[data-ratio-synthetic]'))
      .some((el) => el.textContent.includes('e2e-nature') && el.style.display !== 'none'),
      { timeoutMs: 20000, message: 'nature synthetic card injected and visible' });
    // If this fails: injected home cards are drawn at a card-specific size
    // (e.g. 168px horizontal) instead of matching native grid siblings.
    const widths = await page.evaluate(() => {
      const w = (el) => el.getBoundingClientRect().width;
      const native = Array.from(document.querySelectorAll('ytd-rich-item-renderer')).find((el) => w(el) > 0);
      const synth = document.querySelector('[data-ratio-synthetic]');
      return { native: w(native), synth: w(synth), border: getComputedStyle(synth).borderTopStyle };
    });
    assert.ok(Math.abs(widths.native - widths.synth) <= 2, 'injected width ' + widths.synth + ' vs native ' + widths.native);
    assert.equal(widths.border, 'none');
    // If this fails: injected cards land after the continuation sentinel
    // (appendChild) or reorderCards pushes them back past it.
    const placed = await page.evaluate(() => {
      const cont = document.querySelector('ytd-continuation-item-renderer');
      const synths = Array.from(document.querySelectorAll('[data-ratio-synthetic]'));
      return { count: synths.length, allBefore: synths.every((s) => !!(s.compareDocumentPosition(cont) & Node.DOCUMENT_POSITION_FOLLOWING)), contLast: cont.parentElement.lastElementChild === cont };
    });
    assert.ok(placed.count > 0);
    assert.equal(placed.allBefore, true, 'synthetic card after continuation item');
    assert.equal(placed.contLast, true, 'continuation item is not last in container');
    // Outlast the scroll pipeline (5 passes) and any reload backoff.
    await new Promise((r) => setTimeout(r, 4000));
    const marker = await page.evaluate(() => window.__ratioNoReloadMarker === true);
    assert.equal(marker, true, 'page was reloaded');
    H.failOnErrors(errors, 'deficit injection');
  } finally {
    await page.close();
    await H.seedStorage(extPage);
  }
});
