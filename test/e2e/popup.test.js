'use strict';
// Install defaults + popup panel. NOTE: the popup has no dial and no
// category list (only a profile picker, pause + surface/training toggles);
// dial/weight editing lives on the options page (options.test.js).
// If this fails: service-worker onInstalled, storage, or popup wiring broke.
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');

let ctx;
let id;
let extPage;

test.before(async () => {
  ctx = await H.launchBrowser();
  id = await H.extensionId(ctx.browser);
  extPage = await ctx.browser.newPage();
  await extPage.goto(H.extUrl(id, 'src/popup/popup.html'));
});

test.after(async () => {
  await H.closeBrowser(ctx);
});

test('service worker onInstalled creates a default profile and settings', async () => {
  // If this fails: onInstalled never fired or wrote malformed defaults.
  // onInstalled fires on first run with a fresh profile; poll storage.
  const state = await extPage.evaluate(() => (async () => {
    const { storage } = globalThis.__Ratio.core;
    const deadline = Date.now() + 15000;
    let s = null;
    while (Date.now() < deadline) {
      s = await storage.storageGet('settings');
      if (s) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!s) return { settings: null };
    const ids = await storage.listProfileIds();
    const profile = await storage.storageGet('profile:' + s.activeProfileId);
    return { settings: s, ids, profile };
  })());
  assert.ok(state.settings, 'no settings written by onInstalled');
  assert.ok(state.settings.activeProfileId);
  assert.ok(Array.isArray(state.ids) && state.ids.length >= 1, 'empty profile index');
  assert.equal(state.profile.name, 'Default');
  assert.equal(state.profile.otherWeight, 100);
});

test('popup loads clean, lists the seeded profile, and pause persists', async () => {
  // If this fails: popup render or its storage writes broke.
  await H.seedStorage(extPage);
  const page = await ctx.browser.newPage();
  const errors = H.watchErrors(page);
  try {
    await page.goto(H.extUrl(id, 'src/popup/popup.html'));
    await H.poll(page, () => {
      const el = document.getElementById('popupContent');
      return el && !el.hidden ? true : false;
    }, { message: 'popup content revealed' });
    const mountText = await page.evaluate(() => document.getElementById('profileSelectMount').textContent);
    assert.ok(mountText.includes('E2E'), `profile picker missing seeded profile: ${mountText}`);
    await page.click('#pauseToggle');
    await H.poll(extPage, () => globalThis.__Ratio.core.storage.storageGet('settings')
      .then((s) => s && s.paused === true), { message: 'paused persisted' });
    await page.screenshot({ path: path.join(H.outDir(), 'popup.png') });
    H.failOnErrors(errors, 'popup');
  } finally {
    await page.close();
  }
});
