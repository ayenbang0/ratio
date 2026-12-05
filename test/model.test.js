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
  assert.equal(s.autoReload, false);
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
  assert.equal(migrated.autoReload, false);
});
