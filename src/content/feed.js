// One job: recompose the feed — hide/show/reorder cards and orchestrate
// targeted-supply plus the scroll pipeline.
// Contract: `recompose(containerEl)` hides blocked cards, shows the rest,
// and reorders to the composed order; when the composed result reports a
// deficit it runs one rate-limited supply pass (max 6 per surface visit,
// 5s cooldown after progress, 60s when nothing new was found); the page is
// never reloaded - missing videos are injected as synthetic cards. Observation
// and debounce live in `content.observe`; reorder mutations are discarded
// via takeRecords() so a recompose never re-triggers itself. A disabled
// surface (or paused settings) un-hides everything and removes synthetics.
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const content = (ns.content = ns.content || {});

  function cores() {
    return ns.core || {};
  }

  // Preconditions: none. Postconditions: total videos still owed across buckets.
  function sumDeficit(status) {
    let n = 0;
    for (const k of Object.keys(status || {})) n += status[k] || 0;
    return n;
  }

  // Preconditions: containerEl attached; extraIds optionally holds fetched
  // ids not yet in the DOM. Postconditions: pool entries restricted to
  // videos actually on the page (plus extraIds), each with its bucket.
  // Composing over stale pool entries would spend slots on videos that no
  // longer exist and leave a refreshed feed fully hidden.
  function buildClassifiedPool(containerEl, extraIds) {
    const state = content.state;
    const { pool, surface, profile } = state;
    const { pool: poolModule, ruleEngine } = cores();
    const live = content.dom.collectRenderedIds(containerEl, state.adapter, surface);
    if (extraIds) extraIds.forEach((id) => live.add(id));
    return poolModule.filterLive(pool.getPool(surface), live).map((candidate) => {
      const cls = ruleEngine.classify(candidate, profile);
      return { candidate, bucket: cls.bucket, categoryId: cls.categoryId };
    });
  }

  // Single helper behind every "count cards, classify, compose" site
  // (recompose, supply re-check, scroll onProgress, cooldown accounting).
  // lets composer.compose throw: each caller keeps its original fallback.
  // Preconditions: containerEl attached. Postconditions: { result,
  // classified } for `count` baseline slots.
  function composeWithCount(containerEl, count) {
    const state = content.state;
    const classified = buildClassifiedPool(containerEl);
    return { result: cores().composer.compose(classified, state.profile, count), classified };
  }

  // Preconditions: el is a native (non-synthetic) card. Postconditions:
  // opt-in training signals for blocked cards only; never throws.
  function maybeTrainCard(el, candidate, classification) {
    const state = content.state;
    const feedback = cores().feedback || null;
    if (!feedback || !state.settings) return;
    const train = state.settings.trainSignals || {};
    if (!train.enabled) return;
    if (classification && classification.bucket === 'blocked') {
      if (!train.notInterested && !train.dontRecommendChannel && !train.removeFromHistory) return;
      // History surface uses remove-from-history; feeds use not-interested.
      try {
        feedback.enqueueDismiss(state.adapter, el, candidate, classification, state.settings, state.profile);
      } catch (_e) {
        /* Training must never break the feed sweep. */
      }
    }
  }

  // Preconditions: none. Postconditions: up to 8 fetched candidates
  // injected as synthetic cards and true when the deficit fetch produced
  // anything (even when the page already showed it all, mirroring the
  // original "pool grew, just recompose" path). Never re-entered.
  async function fillWithTargetedSupply(containerEl, deficitStatus, baselineSlots) {
    const state = content.state;
    const targetedSupply = cores().targetedSupply || null;
    if (state.fillInFlight) return false;
    if (!targetedSupply || !state.adapter.createCard || !state.adapter.insertCard) return false;
    state.fillInFlight = true;
    state.composing = true;
    try {
      let fetched = [];
      try {
        fetched = await targetedSupply.fetchTargetedCandidates(
          state.profile, deficitStatus, state.pool, state.surface
        );
      } catch (e) {
        console.warn('[Ratio] targeted fill failed', e);
        fetched = []; // Search refused: fall through to the scroll pipeline.
      }
      if (!fetched.length) return false;
      try {
        state.pool.addCandidates(state.surface, fetched);
      } catch (_e) {
        /* Pool keeps old entries; compose still sees the fetched ids. */
      }
      const reclassified = buildClassifiedPool(containerEl, fetched.map((c) => c.videoId));
      let result;
      try {
        result = cores().composer.compose(reclassified, state.profile, baselineSlots);
      } catch (e) {
        console.warn('[Ratio] targeted fill failed', e);
        return false;
      }
      const alreadyOnPage = content.dom.collectRenderedIds(
        containerEl, state.adapter, state.surface
      );
      const toInject = [];
      for (const id of result.orderedVideoIds) {
        if (alreadyOnPage.has(id)) continue;
        const entry = reclassified.find((p) => p.candidate.videoId === id);
        if (entry) toInject.push(entry.candidate);
        if (toInject.length >= 8) break;
      }
      if (!toInject.length) {
        // Pool grew but page already shows them after scroll; just recompose.
        recompose(containerEl);
        return true;
      }
      content.dom.removeExistingSynthetics(containerEl);
      for (const cand of toInject) {
        try {
          const node = state.adapter.createCard(cand, state.surface, containerEl);
          if (node) state.adapter.insertCard(containerEl, node);
        } catch (e) {
          console.warn('[Ratio] targeted fill failed', e); // One bad card must not block the rest.
        }
      }
      recompose(containerEl);
      return true;
    } finally {
      state.composing = false;
      state.fillInFlight = false;
    }
  }

  // Preconditions: state.settings/profile loaded. Postconditions: visible
  // cards match the composed order with blocked cards hidden; on deficit
  // one supply pass runs asynchronously while flags stay set so later
  // mutations replay instead of overlapping.
  function recompose(containerEl) {
    const state = content.state;
    const { settings, profile, surface, adapter } = state;
    const dom = content.dom;
    if (!profile || !settings) return;
    if (!content.session.isSurfaceEnabled(surface)) {
      // Surface disabled: reveal everything we hid, remove synthetics.
      dom.removeExistingSynthetics(containerEl);
      for (const el of dom.queryAll(containerEl, adapter.getCardSelector(surface))) {
        dom.showCard(adapter, el);
      }
      return;
    }
    state.composing = true;
    try {
      const { cardEls, fresh } = dom.extractFromContainer(containerEl, adapter, surface);
      try {
        state.pool.addCandidates(surface, fresh);
      } catch (_e) {
        /* Pool keeps old entries; classification still covers live ids. */
      }
      const baselineSlots = Math.max(cardEls.length, 1);
      let composed;
      try {
        composed = composeWithCount(containerEl, baselineSlots);
      } catch (_e) {
        return; // Composer refused: leave the page as-is this round.
      }
      const { result, classified } = composed;
      const hiddenSet = new Set(result.hiddenVideoIds);
      const classifiedById = new Map();
      for (const p of classified) classifiedById.set(p.candidate.videoId, p);
      cardEls.forEach((el) => {
        let c = null;
        try {
          c = adapter.extractCandidate(el);
        } catch (_e) {
          c = null;
        }
        const id = c && c.videoId;
        if (id && hiddenSet.has(id)) {
          dom.hideCard(adapter, el);
          const cls = classifiedById.get(id);
          if (c && cls) maybeTrainCard(el, c, cls);
        } else {
          dom.showCard(adapter, el);
        }
      });
      try {
        adapter.reorderCards(containerEl, result.orderedVideoIds);
      } catch (_e) {
        /* Order unchanged: hide/show above already applied. */
      }
      const hasDeficit = result.supplyStatus && Object.keys(result.supplyStatus).length > 0;
      // Strict ratio makes a deficit a steady state for most feeds, so the
      // supply work (search fetches, forced scrolling) is rate-limited:
      // a cooldown after every run (long when nothing new was found) and
      // a cap per surface visit.
      const supplyAllowed = Date.now() >= state.supplyCooldownUntil &&
        state.supplyRuns < state.MAX_SUPPLY_RUNS;
      if (hasDeficit && supplyAllowed && !state.supplyInFlight && !state.fillInFlight) {
        state.supplyInFlight = true;
        state.supplyRuns++;
        const deficitBefore = sumDeficit(result.supplyStatus);
        (async () => {
          try {
            // 1) Targeted fetch + inject first (exact-ratio, no jank).
            try {
              await fillWithTargetedSupply(containerEl, result.supplyStatus, baselineSlots);
            } catch (e) {
              console.warn('[Ratio] targeted fill failed', e); // Fall through to the scroll pipeline.
            }
            // 2) Re-check; fall back to scroll pipeline for residual deficit.
            let recheck;
            try {
              const count = dom.extractFromContainer(containerEl, adapter, surface).cardEls.length ||
                baselineSlots;
              recheck = composeWithCount(containerEl, count).result;
            } catch (_e) {
              recheck = { supplyStatus: {} };
            }
            if (Object.keys(recheck.supplyStatus || {}).length === 0) return;
            // Skip scroll entirely if targeted fill already resolved most —
            // still run scroll once to harvest native supply when needed.
            await cores().supply.runSupplyPipeline({
              surface,
              deficitStatus: recheck.supplyStatus,
              pool: state.pool,
              containerEl,
              extractCandidate: adapter.extractCandidate,
              cardSelector: adapter.getCardSelector(surface),
              onProgress: () => {
                recompose(containerEl);
                let inner;
                try {
                  const count = dom.extractFromContainer(containerEl, adapter, surface).cardEls.length ||
                    baselineSlots;
                  inner = composeWithCount(containerEl, count).result;
                } catch (_e) {
                  return { done: true }; // Composer refused: stop scrolling.
                }
                return { done: Object.keys(inner.supplyStatus || {}).length === 0 };
              },
            });
          } finally {
            // Short cooldown only if the run actually reduced the owed
            // videos; growing the pool alone proves nothing (a forced
            // scroll loads cards of every bucket).
            let deficitAfter = deficitBefore;
            try {
              const cnt = Math.max(
                dom.extractFromContainer(containerEl, adapter, surface).cardEls.length, 1
              );
              deficitAfter = sumDeficit(composeWithCount(containerEl, cnt).result.supplyStatus);
            } catch (_e) {
              /* Keep deficitBefore: idle (long) cooldown. */
            }
            state.supplyCooldownUntil =
              Date.now() + (deficitAfter < deficitBefore ? state.SUPPLY_COOLDOWN_MS : state.SUPPLY_IDLE_COOLDOWN_MS);
            state.supplyInFlight = false;
            if (state.pendingRecompose) {
              state.pendingRecompose = false;
              content.observe.scheduleRecompose(containerEl);
            }
          }
        })();
      }
    } finally {
      state.composing = false;
      // reorderCards moves every card, which the container observer reports
      // as childList mutations. Without discarding them, each recompose
      // schedules the next one forever (and re-runs the supply scroll).
      try {
        if (state.containerObserver) state.containerObserver.takeRecords();
      } catch (_e) {
        /* No records to discard. */
      }
    }
  }
  content.feed = {
    buildClassifiedPool,
    composeWithCount,
    fillWithTargetedSupply,
    recompose,
  };
})(globalThis);
