'use strict';

// -----------------------------------------------------------------------------
// composer.test.js
//
// This file tests core/composer.js: the "weighted round robin" algorithm that
// takes a pool of already-classified video candidates (each tagged with which
// category it belongs to, or "blocked"/"other") and interleaves them into a
// single ordered feed according to the per-category weight sliders the user
// sets in the popup's "dial". This is the single most important correctness
// guarantee in the whole extension: it's the one place where the user's dial
// settings are actually translated into "how many videos of each category do
// I see". If this math is wrong, the extension silently misrepresents the
// user's stated preferences (e.g. a 50% gaming slider that doesn't actually
// produce roughly half gaming videos).
//
// Beyond the proportional-fill happy path, these tests also cover the edge
// cases that are easy to get wrong in a round-robin scheduler:
//   - what happens when a category simply doesn't have enough candidates to
//     fill its share (a "supply deficit", e.g. the user only subscribes to a
//     couple of Nature channels but dialed Nature up to 20%);
//   - that a hard "blocked" match always wins and the video never appears,
//     even if it would otherwise have been chosen for a category.
// -----------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/model.js');
require('../src/core/ruleEngine.js');
require('../src/core/composer.js');

// Every core/*.js file attaches its exports onto a shared global namespace
// (rather than using module.exports/require), so pulling `core` off
// globalThis.__Ratio after requiring the scripts is how the tests reach
// the functions under test — this mirrors how the extension itself loads
// these files as plain <script> tags with no bundler.
const { core } = globalThis.__Ratio;

// Builds one fake "video candidate" object shaped like what YouTube's page
// data would produce, with a title that contains `keyword` so it will match
// a keyword-based category rule. `overrides` lets individual tests tweak a
// field (e.g. channelName) without repeating the whole shape.
function makeCandidate(videoId, keyword, overrides = {}) {
  return {
    videoId,
    title: `A video about ${keyword} things`,
    description: '',
    channelName: 'Chan',
    channelId: null,
    ...overrides,
  };
}

// Builds a profile with three categories (Gaming 50%, Tech 30%, Nature 20%)
// each matched by a distinct keyword rule, and zero weight left over for the
// "other" bucket — this is the standard three-way split used by most of the
// tests below to check proportional fill.

function buildProfile() {
  const profile = core.model.createDefaultProfile();
  const gaming = core.model.createCategory({ name: 'Gaming', color: '#f00' });
  gaming.weight = 50;
  gaming.rules.push(core.model.createRule('keyword', 'gaming'));
  const tech = core.model.createCategory({ name: 'Tech', color: '#0f0' });
  tech.weight = 30;
  tech.rules.push(core.model.createRule('keyword', 'tech'));
  const nature = core.model.createCategory({ name: 'Nature', color: '#00f' });
  nature.weight = 20;
  nature.rules.push(core.model.createRule('keyword', 'nature'));
  profile.categories.push(gaming, tech, nature);
  profile.otherWeight = 0;
  return { profile, gaming, tech, nature };
}

// Generates 90 candidates total: 30 that match the Gaming keyword, 30 that
// match Tech, and 30 that match Nature — an even supply per category so
// tests can isolate "does the weighting math work" from "did we run out of
// videos in a category".
function buildCandidates() {
  const candidates = [];
  for (let i = 0; i < 30; i++) candidates.push(makeCandidate(`g${i}`, 'gaming'));
  for (let i = 0; i < 30; i++) candidates.push(makeCandidate(`t${i}`, 'tech'));
  for (let i = 0; i < 30; i++) candidates.push(makeCandidate(`n${i}`, 'nature'));
  return candidates;
}

// Runs the real rule-engine classifier over every candidate (as the
// background service worker would) to build the "pool" shape that compose()
// actually expects: each entry knows which bucket/category it landed in,
// rather than compose() having to re-derive that itself.
function buildPool(candidates, profile) {
  return candidates.map((candidate) => {
    const cls = core.ruleEngine.classify(candidate, profile);
    return {
      candidate,
      bucket: cls.bucket,
      categoryId: cls.categoryId,
    };
  });
}

// Simulates a normal feed refresh with a healthy, balanced supply of videos
// in every category. Proves the core promise of the "dial": weights of
// 50/30/20 across three categories, requesting 20 slots, should yield
// roughly 10/6/4 videos (allowing ±1 for integer rounding) — i.e. the
// output composition actually tracks the sliders the user set, not some
// unrelated or accidental ratio.
test('compose: weighted round robin fills slots proportionally across categories', () => {
  const { profile } = buildProfile();
  const candidates = buildCandidates();
  const pool = buildPool(candidates, profile);

  const result = core.composer.compose(pool, profile, 20);

  assert.equal(result.orderedVideoIds.length, 20);

  const counts = { g: 0, t: 0, n: 0 };
  for (const id of result.orderedVideoIds) {
    counts[id[0]] += 1;
  }
  assert.ok(Math.abs(counts.g - 10) <= 1, `gaming count ${counts.g} not within 1 of 10`);
  assert.ok(Math.abs(counts.t - 6) <= 1, `tech count ${counts.t} not within 1 of 6`);
  assert.ok(Math.abs(counts.n - 4) <= 1, `nature count ${counts.n} not within 1 of 4`);
});

