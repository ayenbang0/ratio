'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/model.js');
require('../src/core/ruleEngine.js');
require('../src/core/storage.js');

const { core } = globalThis.__Ratio;

function limitedBackend() {
  const mem = {};
  const itemBytes = (k, v) => Buffer.byteLength(k + JSON.stringify(v));
  return {
    mem,
    async get(keys) {
      const out = {};
      for (const k of Array.isArray(keys) ? keys : [keys]) if (k in mem) out[k] = mem[k];
      return out;
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) {
        if (itemBytes(k, v) > 8192) throw new Error('QUOTA_BYTES_PER_ITEM quota exceeded');
      }
      Object.assign(mem, obj);
    },
    async remove(keys) {
      for (const k of keys) delete mem[k];
    },
    async getBytesInUse() {
      return 0;
    },
  };
}

test('storage: non-ASCII and quote-heavy profiles stay under the 8KB per-item limit and round-trip', async () => {
  const s = core.storage.createStorage(limitedBackend());
  const profile = { rules: Array.from({ length: 400 }, (_, i) => ({ type: 'keyword', value: `日本語キーワード${i}😀` })) };
  await s.storageSet('p', profile);
  assert.deepEqual(await s.storageGet('p'), profile);
});

test('storage: overlapping writes to one key never leave missing chunks', async () => {
  const s = core.storage.createStorage(limitedBackend());
  const big = { v: 'x'.repeat(30000) };
  const small = { v: 'y' };
  await Promise.all([s.storageSet('k', big), s.storageSet('k', small), s.storageSet('k', big)]);
  assert.deepEqual(await s.storageGet('k'), big);
});

test('matchesRule: empty or whitespace rule value matches nothing', () => {
  const c = { title: 'anything', description: 'x', channelName: 'chan' };
  assert.equal(core.ruleEngine.matchesRule(c, { type: 'keyword', value: '' }), false);
  assert.equal(core.ruleEngine.matchesRule(c, { type: 'keyword', value: '   ' }), false);
  assert.equal(core.ruleEngine.matchesRule(c, { type: 'channelName', value: ' ' }), false);
});

// If this fails: a corrupt NaN category weight hangs or skews the lottery
// instead of being treated as "dialed off".
test('compose: NaN category weight is excluded, other bucket still served', () => {
  require('../src/core/composer.js');
  const { composer } = globalThis.__Ratio.core;
  const pool = [
    { candidate: { videoId: 'g1' }, bucket: 'category', categoryId: 'g' },
    { candidate: { videoId: 'o1' }, bucket: 'other' },
  ];
  const profile = { categories: [{ id: 'g', weight: NaN }], otherWeight: 100 };
  const r = composer.compose(pool, profile, 5);
  assert.deepStrictEqual(r.orderedVideoIds, ['o1']);
});
