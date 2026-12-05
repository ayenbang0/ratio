/**
 * supply.js — the "go get more videos" logic. Scrolls to trigger YouTube's
 * own infinite-scroll, then (only if the caller explicitly opts in via
 * reloadEligible, wired to settings.autoReload) reloads up to 3x with
 * backoff. Scroll position is saved/restored so the pipeline never hijacks
 * the user's place on the page. All sessionStorage access is guarded.
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  function safeGet(key) {
    try {
      return sessionStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function safeSet(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch (e) {}
  }

  function safeRemove(key) {
    try {
      sessionStorage.removeItem(key);
    } catch (e) {}
  }

  async function runSupplyPipeline({
    surface,
    deficitStatus,
    pool,
    containerEl,
    extractCandidate,
    cardSelector,
    reloadEligible,
    onProgress,
  }) {
    if (!deficitStatus || Object.keys(deficitStatus).length === 0) return;

    // Seed seen from the existing pool so the first pass doesn't recount
    // on-screen cards as "new".
    const seen = new Set();
    try {
      const existing = pool.getPool(surface) || [];
      for (const c of existing) if (c && c.videoId != null) seen.add(c.videoId);
    } catch (e) {}

    const scroller = document.scrollingElement || document.documentElement;
    const savedTop = scroller ? scroller.scrollTop : 0;

    try {
      for (let i = 0; i < 5; i++) {
        await new Promise((r) => setTimeout(r, 400));
        try {
          if (scroller) scroller.scrollTop = scroller.scrollHeight;
        } catch (e) {}
        let cardEls = [];
        try {
          cardEls = containerEl.querySelectorAll(cardSelector);
        } catch (e) {
          break;
        }
        const newOnes = [];
        cardEls.forEach((el) => {
          let candidate = null;
          try {
            candidate = extractCandidate(el);
          } catch (e) {}
          if (!candidate || candidate.videoId == null) return;
          if (seen.has(candidate.videoId)) return;
          seen.add(candidate.videoId);
          newOnes.push(candidate);
        });
        if (newOnes.length > 0) {
          try {
            pool.addCandidates(surface, newOnes);
          } catch (e) {}
        }
        let progress = null;
        try {
          progress = onProgress ? onProgress() : null;
          if (progress && typeof progress.then === "function") progress = await progress;
        } catch (e) {}
        if (progress && progress.done === true) {
          try {
            resetReloadBudget();
          } catch (e) {}
          break;
        }
      }
    } finally {
      // Always restore the user's scroll position.
      try {
        if (scroller) scroller.scrollTop = savedTop;
      } catch (e) {}
    }

    if (reloadEligible === true) {
      const count = parseInt(safeGet("ratio-reload-count") || "0", 10) || 0;
      if (count < 3) {
        // Truncate snapshot to avoid blowing the ~5MB sessionStorage quota
        // on long scroll histories with verbose descriptions.
        try {
          const full = pool.serializeAll();
          const surfaces = full.surfaces || {};
          const trimmed = { surfaces: {} };
          for (const [name, data] of Object.entries(surfaces)) {
            const candidates = Array.isArray(data.candidates) ? data.candidates.slice(-300) : [];
            trimmed.surfaces[name] = {
              order: (data.order || []).slice(-300),
              candidates: candidates.map((c) => ({
                videoId: c.videoId,
                title: String(c.title || "").slice(0, 200),
                description: String(c.description || "").slice(0, 500),
                channelName: String(c.channelName || "").slice(0, 120),
                channelId: c.channelId || null,
                url: c.url || "",
                durationSeconds: c.durationSeconds ?? null,
              })),
            };
          }
          safeSet("ratio-pool-snapshot", JSON.stringify(trimmed));
        } catch (e) {}
        safeSet("ratio-reload-count", String(count + 1));
        const backoff = [1500, 3000, 6000][count] || 6000;
        await new Promise((r) => setTimeout(r, backoff));
        try {
          location.reload();
        } catch (e) {}
        return;
      }
      return;
    }
  }

  function resetReloadBudget() {
    safeRemove("ratio-reload-count");
    safeRemove("ratio-pool-snapshot");
  }

  core.supply = { runSupplyPipeline, resetReloadBudget };
})(globalThis);

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.__Ratio;
}
