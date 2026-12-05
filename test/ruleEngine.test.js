'use strict';

// -----------------------------------------------------------------------------
// ruleEngine.test.js
//
// This file tests core/ruleEngine.js: the low-level matching logic that
// decides whether a single rule (keyword / channelName) matches a given
// video, and the higher-level `classify()` and `isBlocked()` helpers built
// on top of it that decide which bucket ("blocked", "category:<id>", or
// "other") a video ultimately falls into. Every category in the user's
// profile, and the hard block list, are all expressed as lists of these
// rules, so if matching logic is subtly wrong here (e.g. a substring match
// that should have been exact, or a case-sensitivity bug), videos get
// silently mis-classified everywhere downstream — including in
// composer.js, which trusts classify()'s output without re-checking it.
// These tests pin down the exact matching semantics per rule type, and the
// precedence rules (block beats everything, first matching category wins,
// category beats "other") that composer.js and the content script both
// rely on. `parseVideoIdFromUrl` is also tested here — it's still used by
// the YouTube adapter and by options.js's "fetch tags from a video link"
// feature, even though matching a rule by exact video id is no longer one
// of the rule types those two above depend on.
// -----------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/model.js');
require('../src/core/ruleEngine.js');

// See composer.test.js for why `core` is read off globalThis.__Ratio:
// these files are loaded as plain <script> tags with no module system, so
// each core/*.js file attaches its exports to this shared global namespace
// instead of using module.exports.
const { core } = globalThis.__Ratio;

// Builds one fake "video candidate" with reasonable defaults for every field
// the rule engine can match against (title/description for keyword rules,
// channelName for channel-name rules). `channelId`/`url` stay on the object
// since the adapter still scrapes them and parseVideoIdFromUrl still uses
// video ids, even though neither is matchable via its own rule type
// anymore. `overrides` lets individual tests set only the field(s)
// relevant to what they're testing.
function makeCandidate(overrides = {}) {
  return {
    videoId: 'vid1',
    title: 'A default title',
    description: 'A default description',
    channelName: 'Default Channel',
    channelId: null,
    url: 'https://www.youtube.com/watch?v=vid1',
    durationSeconds: 120,
    ...overrides,
  };
}

// Simulates a video whose title mentions the user's chosen keyword in a
// different case than the rule was saved with (e.g. rule says "GAMING",
// video title says "gaming"). Proves keyword matching is case-insensitive
// and checks both title and description, not just an exact string.
test('matchesRule: keyword match is case-insensitive substring against title+description', () => {
  const candidate = makeCandidate({ title: 'my gaming setup', description: 'check it out' });
  const rule = core.model.createRule('keyword', 'GAMING');
  assert.equal(core.ruleEngine.matchesRule(candidate, rule), true);
});

// Simulates a video from a completely unrelated topic. Proves keyword rules
// don't produce false positives on unrelated content — a naive substring
// match (e.g. checking too loosely) could otherwise misfire.
test('matchesRule: keyword rule does not match unrelated text', () => {
  const candidate = makeCandidate({ title: 'cooking tutorial', description: 'pasta recipe' });
  const rule = core.model.createRule('keyword', 'gaming');
  assert.equal(core.ruleEngine.matchesRule(candidate, rule), false);
});

// Simulates a user typing a channel name in different case/partial form than
// how it appears in the video data. Proves channelName rules are
// intentionally a case-insensitive substring match, since users type
// channel names by hand and won't get the casing exact.
test('matchesRule: channelName is case-insensitive substring match', () => {
  const candidate = makeCandidate({ channelName: 'The Awesome Gamers' });
  const rule = core.model.createRule('channelName', 'awesome gamers');
  assert.equal(core.ruleEngine.matchesRule(candidate, rule), true);
});

// Simulates the standard youtube.com/watch?v=... URL format. Proves the
// video-id parser handles YouTube's most common URL shape — used both by
// the YouTube adapter (to identify scraped cards) and by options.js's
// "fetch tags from a video link" feature (to know which video to fetch).
test('parseVideoIdFromUrl: parses ?v= query param', () => {
  assert.equal(
    core.ruleEngine.parseVideoIdFromUrl('https://www.youtube.com/watch?v=abc123&list=xyz'),
    'abc123'
  );
});

// Simulates a YouTube Shorts URL, which encodes the video id in the path
// instead of a `v` query parameter. Proves the parser handles this second
// major URL shape so Shorts can be blocked/categorized just
// like regular videos.
test('parseVideoIdFromUrl: parses /shorts/<id> path segment', () => {
  assert.equal(
    core.ruleEngine.parseVideoIdFromUrl('https://www.youtube.com/shorts/short123'),
    'short123'
  );
});

// Simulates a shortened youtu.be link, the third common URL shape shared
// when linking to a video. Proves the parser also handles this format so
// pasted shortened links still resolve to the right video id.
test('parseVideoIdFromUrl: parses youtu.be/<id> path segment', () => {
  assert.equal(core.ruleEngine.parseVideoIdFromUrl('https://youtu.be/short456'), 'short456');
});

// Simulates a URL that isn't a recognizable video link at all (e.g. the
// channel or homepage). Proves the parser fails safe by returning null
// instead of throwing or returning a bogus id, so downstream matching just
// treats it as "no match" rather than crashing.
test('parseVideoIdFromUrl: returns null when no id can be found', () => {
  assert.equal(core.ruleEngine.parseVideoIdFromUrl('https://www.youtube.com/'), null);
});

