'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/model.js');
require('../src/core/ruleEngine.js');
require('../src/core/platformAdapter.js');
require('../src/core/targetedSupply.js');

const { core } = globalThis.__Ratio;

test('queriesForDeficit maps starved buckets to keyword queries', () => {
  const profile = core.model.createDefaultProfile();
  const gaming = core.model.createCategory({ name: 'Gaming', color: '#000' });
  gaming.rules.push(core.model.createRule('keyword', 'gaming'));
  profile.categories.push(gaming);
  const queries = core.targetedSupply.queriesForDeficit(profile, { [gaming.id]: 3 });
  assert.ok(queries.length > 0);
  assert.equal(queries[0].bucketId, gaming.id);
  assert.match(queries[0].query, /gaming/i);
});

test('queriesForDeficit skips other bucket and unknown ids', () => {
  const profile = core.model.createDefaultProfile();
  const queries = core.targetedSupply.queriesForDeficit(profile, { other: 2, missing: 2 });
  assert.deepEqual(queries, []);
});

// If this fails: the per-deficit query cap broke — one starved bucket could
// fire unbounded searches per recompose and throttle the extension.
test('queriesForDeficit caps queries per starved bucket', () => {
  const profile = core.model.createDefaultProfile();
  const gaming = core.model.createCategory({ name: 'Gaming', color: '#000' });
  for (let i = 0; i < 10; i++) gaming.rules.push(core.model.createRule('keyword', 'kw' + i));
  profile.categories.push(gaming);
  const queries = core.targetedSupply.queriesForDeficit(profile, { [gaming.id]: 5 });
  assert.ok(queries.length <= 6);
  assert.ok(queries.length > 0);
  for (const q of queries) assert.equal(q.bucketId, gaming.id);
});

// If this fails: network failures propagate instead of degrading to empty —
// one failed search would break feed recompose while offline.
test('fetchTargetedCandidates returns [] when search fetch fails', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('network down');
  };
  try {
    const profile = core.model.createDefaultProfile();
    const gaming = core.model.createCategory({ name: 'Gaming', color: '#000' });
    gaming.rules.push(core.model.createRule('keyword', 'gaming'));
    profile.categories.push(gaming);
    const out = await core.targetedSupply.fetchTargetedCandidates(profile, { [gaming.id]: 3 }, null, 'home');
    assert.deepEqual(out, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// If this fails: empty inputs still hit the network — wasted searches on
// every recompose with no deficit.
test('fetchTargetedCandidates short-circuits without fetching', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error('must not fetch');
  };
  try {
    const profile = core.model.createDefaultProfile();
    assert.deepEqual(await core.targetedSupply.fetchTargetedCandidates(profile, {}, null, 'home'), []);
    assert.deepEqual(await core.targetedSupply.fetchTargetedCandidates(null, { x: 1 }, null, 'home'), []);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// If this fails: the search-scrape pipeline broke — markup parse, renderer
// harvest, or bucket matching no longer yields injectable candidates.
test('fetchTargetedCandidates harvests matching videos from search HTML', async () => {
  const realFetch = globalThis.fetch;
  const payload = {
    contents: {
      section: {
        videoRenderer: {
          videoId: 'vid1',
          title: { simpleText: 'gaming highlights reel' },
          ownerText: { simpleText: 'Some Channel' },
        },
      },
      other: {
        videoRenderer: {
          videoId: 'vid2',
          title: { simpleText: 'cooking show episode' },
          ownerText: { simpleText: 'Other Channel' },
        },
      },
    },
  };
  const html = '<html><body>var ytInitialData = ' + JSON.stringify(payload) + ';</body></html>';
  globalThis.fetch = async () => ({ ok: true, text: async () => html });
  try {
    const profile = core.model.createDefaultProfile();
    const gaming = core.model.createCategory({ name: 'Gaming', color: '#000' });
    gaming.rules.push(core.model.createRule('keyword', 'gaming'));
    profile.categories.push(gaming);
    const out = await core.targetedSupply.fetchTargetedCandidates(profile, { [gaming.id]: 3 }, null, 'home');
    assert.equal(out.length, 1);
    assert.equal(out[0].videoId, 'vid1');
    assert.equal(out[0].url, 'https://www.youtube.com/watch?v=vid1');
  } finally {
    globalThis.fetch = realFetch;
  }
});

// If this fails: the query cap only stops the inner keyword loop, so many
// starved buckets each fire their own searches and exceed the global cap.
test('queriesForDeficit caps total queries across all starved buckets', () => {
  const profile = core.model.createDefaultProfile();
  const status = {};
  for (let b = 0; b < 5; b++) {
    const cat = core.model.createCategory({ name: 'Cat' + b, color: '#000' });
    for (let i = 0; i < 3; i++) cat.rules.push(core.model.createRule('keyword', `kw${b}_${i}`));
    profile.categories.push(cat);
    status[cat.id] = 2;
  }
  const queries = core.targetedSupply.queriesForDeficit(profile, status);
  assert.equal(queries.length, 6);
  // Earlier buckets win the cap; later buckets are not queried at all.
  assert.deepEqual(new Set(queries.map((q) => q.bucketId)), new Set(Object.keys(status).slice(0, 2)));
});
