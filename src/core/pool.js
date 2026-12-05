/**
 * pool.js — remembers scraped video candidates per page surface, with
 * dedup by videoId. One job: an append-only, de-duplicated per-surface
 * memory. No DOM, no matching.
 *
 * Preconditions: addCandidates takes a surface name and an iterable of
 * candidates with `videoId`. Postconditions: getPool returns
 * first-seen order; filterLive keeps only candidates whose videoId is in `liveIds`.
 * None of these throw for well-formed args.
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  /**
   * @typedef {Object} Candidate
   * @property {string} videoId
   * @property {string} [title]
   * @property {string} [description]
   * @property {string} [channelName]
   */

  function createPool() {
    /** @type {Map<string, Map<string, Candidate>>} */
    const bySurface = new Map();
    /** @type {Map<string, string[]>} */
    const orderBySurface = new Map();

    function ensureSurface(surface) {
      if (!bySurface.has(surface)) {
        bySurface.set(surface, new Map());
        orderBySurface.set(surface, []);
      }
      return bySurface.get(surface);
    }

    // First-seen copy wins; missing/invalid entries are skipped.
    function addCandidates(surface, candidates) {
      const map = ensureSurface(surface);
      const order = orderBySurface.get(surface);
      for (const candidate of candidates) {
        if (!candidate || candidate.videoId == null) continue;
        if (!map.has(candidate.videoId)) {
          map.set(candidate.videoId, candidate);
          order.push(candidate.videoId);
        }
      }
    }

    function getPool(surface) {
      const map = bySurface.get(surface);
      const order = orderBySurface.get(surface);
      if (!map || !order) return [];
      return order.map((id) => map.get(id));
    }

    function clearSurface(surface) {
      bySurface.delete(surface);
      orderBySurface.delete(surface);
    }

    return { addCandidates, getPool, clearSurface };
  }

  // The pool remembers everything ever seen, but only rendered cards can
  // be shown/hidden; composing over stale entries spends slots on videos
  // that are gone, so a refreshed feed would end up fully hidden.
  function filterLive(candidates, liveIds) {
    return candidates.filter((c) => c && liveIds.has(c.videoId));
  }

  core.pool = { createPool, filterLive };
})(globalThis);

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.__Ratio;
}
