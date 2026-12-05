'use strict';
// Options page: loads clean, dial change + add category/rule + save persist
// and survive reload, settings toggles persist immediately.
// If this fails: options editor, dial rebalancing, or save/sanitize broke.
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
  await extPage.goto(H.extUrl(id, 'src/options/options.html'));
  await H.seedStorage(extPage);
});

test.after(async () => {
  await H.closeBrowser(ctx);
});

test('options edits persist and survive reload', async () => {
  const page = await ctx.browser.newPage();
  const errors = H.watchErrors(page);
  try {
    await page.goto(H.extUrl(id, 'src/options/options.html'));
    await H.poll(page, () => document.querySelectorAll('#categoriesList > *').length === 2,
      { message: '2 seeded categories rendered' });

    // Dial: keyboard End sets the first category weight to 100.
    await H.poll(page, () => document.querySelectorAll('#categoriesList [role="slider"]').length >= 2,
      { message: 'dials rendered' });
    const before = await page.evaluate(() => document.querySelector('#categoriesList [role="slider"]')
      .getAttribute('aria-valuenow'));
    assert.equal(before, '75');
    const dial = await page.$('#categoriesList [role="slider"]');
    await dial.click();
    await page.keyboard.press('End');
    await H.poll(page, () => document.querySelector('#categoriesList [role="slider"]')
      .getAttribute('aria-valuenow') === '100', { message: 'dial set to 100' });

    // Add a category, name it, add a rule to it.
    await page.click('#addCategoryBtn');
    await H.poll(page, () => document.querySelectorAll('#categoriesList > *').length === 3,
      { message: '3rd category row added' });
    const rows = await page.$$('#categoriesList > *');
    const newRow = rows[rows.length - 1];
    const nameInput = await newRow.$('input[aria-label="Category name"]');
    await nameInput.click({ clickCount: 3 });
    await nameInput.type('E2E Extra');
    const collapsed = await newRow.$('button[aria-expanded="false"]');
    if (collapsed) await collapsed.click();
    const addRuleBtns = await newRow.$$('button');
    let clicked = false;
    for (const b of addRuleBtns) {
      const t = await page.evaluate((el) => el.textContent, b);
      if (t.includes('Add Rule')) {
        await b.click();
        clicked = true;
        break;
      }
    }
    assert.ok(clicked, 'Add Rule button not found in new category');
    const ruleInputs = await newRow.$$('input[aria-label="Rule value"]');
    assert.ok(ruleInputs.length >= 1);
    await ruleInputs[ruleInputs.length - 1].type('e2e-extra-keyword');

    // Add a block-list rule.
    const blockBefore = await page.evaluate(() => document.querySelectorAll('#blockList .rule-row').length);
    await page.click('#addBlockRuleBtn');
    await H.poll(page, (n) => document.querySelectorAll('#blockList .rule-row').length === n,
      { message: 'block rule row added' }, blockBefore + 1);
    const blockInputs = await page.$$('#blockList input[aria-label="Rule value"]');
    await blockInputs[blockInputs.length - 1].type('e2e-block-new');

    // Save, then verify storage.
    await page.click('#saveBtn');
    await H.poll(page, () => {
      const b = document.getElementById('savedBanner');
      return b && (b.classList.contains('visible') || b.textContent.includes('Saved')) ? true : false;
    }, { message: 'saved banner' });
    const saved = await extPage.evaluate(() => (async () => {
      const { storage } = globalThis.__Ratio.core;
      const s = await storage.storageGet('settings');
      return storage.storageGet('profile:' + s.activeProfileId);
    })());
    assert.equal(saved.categories.length, 3);
    assert.ok(saved.categories.some((c) => c.name === 'E2E Extra' &&
      c.rules.some((r) => r.value === 'e2e-extra-keyword')), 'new category+rule not persisted');
    assert.ok(saved.blockList.some((r) => r.value === 'e2e-block-new'), 'new block rule not persisted');
    assert.equal(saved.categories[0].weight, 100, 'dial change not persisted');

    // Reload: edits must still render.
    await page.reload();
    await H.poll(page, () => document.querySelectorAll('#categoriesList > *').length === 3,
      { message: '3 categories after reload' });

    // Settings toggle persists without Save.
    await page.click('#autoCloseOpt');
    await H.poll(extPage, () => globalThis.__Ratio.core.storage.storageGet('settings')
      .then((s) => s && s.autoCloseBlockedTabs === true), { message: 'autoCloseBlockedTabs persisted' });

    await page.screenshot({ path: path.join(H.outDir(), 'options.png') });
    H.failOnErrors(errors, 'options');
  } finally {
    await page.close();
  }
});
