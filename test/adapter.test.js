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

// If this fails: detectSurface prefix matching regressed — lookalike paths
// would load the wrong surface config (wrong selectors, wrong pipeline).
test('detectSurface rejects lookalike path prefixes', () => {
  assert.equal(adapter.detectSurface({ pathname: '/feed/historyXYZ' }), null);
  assert.equal(adapter.detectSurface({ pathname: '/feed/subscriptionsXYZ' }), null);
  assert.equal(adapter.detectSurface({ pathname: '/shortsXYZ' }), null);
  assert.equal(adapter.detectSurface({ pathname: '/feed/history/abc' }), 'history');
});

function fakeSyntheticCard() {
  const attrs = {
    'data-ratio-video-id': 'syn123',
    'data-ratio-title': 'Synthetic title',
    'data-ratio-channel': 'Synthetic channel',
    'data-ratio-description': 'Synthetic desc',
  };
  return {
    hasAttribute: (n) => n === 'data-ratio-synthetic',
    getAttribute: (n) => attrs[n] || '',
    querySelector: () => null,
  };
}

// If this fails: synthetic placeholder cards no longer round-trip through
// extractCandidate — targeted fill would re-inject duplicates every pass.
test('extractCandidate parses synthetic placeholder cards', () => {
  const c = adapter.extractCandidate(fakeSyntheticCard());
  assert.ok(c);
  assert.equal(c.videoId, 'syn123');
  assert.equal(c.synthetic, true);
  assert.equal(c.url, 'https://www.youtube.com/watch?v=syn123');
});

// If this fails: ad filtering broke — ad slots would enter the candidate
// pool and be reordered or counted as real supply.
test('extractCandidate drops ad slots', () => {
  const ad = {
    hasAttribute: () => false,
    getAttribute: () => '',
    matches: () => true,
    querySelector: () => null,
  };
  assert.equal(adapter.extractCandidate(ad), null);
});

// If this fails: anchorless nodes (shelves, placeholders) leak into the pool
// as candidates with null ids instead of being dropped.
test('extractCandidate drops cards without a video anchor', () => {
  const bare = {
    hasAttribute: () => false,
    getAttribute: () => '',
    matches: () => false,
    querySelector: () => null,
  };
  assert.equal(adapter.extractCandidate(bare), null);
  assert.equal(adapter.extractCandidate(null), null);
});

function fakeWatchCard(durationText) {
  const titleEl = { textContent: '  Some Title  ' };
  const anchorEl = { href: 'https://www.youtube.com/watch?v=abc123' };
  const durationEl = durationText == null ? null : { textContent: durationText };
  return {
    hasAttribute: () => false,
    getAttribute: () => '',
    matches: () => false,
    querySelector: (sel) => {
      if (sel.includes('ytd-ad')) return null;
      if (sel.includes('time-status')) return durationEl;
      if (sel.includes('/channel/')) return null;
      if (sel.includes('a#thumbnail')) return anchorEl;
      if (sel.includes('#video-title')) return titleEl;
      return null;
    },
  };
}

// If this fails: duration parsing regressed — malformed overlay text would
// corrupt durationSeconds downstream instead of mapping to null.
test('extractCandidate validates duration text strictly', () => {
  assert.equal(adapter.extractCandidate(fakeWatchCard('1:02:03')).durationSeconds, 3723);
  assert.equal(adapter.extractCandidate(fakeWatchCard('2:05')).durationSeconds, 125);
  assert.equal(adapter.extractCandidate(fakeWatchCard('12ab:34')).durationSeconds, null);
  assert.equal(adapter.extractCandidate(fakeWatchCard('1:2:3:4')).durationSeconds, null);
  assert.equal(adapter.extractCandidate(fakeWatchCard(null)).durationSeconds, null);
});

// If this fails: reorder/hide/show crash on detached containers — surface
// transitions mid-recompose would throw instead of no-op.
test('reorderCards/hideCard/showCard tolerate missing nodes', () => {
  assert.doesNotThrow(() => adapter.reorderCards(null, ['x']));
  assert.doesNotThrow(() => adapter.reorderCards({ querySelectorAll: () => [] }, ['x']));
  assert.doesNotThrow(() => adapter.reorderCards({ querySelectorAll: () => [] }, null));
  assert.doesNotThrow(() => adapter.hideCard(null));
  assert.doesNotThrow(() => adapter.showCard(null));
});

// If this fails: createCard accepts id-less candidates — callers would get a
// broken placeholder node instead of an explicit null.
test('createCard rejects candidates without a videoId', () => {
  assert.equal(adapter.createCard(null), null);
  assert.equal(adapter.createCard({}), null);
});
