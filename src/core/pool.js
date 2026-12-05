/*
 * pool.js — the "remember what we've seen" file.
 *
 * What this file is for: as the user scrolls through YouTube (home page,
 * search results, the sidebar next to a video, or Shorts), the extension's
 * content script keeps scraping newly-loaded videos off the page. Those
 * scraped videos are called "candidates". This file is where those
 * candidates get collected into a "pool" — one running list per page
 * "surface" (e.g. "home", "search", "watchSidebar", "shorts") — with
 * automatic de-duplication, so that if the same video appears twice (e.g.
 * because YouTube re-renders it, or the user scrolls up and down) it's only
 * remembered once. It also supports saving the whole pool out to a plain
 * object (serializing) and loading it back in (hydrating), which is how the
 * extension keeps its memory of what it has seen across page reloads.
 *
 * Like the other core files, this attaches its export to the shared
 * `globalThis.__Ratio.core.pool` namespace object so plain <script>-tag
 * files can use it without any import system.
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  // createPool(): factory function that builds one independent, fresh
  // "pool" — a self-contained tracker of scraped video candidates, grouped
  // by page surface, with deduplication. Each call to `createPool()` makes
  // its own private storage (the `bySurface`/`orderBySurface` maps below
  // live only inside this one call, thanks to JavaScript closures), so
  // multiple independent pools could exist without interfering with each
  // other if the extension ever needed more than one.
  // Parameters: none.
  // Returns: an object with methods for adding candidates, reading them
  // back out, clearing a surface, and saving/loading the whole pool
  // (`addCandidates`, `getPool`, `clearSurface`, `serializeAll`,
  // `hydrateAll` — see each below).
  function createPool() {
    // `bySurface` is a "map of maps": the outer key is the page surface
    // name (like "home" or "shorts"), and the value is another map from a
    // video's ID to its full candidate object. Using a video ID as the key
    // is what makes de-duplication automatic — a Map can only hold one
    // value per key, so adding the same video ID twice just overwrites (or,
    // as written below, is skipped) rather than creating a duplicate entry.
    /** @type {Map<string, Map<string, Object>>} */
    const bySurface = new Map();
    // `orderBySurface` remembers, per surface, the *order* in which video
    // IDs were first added. Maps in JavaScript do preserve insertion order
    // for their own keys, but this separate array is used so the original
    // add-order can be produced as a plain list (see `getPool` and
    // `serializeAll`) without relying on iterating the Map directly.
    /** @type {Map<string, string[]>} */
    const orderBySurface = new Map();

    // ensureSurface(surface): internal helper that makes sure a given
    // surface has its storage set up (a Map for candidates, an array for
    // their order) before anything tries to read or write to it, creating
    // both fresh and empty the first time a surface is seen.
    // Parameters: `surface` — the surface name string (e.g. "home").
    // Returns: the Map of videoId -> candidate for that surface (creating
    // it first if this is the first time this surface has been used).
    function ensureSurface(surface) {
      if (!bySurface.has(surface)) {
        bySurface.set(surface, new Map());
        orderBySurface.set(surface, []);
      }
      return bySurface.get(surface);
    }

    // addCandidates(surface, candidates): adds a batch of newly-scraped
    // video candidates to a given surface's pool, silently skipping any
    // that are missing/invalid or already present (deduplication by video
    // ID). This is the main way new videos get remembered.
    // Parameters: `surface` — the surface name string these candidates came
    // from (e.g. "home"); `candidates` — an array of scraped candidate
    // objects, each expected to have a `videoId` field.
    // Returns: nothing (it mutates the pool's internal storage directly).
    function addCandidates(surface, candidates) {
      const map = ensureSurface(surface);
      const order = orderBySurface.get(surface);
      for (const candidate of candidates) {
        // Skip anything that isn't a usable candidate object, or has no
        // video ID to key on.
        if (!candidate || candidate.videoId == null) continue;
        // Only add if this video ID hasn't been seen before on this
        // surface — this is the deduplication step. If it's already in the
        // map, it's ignored (the first-seen copy is kept, not overwritten).
        if (!map.has(candidate.videoId)) {
          map.set(candidate.videoId, candidate);
          order.push(candidate.videoId);
        }
      }
    }

    // getPool(surface): reads back every candidate remembered so far for
    // one surface, in the order they were first added.
    // Parameters: `surface` — the surface name string to look up.
    // Returns: an array of candidate objects in first-added order, or an
    // empty array if nothing has been added for that surface yet.
    function getPool(surface) {
      const map = bySurface.get(surface);
      const order = orderBySurface.get(surface);
      if (!map || !order) return [];
      return order.map((id) => map.get(id));
    }

    // clearSurface(surface): forgets everything remembered for one surface
    // — used, for example, when the user navigates away and the extension
    // wants a clean slate for that area of the page.
    // Parameters: `surface` — the surface name string to clear.
    // Returns: nothing.
    function clearSurface(surface) {
      bySurface.delete(surface);
      orderBySurface.delete(surface);
    }

    // serializeAll(): converts the entire pool (every surface, every
    // remembered candidate) into a plain, JSON-friendly object so it can be
    // written to storage (e.g. `chrome.storage`) and later restored with
    // `hydrateAll`. Plain objects/arrays are used here (rather than Maps)
    // because Maps cannot be directly saved as JSON.
    // Parameters: none.
    // Returns: an object shaped like `{ surfaces: { <surfaceName>: { order:
    // [videoId, ...], candidates: [candidateObj, ...] } } }`.
    function serializeAll() {
      const surfaces = {};
      for (const [surface, order] of orderBySurface.entries()) {
        const map = bySurface.get(surface);
        surfaces[surface] = {
          // `.slice()` makes a copy of the order array so the saved
          // snapshot can't accidentally be mutated later by changes to the
          // live pool.
          order: order.slice(),
          candidates: order.map((id) => map.get(id)),
        };
      }
      return { surfaces };
    }

    // hydrateAll(obj): the reverse of `serializeAll` — takes a previously
    // saved plain object (e.g. loaded back from `chrome.storage`) and
    // re-populates this pool's in-memory Maps from it. This is how the
    // extension "remembers" what it had already scraped across a page
    // reload rather than starting from zero every time.
    // Parameters: `obj` — the object previously produced by
    // `serializeAll()` (or `undefined`/`null`/malformed data, which is
    // safely ignored).
    // Returns: nothing.
    function hydrateAll(obj) {
      // Guard against missing or malformed saved data.
      if (!obj || !obj.surfaces) return;
      for (const [surface, data] of Object.entries(obj.surfaces)) {
        if (!data || !Array.isArray(data.candidates)) continue;
        // Reuse `addCandidates` so the same deduplication rules apply when
        // loading saved data as when adding freshly scraped candidates.
        addCandidates(surface, data.candidates);
      }
    }

    // The object returned by `createPool()` — this is the public interface
    // callers actually use; the Maps and `ensureSurface` above stay private
    // to this closure.
    return {
      addCandidates,
      getPool,
      clearSurface,
      serializeAll,
      hydrateAll,
    };
  }

  // The final `core.pool` object exposes just the `createPool` factory so
  // other scripts can call `__Ratio.core.pool.createPool()` to get a new
  // pool instance.
  // filterLive(candidates, liveIds): pure helper. The pool remembers every
  // video ever seen on a surface, but only videos still rendered on the
  // page can be shown or hidden. Composing over entries that are gone
  // wastes slots on them (a refreshed feed then ends up fully hidden), so
  // callers keep only candidates whose videoId is in `liveIds` (a Set).
  function filterLive(candidates, liveIds) {
    return candidates.filter((c) => c && liveIds.has(c.videoId));
  }

  core.pool = {
    createPool,
    filterLive,
  };
})(globalThis);

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.__Ratio;
}
