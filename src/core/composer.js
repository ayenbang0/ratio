/**
 * composer.js — the "ratio dial" math. Given videos already classified
 * into buckets plus how many slots the page has, decides which videos to
 * show, in what order, so the mix matches the user's per-category weights.
 * One job: weighted round-robin scheduling over plain data. No DOM, no
 * platform specifics. Strict: a starved bucket's slot stays empty (and is
 * reported) rather than padding with the wrong category.
 *
 * Pool entry: `{candidate, bucket: "blocked"|"category"|"other",
 * categoryId?}`. Profile: `{categories: [{id, weight}], otherWeight}`.
 * Preconditions: pool is an array; profile has categories/otherWeight.
 * Postconditions: returns `{orderedVideoIds, hiddenVideoIds,
 * supplyStatus}`; blocked ids are always hidden, never ordered; every
 * non-emitted classified id is hidden; supplyStatus maps bucket id ->
 * videos still owed (>= 1) whenever fewer than requested slots emitted.
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  function compose(pool, profile, slotCount) {
    const remainingSlots = Number.isFinite(slotCount) ? Math.max(0, Math.floor(slotCount)) : 0;
    const categories = (profile && profile.categories) || [];
    const otherWeight = (profile && profile.otherWeight) || 0;

    // Single pass: blocked aside; the rest stays in pool order as
    // `classified`, with per-category item lists collected alongside.
    // Entries with an unknown bucket (or a category id no bucket is built
    // for) ride along in `classified` so they end up hidden, never shown.
    const blocked = [];
    const classified = [];
    const itemsByCategory = new Map();
    const otherItems = [];
    for (const p of pool || []) {
      if (!p || !p.candidate) continue;
      if (p.bucket === "blocked") {
        blocked.push(p);
        continue;
      }
      classified.push(p);
      if (p.bucket === "category") {
        let list = itemsByCategory.get(p.categoryId);
        if (!list) itemsByCategory.set(p.categoryId, (list = []));
        list.push(p.candidate);
      } else if (p.bucket === "other") {
        otherItems.push(p.candidate);
      }
    }

    // One bucket per dialed-up category, plus "other" when dialed up.
    // Priority (category order) breaks credit ties deterministically.
    const buckets = [];
    categories.forEach((category, i) => {
      if (category.weight > 0) {
        buckets.push({
          id: category.id,
          priority: i,
          weight: category.weight,
          items: itemsByCategory.get(category.id) || [],
        });
      }
    });
    if (otherWeight > 0) {
      buckets.push({ id: "other", priority: categories.length, weight: otherWeight, items: otherItems });
    }

    const totalWeight = buckets.reduce((s, b) => s + b.weight, 0);
    let emitted;
    let supplyStatus;

    // No dial at all: fill from "other" in order; still report shortfall
    // so callers try to fetch more instead of silently shrinking the feed.
    if (totalWeight === 0) {
      emitted = otherItems.slice(0, remainingSlots);
      supplyStatus = {};
      if (emitted.length < remainingSlots) {
        supplyStatus.other = remainingSlots - emitted.length;
      }
    } else {
      supplyStatus = {};
      emitted = [];
      for (const b of buckets) {
        b.credit = 0;
        b.idx = 0;
      }
      while (emitted.length < remainingSlots && buckets.some((b) => b.idx < b.items.length)) {
        for (const b of buckets) b.credit += b.weight;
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
        if (selected.idx < selected.items.length) {
          emitted.push(selected.items[selected.idx]);
          selected.idx += 1;
        } else {
          // STRICT RATIO: the owed bucket is dry. Stop and report what it
          // still owes instead of padding with another bucket's videos.
          supplyStatus[selected.id] = Math.max(
            1,
            Math.ceil((remainingSlots * selected.weight) / totalWeight) - selected.idx
          );
          break;
        }
        selected.credit -= totalWeight;
      }
      // Loop can end short without a starved winner (buckets draining on
      // the same round): flag every exhausted bucket so the caller still
      // knows supply ran out and backfills instead of showing fewer cards.
      if (emitted.length < remainingSlots && Object.keys(supplyStatus).length === 0) {
        for (const b of buckets) {
          if (b.idx >= b.items.length) supplyStatus[b.id] = supplyStatus[b.id] || 1;
        }
      }
    }

    const emittedIds = new Set(emitted.map((c) => c.videoId));
    const hiddenVideoIds = blocked
      .map((p) => p.candidate.videoId)
      .concat(
        classified.filter((p) => !emittedIds.has(p.candidate.videoId)).map((p) => p.candidate.videoId)
      );

    return { orderedVideoIds: emitted.map((c) => c.videoId), hiddenVideoIds, supplyStatus };
  }

  core.composer = { compose };
})(globalThis);

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.__Ratio;
}
