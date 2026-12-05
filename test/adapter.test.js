'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/model.js');
require('../src/core/ruleEngine.js');
require('../src/core/platformAdapter.js');
require('../src/platforms/youtube/adapter.js');

const { core } = globalThis.__Ratio;
const adapter = core.platformAdapter.get('youtube');

test('adapter is registered with retrain + inject contract', () => {
  assert.ok(adapter);
  assert.equal(typeof adapter.detectSurface, 'function');
  assert.equal(typeof adapter.dismissCard, 'function');
  assert.equal(typeof adapter.getFeedbackCapabilities, 'function');
  assert.equal(typeof adapter.createCard, 'function');
});

test('detectSurface covers home/search/watch/shorts/history/subscriptions', () => {
  assert.equal(adapter.detectSurface({ pathname: '/' }), 'home');
  assert.equal(adapter.detectSurface({ pathname: '/results' }), 'search');
  assert.equal(adapter.detectSurface({ pathname: '/watch' }), 'watchSidebar');
  assert.equal(adapter.detectSurface({ pathname: '/shorts/abc123' }), 'shorts');
  assert.equal(adapter.detectSurface({ pathname: '/feed/history' }), 'history');
  assert.equal(adapter.detectSurface({ pathname: '/feed/subscriptions' }), 'subscriptions');
  assert.equal(adapter.detectSurface({ pathname: '/channel/UC123' }), null);
});

test('container/card selectors are non-null for all supported surfaces', () => {
  for (const s of ['home', 'search', 'watchSidebar', 'shorts', 'history', 'subscriptions']) {
    assert.ok(adapter.getContainerSelector(s), `container ${s}`);
    assert.ok(adapter.getCardSelector(s), `cards ${s}`);
  }
  assert.equal(adapter.getContainerSelector('nope'), null);
});
