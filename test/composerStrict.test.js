'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/composer.js');

const { composer } = globalThis.__Ratio.core;

const item = (id, bucket, categoryId) => ({ candidate: { videoId: id }, bucket, categoryId });

test('compose: surplus is hidden so the visible mix matches the dial, not the supply', () => {
  const pool = [];
  for (let i = 0; i < 15; i++) pool.push(item(`g${i}`, 'category', 'g'));
  for (let i = 0; i < 15; i++) pool.push(item(`o${i}`, 'other'));
  const profile = { categories: [{ id: 'g', weight: 20 }], otherWeight: 80 };
  const r = composer.compose(pool, profile, 30);
  const gaming = r.orderedVideoIds.filter((id) => id.startsWith('g')).length;
  const other = r.orderedVideoIds.length - gaming;
  assert.equal(other, 15);
  assert.equal(gaming, 4); // 4/19 ~ 21%, nearest whole-card mix to 20/80 with 15 'other'
  assert.ok(r.hiddenVideoIds.includes('g10'));
  assert.ok(r.supplyStatus.other >= 1);
});