// Simulates a user who dialed a category up (Nature, 20%) but doesn't
// actually have enough subscribed/candidate videos in that category to fill
// its share (e.g. only follows one or two Nature channels). Proves compose()
// degrades gracefully instead of crashing or silently padding with the wrong
// category: it reports a positive `supplyStatus` deficit for that category
// and still returns a valid, non-overflowing list of whatever it could fill.
test('compose: reports supply deficit when a category bucket runs out of candidates', () => {
  const { profile, nature } = buildProfile();
  const candidates = buildCandidates().filter((c) => !c.videoId.startsWith('n'));
  const pool = buildPool(candidates, profile);

  const result = core.composer.compose(pool, profile, 20);

  assert.ok(result.supplyStatus[nature.id] > 0);
  assert.ok(result.orderedVideoIds.length > 0);
  assert.ok(result.orderedVideoIds.length <= 20);
});

// Simulates a video that would otherwise be selected for the Gaming category
// but comes from a channel the user has hard-blocked. Proves that the block
// list is enforced as an absolute veto that overrides normal category
// selection — a blocked video must never leak into the final feed, no matter
// how well it would otherwise satisfy the category quota.
test('compose: blocked candidate is never emitted even when its category would otherwise include it', () => {
  const { profile } = buildProfile();
  const candidates = buildCandidates();
  const blockedCandidate = candidates.find((c) => c.videoId === 'g5');
  blockedCandidate.channelName = 'BlockedChannel';
  profile.blockList.push(core.model.createHardEntry('channelName', 'BlockedChannel'));
  const pool = buildPool(candidates, profile);

  const result = core.composer.compose(pool, profile, 20);

  assert.ok(!result.orderedVideoIds.includes('g5'));
});

// Regression test for a real bug: two (or more) equally-weighted category
// buckets with exactly matched, limited supply can run out on the SAME
// round of the weighted round-robin loop — every earlier round was a
// successful emission, so the loop's only deficit-recording branch (hit
// when the WINNING bucket specifically turns out to be empty) never once
// fires, even though the loop still finishes short of `remainingSlots`.
// Before the fix, this meant `supplyStatus` came back as `{}` in exactly
// this situation, so content-entry.js never knew to run the scroll/reload
// supply pipeline — the page would silently show FEWER videos than it had
// before, which is the one thing changing the dial must never do (the
// point of the dial is to change WHICH videos show, never HOW MANY). This
// test builds that exact synchronized-exhaustion scenario (two categories,
// equal weight, exactly 5 candidates each, 20 slots requested) and asserts
// both that compose() cannot invent videos that don't exist (it correctly
// stops at 10) AND that it now always reports a non-empty supplyStatus
// whenever it stops short, so the caller is guaranteed to try to backfill.
test('compose: reports a deficit even when multiple buckets exhaust on the exact same round', () => {
  const profile = core.model.createDefaultProfile();
  const catA = core.model.createCategory({ name: 'A', color: '#f00' });
  catA.weight = 50;
  catA.rules.push(core.model.createRule('keyword', 'apples'));
  const catB = core.model.createCategory({ name: 'B', color: '#0f0' });
  catB.weight = 50;
  catB.rules.push(core.model.createRule('keyword', 'bananas'));
  profile.categories.push(catA, catB);
  profile.otherWeight = 0;

  const candidates = [];
  for (let i = 0; i < 5; i++) candidates.push(makeCandidate(`a${i}`, 'apples'));
  for (let i = 0; i < 5; i++) candidates.push(makeCandidate(`b${i}`, 'bananas'));
  const pool = buildPool(candidates, profile);

  const result = core.composer.compose(pool, profile, 20);

  // Only 10 real candidates exist — compose() must never fabricate videos
  // to hit the requested slot count.
  assert.equal(result.orderedVideoIds.length, 10);
  // The whole point of the fix: a real, detectable shortfall must always
  // be visible to the caller so the supply pipeline actually runs.
  assert.ok(Object.keys(result.supplyStatus).length > 0, 'supplyStatus must not be empty when slots are underfilled');
  assert.ok(result.supplyStatus[catA.id] > 0);
  assert.ok(result.supplyStatus[catB.id] > 0);
});

// If this fails: a NaN/undefined slot count (e.g. a container query that
// raced a re-render) throws or hangs the feed instead of composing nothing.
test('compose: non-finite slot count emits nothing and does not throw', () => {
  const { profile } = buildProfile();
  const pool = buildPool(buildCandidates().slice(0, 10), profile);
  for (const bad of [NaN, undefined, -3]) {
    const r = core.composer.compose(pool, profile, bad);
    assert.deepStrictEqual(r.orderedVideoIds, []);
    assert.deepStrictEqual(r.supplyStatus, {});
  }
});

// If this fails: fractional slot counts over-fill by a card (layout shift)
// instead of flooring to whole slots.
test('compose: fractional slot count floors to whole slots', () => {
  const { profile } = buildProfile();
  const pool = buildPool(buildCandidates(), profile);
  const r = core.composer.compose(pool, profile, 2.9);
  assert.equal(r.orderedVideoIds.length, 2);
});