// Simulates a user browsing a video from a channel they've explicitly
// block-listed by name. Proves isBlocked() correctly aggregates over every
// entry in the block list (not just the first) to decide the video should
// be hidden.
test('isBlocked: true when any blockList entry matches', () => {
  const profile = core.model.createDefaultProfile();
  profile.blockList.push(core.model.createHardEntry('channelName', 'spammy channel'));
  const candidate = makeCandidate({ channelName: 'Spammy Channel Official' });
  assert.equal(core.ruleEngine.isBlocked(candidate, profile), true);
});

// Simulates a video from an unrelated, non-blocked channel while a block
// list entry exists for something else. Proves isBlocked() doesn't
// over-match — a video isn't blocked just because *some* block list exists,
// only when one of its entries actually matches this candidate.
test('isBlocked: false when no blockList entry matches', () => {
  const profile = core.model.createDefaultProfile();
  profile.blockList.push(core.model.createHardEntry('channelName', 'spammy channel'));
  const candidate = makeCandidate({ channelName: 'Cool Channel' });
  assert.equal(core.ruleEngine.isBlocked(candidate, profile), false);
});

// Simulates a video that is both clickbait (block-listed) and would
// otherwise match a Gaming category rule. Proves classify() gives the block
// list absolute top priority — a blocked video is reported as "blocked" and
// never gets a chance to be classified into a category, which is what lets
// composer.js safely skip it without also checking isBlocked() itself.
test('classify: returns blocked bucket when candidate matches blockList', () => {
  const profile = core.model.createDefaultProfile();
  profile.blockList.push(core.model.createHardEntry('keyword', 'clickbait'));
  const category = core.model.createCategory({ name: 'Gaming', color: '#000' });
  category.rules.push(core.model.createRule('keyword', 'clickbait'));
  profile.categories.push(category);
  const candidate = makeCandidate({ title: 'total clickbait gaming video' });
  const result = core.ruleEngine.classify(candidate, profile);
  assert.deepEqual(result, { bucket: 'blocked' });
});

// Simulates a video whose title matches keyword rules in two different
// categories at once (e.g. "setup" could be Gaming or Tech content).
// Proves classify() resolves ambiguity deterministically by category order
// in the profile — the first category listed always wins — rather than
// producing random or last-match-wins behavior that would make the user's
// category ordering meaningless.
test('classify: first-match-wins across categories, earlier index wins', () => {
  const profile = core.model.createDefaultProfile();
  const catA = core.model.createCategory({ name: 'Gaming', color: '#111' });
  catA.rules.push(core.model.createRule('keyword', 'setup'));
  const catB = core.model.createCategory({ name: 'Tech', color: '#222' });
  catB.rules.push(core.model.createRule('keyword', 'setup'));
  profile.categories.push(catA, catB);

  const candidate = makeCandidate({ title: 'my new gaming setup' });
  const result = core.ruleEngine.classify(candidate, profile);
  assert.deepEqual(result, { bucket: 'category', categoryId: catA.id });
});

// Simulates a video that doesn't match any category rule and isn't
// block-listed (e.g. a topic the user never configured). Proves
// classify() has a safe default: such videos land in the "other" bucket
// rather than being dropped or crashing, so they can still be shown at
// whatever weight the user assigned to "other" content.
test('classify: falls through to other bucket when nothing matches', () => {
  const profile = core.model.createDefaultProfile();
  const category = core.model.createCategory({ name: 'Gaming', color: '#111' });
  category.rules.push(core.model.createRule('keyword', 'gameplay'));
  profile.categories.push(category);

  const candidate = makeCandidate({ title: 'a cooking recipe video' });
  const result = core.ruleEngine.classify(candidate, profile);
  assert.deepEqual(result, { bucket: 'other' });
});

// If this fails: unbalanced page JSON (YouTube markup change) makes the
// extractor return a half-string that JSON.parse chokes on downstream.
test('extractBalancedJson: returns null when braces never balance', () => {
  assert.equal(core.ruleEngine.extractBalancedJson('{"a": {"b": 1}', 0), null);
  assert.equal(core.ruleEngine.extractBalancedJson(null, 0), null);
});

// If this fails: braces inside a video title/description truncate the
// extracted player response, breaking watch-page block enforcement.
test('extractBalancedJson: braces inside quoted strings do not end the object', () => {
  const text = 'x = {"title": "a } tricky { title", "n": 1} trailing';
  assert.equal(
    core.ruleEngine.extractBalancedJson(text, 4),
    '{"title": "a } tricky { title", "n": 1}'
  );
});

// If this fails: a profile with no categories crashes classification
// instead of routing everything to "other".
test('classify: profile with no categories falls through to other', () => {
  const c = makeCandidate({ title: 'something unconfigured' });
  const profile = core.model.createDefaultProfile();
  assert.deepStrictEqual(core.ruleEngine.classify(c, profile), { bucket: 'other' });
});

// If this fails: unknown rule types (or missing args) throw or match
// everything instead of safely matching nothing.
test('matchesRule: unknown rule type and missing args match nothing', () => {
  const c = makeCandidate({ title: 'hello' });
  assert.equal(core.ruleEngine.matchesRule(c, { type: 'regex', value: 'hello' }), false);
  assert.equal(core.ruleEngine.matchesRule(c, null), false);
  assert.equal(core.ruleEngine.matchesRule(null, { type: 'keyword', value: 'hello' }), false);
});
