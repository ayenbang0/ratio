/*
 * optionsWeights.js — pure percentage-weight math for the options page.
 *
 * Job: rebalance category weights so they always sum to exactly 100.
 * Contract: inputs/outputs are plain arrays of numbers; no DOM, no storage,
 * no I/O. normalizeWeightsKeepingSum(weights, lockedIndex) returns a NEW
 * array summing to exactly 100 with weights[lockedIndex] rounded and
 * untouched; rebalanceWeights(weights, changedIndex, rawNewValue) returns a
 * NEW array of the same length summing to 100 with entry changedIndex
 * clamped to 0..100. Neither mutates its input. Throws nothing.
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const options = (ns.options = ns.options || {});

  // Takes integer weights that sum to ~100 except for rounding error, and
  // nudges them by whole points so they sum to EXACTLY 100 — without
  // touching weights[lockedIndex]. Largest-remainder method: floor every
  // non-locked value, then hand leftover points to the entries with the
  // biggest discarded fractional part.
  function normalizeWeightsKeepingSum(weights, lockedIndex) {
    const lockedValue = Math.round(weights[lockedIndex]);
    const result = weights.slice();
    const remainders = [];
    let flooredOthersSum = 0;
    for (let i = 0; i < weights.length; i++) {
      if (i === lockedIndex) continue;
      const floored = Math.floor(weights[i]);
      result[i] = floored;
      flooredOthersSum += floored;
      remainders.push({ i, frac: weights[i] - floored });
    }
    let remaining = 100 - lockedValue - flooredOthersSum;
    remainders.sort((a, b) => b.frac - a.frac);
    for (let k = 0; k < remaining && k < remainders.length; k++) {
      result[remainders[k].i] += 1;
    }
    result[lockedIndex] = lockedValue;
    return result;
  }

  // THE percentage-lock rule: every category weight plus the Other bucket
  // always sums to exactly 100. changedIndex is set to rawNewValue
  // (clamped/rounded); every OTHER entry grows/shrinks in proportion to its
  // own share of "everything except the one that changed".
  function rebalanceWeights(weights, changedIndex, rawNewValue) {
    const n = weights.length;
    const newValue = Math.max(0, Math.min(100, Math.round(rawNewValue)));
    if (n <= 1) return [100];

    const othersSum = weights.reduce((sum, w, i) => (i === changedIndex ? sum : sum + w), 0);
    const desiredOthersSum = 100 - newValue;
    const scaled = weights.slice();
    scaled[changedIndex] = newValue;

    if (othersSum <= 0) {
      // Nothing to scale proportionally, so split the remainder evenly.
      const evenShare = desiredOthersSum / (n - 1);
      for (let i = 0; i < n; i++) {
        if (i !== changedIndex) scaled[i] = evenShare;
      }
    } else {
      const scale = desiredOthersSum / othersSum;
      for (let i = 0; i < n; i++) {
        if (i !== changedIndex) scaled[i] = Math.max(0, weights[i] * scale);
      }
    }

    return normalizeWeightsKeepingSum(scaled, changedIndex);
  }

  options.normalizeWeightsKeepingSum = normalizeWeightsKeepingSum;
  options.rebalanceWeights = rebalanceWeights;
})(globalThis);
