/**
 * composer.js — the "ratio dial" math at the heart of this extension. Given
 * a pile of videos that have already been sorted into categories (the
 * "pool") and how many slots are available on the current page, this file
 * decides which of those videos actually get shown to the user, and in what
 * order, so the mix on screen approximates the weight sliders the user set
 * for each category in their profile (e.g. 50% gaming, 30% tech, 20% other).
 * This file does no DOM work and knows nothing about YouTube specifically —
 * it only works with plain data (candidate objects, weights, counts) so it
 * can be unit-tested in isolation and reused for any platform adapter.
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  /**
   * Decides which videos from `pool` to show and in what order, so the
   * output mix matches the user's per-category weight sliders as closely
   * as possible.
   *
   * Params:
   *   pool       - array of classified candidates, each shaped roughly as
   *                { candidate, bucket, categoryId }, where `bucket` is
   *                "blocked" | "category" | "other". (There is no "pinned"
   *                flag — Ratio has no allow/pin list; the block
   *                list and category weights are the only controls.)
   *   profile    - the user's active profile: { categories: [{id, weight}],
   *                otherWeight }.
   *   slotCount  - how many video slots are visible/available to fill.
   *
   * Returns an object: { orderedVideoIds, hiddenVideoIds, supplyStatus }.
   *   - orderedVideoIds: the weighted-round-robin selection, in the order
   *     the lottery picked them.
   *   - hiddenVideoIds: blocked videos plus any classified-but-not-chosen
   *     videos, so the adapter knows which cards to hide from view.
   *   - supplyStatus: map of bucket id -> how many extra videos were
   *     needed but unavailable, so supply.js knows which categories are
   *     running low and need to fetch more.
   *
   * High-level algorithm (weighted round-robin "lottery"):
   *   1. Split the pool into blocked (never shown) and the remaining
   *      classified videos.
   *   2. Build one "bucket" per category with weight > 0, plus one "other"
   *      bucket for everything that didn't match a category, if the user
   *      gave "other" a nonzero weight too.
   *   3. Repeatedly run one "round": every bucket's running credit goes up
   *      by its own weight, then whichever bucket has the highest credit
   *      "wins" the round and contributes its next video to the output.
   *      The winner's credit is knocked back down by the combined weight
   *      of every bucket, so a big winner won't win again right away and
   *      smaller buckets get their turn. This is what turns a flat weight
   *      ratio like 50/30/20 into a proportionally interleaved output
   *      (roughly 5 gaming / 3 tech / 2 other per 10 slots, spread out)
   *      instead of dumping all of category A's videos first.
   *   4. If the winning bucket has run out of videos, stop immediately
   *      (strict ratio): giving its slot to another bucket would skew the
   *      mix, so the surplus stays hidden and the shortfall is recorded
   *      in supplyStatus (the number of videos that bucket still owes).
   *   5. Otherwise stop once every requested slot is filled or every
   *      bucket is empty.
   */
  function compose(pool, profile, slotCount) {
    // Videos the user explicitly blocked never get shown, regardless of
    // category or weight.
    const blocked = pool.filter((p) => p.bucket === "blocked");
    // Everything not blocked is eligible for the weighted round-robin pick.
    const classified = pool.filter((p) => p.bucket !== "blocked");

    // One bucket per category that the user gave a nonzero weight to;
    // categories with weight 0 are effectively turned off and contribute
    // no bucket (and thus never win a round).
    const buckets = [];
    const categories = profile.categories || [];
    categories.forEach((category, i) => {
      // Only build a bucket for categories the user actually weighted;
      // this bucket's `items` are every non-blocked video the classifier
      // assigned to this specific category id.
      if (category.weight > 0) {
        buckets.push({
          id: category.id,
          priority: i,
          weight: category.weight,
          items: classified
            .filter((p) => p.bucket === "category" && p.categoryId === category.id)
            .map((p) => p.candidate),
        });
      }
    });
    // "Other" is an optional catch-all bucket for videos that didn't
    // match any category, only created if the user gave it a weight > 0.
    let otherBucket = null;
    if (profile.otherWeight > 0) {
      otherBucket = {
        id: "other",
        priority: categories.length,
        weight: profile.otherWeight,
        items: classified.filter((p) => p.bucket === "other").map((p) => p.candidate),
      };
      buckets.push(otherBucket);
    }

    // Sum of every active bucket's weight; used both to decide whether
    // there's anything to ratio between (totalWeight === 0 means every
    // weight is off) and, below, as the amount subtracted from a winning
    // bucket's credit each round.
    const totalWeight = buckets.reduce((s, b) => s + b.weight, 0);
    const remainingSlots = Math.max(0, slotCount);

    let emitted;
    let supplyStatus;

    // No categories/other are weighted at all: fall back to just filling
    // slots with whatever unclassified "other" videos exist, in original
    // order, since there's no ratio to compute.
    if (totalWeight === 0) {
      const fallback = classified
        .filter((p) => p.bucket === "other")
        .map((p) => p.candidate);
      emitted = fallback.slice(0, remainingSlots);
      supplyStatus = {};
      // Same correctness requirement as the weighted branch below: if
      // there simply aren't enough "other" candidates to fill every
      // slot, that must be reported so content-entry.js still tries to
      // fetch more — otherwise this branch would ALSO silently shrink
      // the visible video count with no way to recover.
      if (emitted.length < remainingSlots) {
        supplyStatus.other = remainingSlots - emitted.length;
      }
    } else {
      // Weighted round-robin "lottery": give every bucket a fresh credit
      // counter and a cursor (idx) into its own items list.
      buckets.forEach((b) => {
        b.credit = 0;
        b.idx = 0;
      });
      supplyStatus = {};
      emitted = [];

      // Keep picking winners until either every requested slot is filled
      // or every bucket has run out of videos to offer.
      while (emitted.length < remainingSlots && buckets.some((b) => b.idx < b.items.length)) {
        // Every bucket earns credit equal to its own weight this round —
        // higher-weight categories accumulate credit faster, which is
        // what makes them win more often over many rounds.
        buckets.forEach((b) => {
          b.credit += b.weight;
        });
        // Pick the bucket with the highest credit this round. Ties are
        // broken by `priority` (lower = earlier-defined category wins),
        // so the outcome is deterministic instead of depending on object
        // iteration order.
        let selected = null;
        for (const b of buckets) {
          if (
            selected === null ||
            b.credit > selected.credit ||
            (b.credit === selected.credit && b.priority < selected.priority)
          ) {
            selected = b;
          }
        }
        // The winning bucket still has videos left: emit its next one
        // and advance its cursor.
        if (selected.idx < selected.items.length) {
          emitted.push(selected.items[selected.idx]);
          selected.idx += 1;
          // The winning bucket is out of videos even though it won the
          // credit race — record that this category came up short so
          // supply.js knows to go fetch more of it.
        } else {
          // STRICT RATIO: the bucket that is owed the next slot has no
          // video left. Handing the slot to another bucket would skew the
          // mix away from the dial, so stop here: the sequence emitted so
          // far is exactly proportional, everything past it stays hidden,
          // and supplyStatus tells the caller which bucket to refill.
          // Report how many more videos this bucket owes for the dial to
          // be met over the requested slots (at least 1).
          supplyStatus[selected.id] = Math.max(
            1,
            Math.ceil((remainingSlots * selected.weight) / totalWeight) - selected.idx
          );
          break;
        }
        // Knock the winner's credit down by the combined weight of every
        // bucket (not just its own). Over many rounds this is what
        // produces a proportional interleave: a bucket with double the
        // weight of another builds credit twice as fast, so it wins
        // roughly twice as often, without ever "hogging" two wins in a
        // row for no reason.
        selected.credit -= totalWeight;
      }

      // The loop can also end short of remainingSlots WITHOUT a starved
      // winner — e.g. two equally-weighted buckets with exactly matched,
      // limited supply run dry in the same round, so every iteration was
      // a successful emission. supplyStatus would then stay `{}` while
      // fewer videos than slots are shown. Under the strict-ratio rule
      // showing fewer videos is allowed, but the caller must still be
      // told supply ran out, so flag every exhausted bucket here.
      if (emitted.length < remainingSlots && Object.keys(supplyStatus).length === 0) {
        buckets.forEach((b) => {
          if (b.idx >= b.items.length) {
            supplyStatus[b.id] = supplyStatus[b.id] || 1;
          }
        });
      }
    }

    // Anything classified but not chosen by the lottery, plus anything
    // explicitly blocked, should be hidden from the page — the adapter
    // uses this list to know which cards to hide rather than reorder.
    const emittedIds = new Set(emitted.map((c) => c.videoId));
    const hiddenVideoIds = blocked
      .map((p) => p.candidate.videoId)
      .concat(
        classified
          .filter((p) => !emittedIds.has(p.candidate.videoId))
          .map((p) => p.candidate.videoId)
      );

    // hiddenVideoIds/supplyStatus tell the caller what to hide and which
    // categories are running short.
    return {
      orderedVideoIds: emitted.map((c) => c.videoId),
      hiddenVideoIds,
      supplyStatus,
    };
  }

  // Public surface of this file: the rest of the extension only ever
  // calls core.composer.compose(...).
  core.composer = { compose };
})(globalThis);

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.__Ratio;
}
