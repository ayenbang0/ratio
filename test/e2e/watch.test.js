'use strict';
// Watch-page block enforcement: overlay on blocked, none on clean.
// If this fails: extractCurrentVideoInfo / isBlocked / overlay wiring broke.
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

async function watchPage(videoId) {
  const page = await ctx.browser.newPage();
  const errors = H.watchErrors(page);
  await page.goto(`https://www.youtube.com/watch?v=${videoId}`, { waitUntil: 'domcontentloaded' });
  return { page, errors };
}

test('blocked video shows #ratio-blocked-overlay and pauses playback', async () => {
  // If this fails: the watch-page block path (player payload parsing or
  // overlay injection) broke.
  const { page, errors } = await watchPage(H.BLOCKED_VIDEO_ID);
  try {
    await H.poll(page, () => !!document.getElementById('ratio-blocked-overlay'),
      { timeoutMs: 15000, message: 'blocked overlay on watch page' });
    const state = await page.evaluate(() => ({
      videoId: document.getElementById('ratio-blocked-overlay').getAttribute('data-video-id'),
      paused: document.querySelector('video') ? document.querySelector('video').paused : 'no-video',
    }));
    assert.equal(state.videoId, H.BLOCKED_VIDEO_ID);
    assert.equal(state.paused, true);
    H.failOnErrors(errors, 'blocked watch');
  } finally {
    await page.close();
  }
});

test('non-blocked video shows no overlay (sidebar filtering proves the script ran)', async () => {
  // If this fails: either a false-positive block, or the content script
  // never ran on the watch surface.
  const { page, errors } = await watchPage(H.CLEAN_VIDEO_ID);
  try {
    // Positive signal first: the sidebar's blocked card must be hidden,
    // proving bootstrap+recompose ran; only then assert overlay absence.
    await H.poll(page, () => {
      const cards = Array.from(document.querySelectorAll('ytd-compact-video-renderer'));
      return cards.length >= 4 && cards.some((el) => el.style.display === 'none');
    }, { timeoutMs: 15000, message: 'sidebar blocked card hidden' });
    const overlay = await page.evaluate(() => !!document.getElementById('ratio-blocked-overlay'));
    assert.equal(overlay, false);
    H.failOnErrors(errors, 'clean watch');
  } finally {
    await page.close();
  }
});
