'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/model.js');

const { core } = globalThis.__Ratio;

test('createDefaultSettings includes opt-in training + behavior defaults', () => {
  const s = core.model.createDefaultSettings('id1');
  assert.equal(s.paused, false);
  assert.equal(s.surfaces.home, true);
  assert.equal(s.surfaces.history, false);
  assert.equal(s.trainSignals.enabled, false);
  assert.equal('autoReload' in s, false);
  assert.equal(s.autoCloseBlockedTabs, false);
});

test('migrateSettings preserves user choices and fills new keys', () => {
  const migrated = core.model.migrateSettings({
    activeProfileId: 'x',
    paused: false,
    surfaces: { home: false },
    trainSignals: { enabled: true },
  });
  assert.equal(migrated.surfaces.home, false);
  assert.equal(migrated.surfaces.search, true);
  assert.equal(migrated.surfaces.history, false);
  assert.equal(migrated.trainSignals.enabled, true);
  assert.equal(migrated.trainSignals.notInterested, true);
});

// If this fails: the retired autoReload flag lingers in stored settings and
// something may later mistake it for a live opt-in.
test('migrateSettings: drops the retired autoReload flag', () => {
  assert.equal('autoReload' in core.model.migrateSettings({ autoReload: true }), false);
});

// If this fails: corrupt stored settings (string where an object belongs)
// char-spreads into garbage surfaces/trainSignals and breaks the popup.
test('migrateSettings: non-object surfaces/trainSignals collapse to defaults', () => {
  const migrated = core.model.migrateSettings({
    activeProfileId: 'x',
    surfaces: 'home',
    trainSignals: 'yes',
  });
  assert.equal(migrated.surfaces.home, true);
  assert.equal(migrated.trainSignals.enabled, false);
});

// If this fails: batch-fetched rules lose their group stamp and the
// options page renders them as loose rows instead of one group.
test('createRule/createHardEntry: group stamps groupId/groupLabel, omitted otherwise', () => {
  const group = { id: 'g1', label: 'batch' };
  assert.deepStrictEqual(core.model.createRule('keyword', 'x', group), {
    type: 'keyword',
    value: 'x',
    groupId: 'g1',
    groupLabel: 'batch',
  });
  assert.deepStrictEqual(core.model.createHardEntry('keyword', 'x', group).groupId, 'g1');
  assert.deepStrictEqual(core.model.createRule('keyword', 'x'), { type: 'keyword', value: 'x' });
});

// If this fails: generated ids collide or are empty, merging profiles.
test('generateId: returns unique non-empty strings', () => {
  const ids = new Set(Array.from({ length: 100 }, () => core.model.generateId()));
  assert.equal(ids.size, 100);
  for (const id of ids) assert.ok(typeof id === 'string' && id.length > 0);
});
