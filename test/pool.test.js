'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/pool.js');
require('../src/core/composer.js');

const { pool, composer } = globalThis.__Ratio.core;

test('stale pool entries take no slots: a refreshed feed is fully shown, not hidden', () => {
  const profile = { categories: [{ id: 'g', weight: 50 }], otherWeight: 50 };
  const cls = (c) => ({ candidate: c, bucket: c.videoId.startsWith('g') ? 'category' : 'other', categoryId: 'g' });
  const old = [];
  for (let i = 0; i < 10; i++) old.push({ videoId: `g-old${i}` }, { videoId: `o-old${i}` });
  const fresh = [];
  for (let i = 0; i < 10; i++) fresh.push({ videoId: `g-new${i}` }, { videoId: `o-new${i}` });

  const live = new Set(fresh.map((c) => c.videoId));
  const all = old.concat(fresh); // pool remembers both generations

  // Without filtering, stale entries consume the 20 slots and nothing on screen is chosen.
  const unfiltered = composer.compose(all.map(cls), profile, 20);
  assert.equal(unfiltered.orderedVideoIds.filter((id) => live.has(id)).length < 20, true);

  const filtered = composer.compose(pool.filterLive(all, live).map(cls), profile, 20);
  assert.equal(filtered.orderedVideoIds.length, 20);
  assert.ok(filtered.orderedVideoIds.every((id) => live.has(id)));
});

// If this fails: clearing one surface wipes another surface's memory, or
// leaves stale candidates that a later visit re-composes over.
test('pool clearSurface: drops only the named surface', () => {
  const p = pool.createPool();
  p.addCandidates('home', [{ videoId: 'a' }, { videoId: 'b' }]);
  p.addCandidates('search', [{ videoId: 'c' }]);
  p.clearSurface('home');
  assert.deepStrictEqual(p.getPool('home'), []);
  assert.deepStrictEqual(p.getPool('search').map((c) => c.videoId), ['c']);
});
