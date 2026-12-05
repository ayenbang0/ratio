/**
 * supply.js - the "go get more videos" logic. ONE job: harvest YouTube's own
 * feed by scrolling to trigger infinite-scroll until the caller's onProgress
 * reports the deficit filled.
 * Contract: never moves the user's scroll position (save/restore in a
 * finally); never reloads or navigates the page; never throws for missing
 * DOM; no-ops when deficitStatus is empty.
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  const SCROLL_PASSES = 5;
  const SCROLL_WAIT_MS = 400;

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // One scroll pass: harvest cards the pool has not seen yet. Cards whose
  // extractor fails (mid-mutation DOM) are skipped, never fatal.
  function harvestNew(containerEl, cardSelector, extractCandidate, seen) {
    let cardEls;
    try {
      cardEls = containerEl.querySelectorAll(cardSelector);
    } catch (e) {
      // Container detached mid-scroll: treat as no new cards this pass.
      return [];
    }
    const fresh = [];
    cardEls.forEach((el) => {
      let candidate = null;
      try {
        candidate = extractCandidate(el);
      } catch (e) {
        // Hostile half-rendered card: skip it, the next pass retries.
        return;
      }
      if (!candidate || candidate.videoId == null) return;
      if (seen.has(candidate.videoId)) return;
      seen.add(candidate.videoId);
      fresh.push(candidate);
    });
    return fresh;
  }

  async function checkDone(onProgress) {
    if (!onProgress) return null;
    // A throwing progress callback must not kill the scroll loop; the worst
    // case is one extra pass. Total callbacks (composer over cached pool)
    // do not throw - this guards caller-side wiring only.
    try {
      const progress = await onProgress();
      return progress || null;
    } catch (e) {
      return null;
    }
  }

  async function runSupplyPipeline({
    surface,
    deficitStatus,
    pool,
    containerEl,
    extractCandidate,
    cardSelector,
    onProgress,
  }) {
    if (!deficitStatus || Object.keys(deficitStatus).length === 0) return;
    if (!containerEl || typeof containerEl.querySelectorAll !== 'function') return;

    // Seed seen from the existing pool so the first pass doesn't recount
    // on-screen cards as "new".
    const seen = new Set();
    for (const c of pool.getPool(surface) || []) {
      if (c && c.videoId != null) seen.add(c.videoId);
    }

    const scroller = document.scrollingElement || document.documentElement;
    const savedTop = scroller ? scroller.scrollTop : 0;

    try {
      for (let i = 0; i < SCROLL_PASSES; i++) {
        await sleep(SCROLL_WAIT_MS);
        if (scroller) scroller.scrollTop = scroller.scrollHeight;
        const fresh = harvestNew(containerEl, cardSelector, extractCandidate, seen);
        if (fresh.length > 0) pool.addCandidates(surface, fresh);
        if ((await checkDone(onProgress))?.done === true) break;
      }
    } finally {
      // Always restore the user's scroll position.
      if (scroller) scroller.scrollTop = savedTop;
    }
  }

  core.supply = { runSupplyPipeline };
})(globalThis);

if (typeof module !== 'undefined' && module.exports) {
  module.exports = globalThis.__Ratio;
}
