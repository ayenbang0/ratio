'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

require('../src/options/optionsWeights.js');

const { normalizeWeightsKeepingSum, rebalanceWeights } = globalThis.__Ratio.options;

function sum(weights) {
  return weights.reduce((a, b) => a + b, 0);
}

// If this fails: the percentage-lock invariant broke — the feed would show weights not summing to 100.
test('rebalance keeps the total at exactly 100 when raising one entry', () => {
  const out = rebalanceWeights([50, 30, 20], 0, 60);
  assert.equal(out[0], 60);
  assert.equal(sum(out), 100);
});

// If this fails: other buckets no longer shrink proportionally — one category would steal from the wrong place.
test('rebalance shrinks others in proportion to their share', () => {
  const out = rebalanceWeights([50, 30, 20], 0, 60);
  // Others held 30:20 of 50; desired others sum is 40, so 24:16.
  assert.deepEqual(out, [60, 24, 16]);
});

// If this fails: the changed dial no longer lands exactly where the user put it.
test('rebalance pins the changed index to the clamped, rounded value', () => {
  assert.deepEqual(rebalanceWeights([50, 30, 20], 1, 33.6), [47, 34, 19]);
  assert.equal(rebalanceWeights([50, 30, 20], 1, 33.6)[1], 34);
});

// If this fails: out-of-range drags escape 0..100 and the invariant total breaks.
test('rebalance clamps raw values to 0..100', () => {
  const high = rebalanceWeights([50, 30, 20], 0, 250);
  assert.equal(high[0], 100);
  assert.equal(sum(high), 100);
  const low = rebalanceWeights([50, 30, 20], 2, -40);
  assert.equal(low[2], 0);
  assert.equal(sum(low), 100);
});

// If this fails: raising a bucket while every other bucket is at zero no longer splits evenly.
test('rebalance splits evenly when all other buckets are zero', () => {
  const out = rebalanceWeights([0, 0, 0], 0, 70);
  assert.equal(out[0], 70);
  assert.equal(sum(out), 100);
  assert.equal(out[1], out[2]);
});

// If this fails: lowering a bucket no longer redistributes its share to the rest.
test('rebalance grows others when the changed entry shrinks', () => {
  const out = rebalanceWeights([60, 30, 10], 0, 30);
  assert.equal(out[0], 30);
  assert.equal(sum(out), 100);
  assert.ok(out[1] > 30 && out[2] > 10);
});

// If this fails: single-category profiles (or the Other-only edge) no longer normalize to [100].
test('rebalance maps zero/one entries to [100]', () => {
  assert.deepEqual(rebalanceWeights([100], 0, 55), [100]);
  assert.deepEqual(rebalanceWeights([42], 0, 42), [100]);
});

// If this fails: fractional rounding leaks — largest-remainder no longer fixes the total to 100.
test('normalize fixes fractional sums to exactly 100 without touching the locked index', () => {
  const out = normalizeWeightsKeepingSum([33.33, 33.33, 33.34], 0);
  assert.equal(out[0], 33);
  assert.equal(sum(out), 100);
});

// If this fails: normalize mutates or misattributes — locked value rounding changed.
test('normalize rounds the locked value and preserves input', () => {
  const input = [50.4, 30.2, 19.4];
  const out = normalizeWeightsKeepingSum(input, 0);
  assert.equal(out[0], 50);
  assert.equal(sum(out), 100);
  assert.deepEqual(input, [50.4, 30.2, 19.4]);
});
