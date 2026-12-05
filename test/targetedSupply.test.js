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
