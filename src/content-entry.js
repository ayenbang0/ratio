// ============================================================================
// CONTENT SCRIPT ENTRY POINT — Ratio v1 shippable
// Surfaces gated by settings.surfaces; SPA re-detect on yt-navigate-finish;
// opt-in training signals via core.feedback; guaranteed fill via
// core.targetedSupply + adapter.createCard; scroll position preserved and
// auto-reload / auto-close strictly opt-in.
// ============================================================================
(function () {
  const ns = globalThis.__Ratio;
  const { model, storage, ruleEngine, composer, pool: poolModule, supply, platformAdapter } = ns.core;
  const feedback = ns.core.feedback || null;
  const targetedSupply = ns.core.targetedSupply || null;
  const adapter = platformAdapter.get('youtube');
  if (!adapter) return;

  let pool = poolModule.createPool();
  let settings = null;
  let profile = null;
  let surface = null;
  let composing = false;
  let debounceTimer = null;
  let containerObserver = null;
  let supplyInFlight = false;
  let fillInFlight = false;
  // Set when a mutation arrives while supply work is running.
  let pendingRecompose = false;
  function sumDeficit(status) {
    let n = 0;
    for (const k of Object.keys(status || {})) n += status[k] || 0;
    return n;
  }
  // Supply rate limiting (see recompose): per-surface-visit run cap and
  // cooldowns, so a permanent strict-ratio deficit cannot scroll/fetch forever.
  const MAX_SUPPLY_RUNS = 6;
  const SUPPLY_COOLDOWN_MS = 5000;
  const SUPPLY_IDLE_COOLDOWN_MS = 60000;
  let supplyRuns = 0;
  let supplyCooldownUntil = 0;

  function isSurfaceEnabled(name) {
    if (!settings || settings.paused) return false;
    const surfaces = (settings && settings.surfaces) || {};
    // Unknown/new surfaces default OFF except the three legacy ones.
    if (name === 'home' || name === 'search' || name === 'watchSidebar') {
      return surfaces[name] !== false;
    }
    return surfaces[name] === true;
  }

  // Ids of every video currently rendered in the container (native cards
  // plus Ratio's own injected placeholders). The pool accumulates every
  // video ever seen on a surface, but only a video that is in the DOM can
  // be shown or hidden. Composing over stale pool entries spends slots on
  // videos that no longer exist, so a refreshed feed ends up fully hidden.
  function liveVideoIds(containerEl) {
    const ids = new Set();
    try {
      containerEl.querySelectorAll(adapter.getCardSelector(surface)).forEach((el) => {
        try {
          const c = adapter.extractCandidate(el);
          if (c) ids.add(c.videoId);
        } catch (e) {}
      });
      containerEl.querySelectorAll('[data-ratio-synthetic]').forEach((el) => {
        const id = el.getAttribute('data-ratio-video-id');
        if (id) ids.add(id);
      });
    } catch (e) {}
    return ids;
  }

  // `extraIds` lets the targeted-supply step compose over freshly fetched
  // candidates that are about to be injected but are not in the DOM yet.
  function buildClassifiedPool(containerEl, extraIds) {
    const live = liveVideoIds(containerEl);
    if (extraIds) extraIds.forEach((id) => live.add(id));
    const raw = poolModule.filterLive(pool.getPool(surface), live);
    return raw.map((candidate) => {
      const cls = ruleEngine.classify(candidate, profile);
      return { candidate, bucket: cls.bucket, categoryId: cls.categoryId };
    });
  }

  function extractFromContainer(containerEl) {
    let cardEls = [];
    try {
      cardEls = Array.from(containerEl.querySelectorAll(adapter.getCardSelector(surface)));
    } catch (e) {
      cardEls = [];
    }
    const fresh = [];
    const validEls = [];
    for (const el of cardEls) {
      // Skip Ratio's own synthetic placeholders for baseline counting;
      // they are managed explicitly by the fill step below.
      try {
        if (el.hasAttribute && el.hasAttribute('data-ratio-synthetic')) continue;
      } catch (e) {}
      let c = null;
      try {
        c = adapter.extractCandidate(el);
      } catch (e) {}
      if (c) {
        fresh.push(c);
        validEls.push(el);
      }
    }
    return { cardEls: validEls, fresh, allEls: cardEls };
  }

  function surfaceAllowsTraining() {
    // History training only runs on the history surface or watch page.
    return true;
  }

  function maybeTrainCard(el, candidate, classification) {
    if (!feedback || !settings || !surfaceAllowsTraining()) return;
    const train = (settings.trainSignals) || {};
    if (!train.enabled) return;
    // Blocked cards: train when any negative signal is enabled.
    if (classification && classification.bucket === 'blocked') {
      if (!train.notInterested && !train.dontRecommendChannel && !train.removeFromHistory) return;
      // History surface uses remove-from-history; feeds use not-interested.
      try {
        feedback.enqueueDismiss(adapter, el, candidate, classification, settings, profile);
      } catch (e) {}
    }
  }

  function removeExistingSynthetics(containerEl) {
    try {
      const synths = containerEl.querySelectorAll('[data-ratio-synthetic]');
      synths.forEach((el) => el.remove());
    } catch (e) {}
  }

  async function fillWithTargetedSupply(containerEl, deficitStatus, baselineSlots) {
    if (fillInFlight) return false;
    if (!targetedSupply || !adapter.createCard) return false;
    fillInFlight = true;
    composing = true;
    try {
      let fetched = [];
      try {
        fetched = await targetedSupply.fetchTargetedCandidates(profile, deficitStatus, pool, surface);
      } catch (e) {
        fetched = [];
      }
      if (!fetched.length) return false;
      try {
        pool.addCandidates(surface, fetched);
      } catch (e) {}
      // Determine how many slots are still unfilled after re-classify.
      const reclassified = buildClassifiedPool(containerEl, fetched.map((c) => c.videoId));
      let result;
      try {
        result = composer.compose(reclassified, profile, baselineSlots);
      } catch (e) {
        return false;
      }
      const alreadyOnPage = new Set();
      try {
        containerEl.querySelectorAll(adapter.getCardSelector(surface)).forEach((el) => {
          try {
            const c = adapter.extractCandidate(el);
            if (c) alreadyOnPage.add(c.videoId);
          } catch (e) {}
        });
      } catch (e) {}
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
      removeExistingSynthetics(containerEl);
      for (const cand of toInject) {
        try {
          const node = adapter.createCard(cand);
          if (node) containerEl.appendChild(node);
        } catch (e) {}
      }
      recompose(containerEl);
      return true;
    } finally {
      composing = false;
      fillInFlight = false;
    }
  }

  function recompose(containerEl) {
    if (!profile || !settings) return;
    if (!isSurfaceEnabled(surface)) {
      // Surface disabled: reveal everything we hid, remove synthetics.
      try {
        removeExistingSynthetics(containerEl);
        const els = containerEl.querySelectorAll(adapter.getCardSelector(surface));
        els.forEach((el) => {
          try {
            adapter.showCard(el);
          } catch (e) {}
        });
      } catch (e) {}
      return;
    }
    composing = true;
    try {
      const { cardEls, fresh } = extractFromContainer(containerEl);
      try {
        pool.addCandidates(surface, fresh);
      } catch (e) {}
      const classified = buildClassifiedPool(containerEl);
      const baselineSlots = Math.max(cardEls.length, 1);
      let result;
      try {
        result = composer.compose(classified, profile, baselineSlots);
      } catch (e) {
        return;
      }
      const hiddenSet = new Set(result.hiddenVideoIds);
      const classifiedById = new Map();
      for (const p of classified) classifiedById.set(p.candidate.videoId, p);
      cardEls.forEach((el) => {
        let c = null;
        try {
          c = adapter.extractCandidate(el);
        } catch (e) {}
        const id = c && c.videoId;
        if (id && hiddenSet.has(id)) {
          try {
            adapter.hideCard(el);
          } catch (e) {}
          const cls = classifiedById.get(id);
          if (c && cls) maybeTrainCard(el, c, cls);
        } else {
          try {
            adapter.showCard(el);
          } catch (e) {}
        }
      });
      try {
        adapter.reorderCards(containerEl, result.orderedVideoIds);
      } catch (e) {}
      const hasDeficit = result.supplyStatus && Object.keys(result.supplyStatus).length > 0;
      // Strict ratio makes a deficit a steady state for most feeds, so the
      // supply work (search fetches, forced scrolling) is rate-limited:
      // a cooldown after every run (long when nothing new was found) and
      // a cap per surface visit.
      const supplyAllowed = Date.now() >= supplyCooldownUntil && supplyRuns < MAX_SUPPLY_RUNS;
      if (hasDeficit && supplyAllowed && !supplyInFlight && !fillInFlight) {
        supplyInFlight = true;
        supplyRuns++;
        const deficitBefore = sumDeficit(result.supplyStatus);
        (async () => {
          try {
            // 1) Targeted fetch + inject first (exact-ratio, no jank).
            let filled = false;
            try {
              filled = await fillWithTargetedSupply(containerEl, result.supplyStatus, baselineSlots);
            } catch (e) {}
            // 2) Re-check; fall back to scroll pipeline for residual deficit.
            let reclassified = buildClassifiedPool(containerEl);
            let recheck;
            try {
              const count = extractFromContainer(containerEl).cardEls.length || baselineSlots;
              recheck = composer.compose(reclassified, profile, count);
            } catch (e) {
              recheck = { supplyStatus: {} };
            }
            if (Object.keys(recheck.supplyStatus || {}).length === 0) {
              try {
                supply.resetReloadBudget();
              } catch (e) {}
              return;
            }
            // Skip scroll entirely if targeted fill already resolved most —
            // still run scroll once to harvest native supply when needed.
            await supply.runSupplyPipeline({
              surface,
              deficitStatus: recheck.supplyStatus,
              pool,
              containerEl,
              extractCandidate: adapter.extractCandidate,
              cardSelector: adapter.getCardSelector(surface),
              reloadEligible:
                !!settings.autoReload && (surface === 'home' || surface === 'search'),
              onProgress: () => {
                recompose(containerEl);
                let inner;
                try {
                  const count = extractFromContainer(containerEl).cardEls.length || baselineSlots;
                  const rc = buildClassifiedPool(containerEl);
                  inner = composer.compose(rc, profile, count);
                } catch (e) {
                  return { done: true };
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
              const cnt = Math.max(extractFromContainer(containerEl).cardEls.length, 1);
              deficitAfter = sumDeficit(
                composer.compose(buildClassifiedPool(containerEl), profile, cnt).supplyStatus
              );
            } catch (e) {}
            supplyCooldownUntil =
              Date.now() + (deficitAfter < deficitBefore ? SUPPLY_COOLDOWN_MS : SUPPLY_IDLE_COOLDOWN_MS);
            supplyInFlight = false;
            if (pendingRecompose) {
              pendingRecompose = false;
              scheduleRecompose(containerEl);
            }
          }
        })();
      } else if (!hasDeficit) {
        try {
          supply.resetReloadBudget();
        } catch (e) {}
      }
    } finally {
      composing = false;
      // reorderCards moves every card, which the container observer reports
      // as childList mutations. Without discarding them, each recompose
      // schedules the next one forever (and re-runs the supply scroll).
      try {
        if (containerObserver) containerObserver.takeRecords();
      } catch (e) {}
    }
  }

  function scheduleRecompose(containerEl) {
    if (composing || supplyInFlight || fillInFlight) {
      // Don't lose the mutation: recompose once the running work ends.
      pendingRecompose = true;
      return;
    }
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => recompose(containerEl), 250);
  }

  function disconnectContainerObserver() {
    try {
      if (containerObserver) containerObserver.disconnect();
    } catch (e) {}
    containerObserver = null;
    try {
      clearTimeout(debounceTimer);
    } catch (e) {}
  }

  function watchContainer(containerEl) {
    disconnectContainerObserver();
    try {
      recompose(containerEl);
    } catch (e) {}
    try {
      containerObserver = new MutationObserver(() => scheduleRecompose(containerEl));
      containerObserver.observe(containerEl, { childList: true, subtree: true });
    } catch (e) {}
  }

  let bodyObserver = null;
  let bodyObserverTimeout = null;

  function waitForContainer() {
    let sel = null;
    try {
      sel = adapter.getContainerSelector(surface);
    } catch (e) {
      sel = null;
    }
    if (!sel) return;
    let existing = null;
    try {
      existing = document.querySelector(sel);
    } catch (e) {
      existing = null;
    }
    if (existing) {
      watchContainer(existing);
      return;
    }
    try {
      if (bodyObserver) bodyObserver.disconnect();
    } catch (e) {}
    try {
      if (bodyObserverTimeout) clearTimeout(bodyObserverTimeout);
    } catch (e) {}
    try {
      bodyObserver = new MutationObserver(() => {
        let el = null;
        try {
          el = document.querySelector(sel);
        } catch (e) {}
        if (el) {
          try {
            bodyObserver.disconnect();
          } catch (e) {}
          bodyObserver = null;
          try {
            if (bodyObserverTimeout) clearTimeout(bodyObserverTimeout);
          } catch (e) {}
          watchContainer(el);
        }
      });
      bodyObserver.observe(document.body, { childList: true, subtree: true });
      // Never leak a permanent body observer on pages where the container
      // never appears (channel pages, consent walls).
      bodyObserverTimeout = setTimeout(() => {
        try {
          if (bodyObserver) bodyObserver.disconnect();
        } catch (e) {}
        bodyObserver = null;
      }, 20000);
    } catch (e) {}
  }

  function extractCurrentVideoInfo() {
    const markers = ['var ytInitialPlayerResponse = ', 'var ytInitialData = '];
    let parsed = null;
    try {
      for (const script of document.scripts) {
        const text = script.textContent || '';
        for (const marker of markers) {
          const idx = text.indexOf(marker);
          if (idx === -1) continue;
          const jsonStr = ruleEngine.extractBalancedJson(text, idx + marker.length);
          if (!jsonStr) continue;
          try {
            parsed = JSON.parse(jsonStr);
          } catch (e) {
            parsed = null;
          }
          if (parsed) break;
        }
        if (parsed) break;
      }
    } catch (e) {
      parsed = null;
    }
    // Only trust a player response that belongs to the video in the URL:
    // after in-page navigation the one embedded in <script> tags is stale.
    let urlVid = null;
    try {
      urlVid = ruleEngine.parseVideoIdFromUrl(location.href);
    } catch (e) {}
    const matchesUrl = (pr) =>
      !!(pr && pr.videoDetails && pr.videoDetails.videoId && (!urlVid || pr.videoDetails.videoId === urlVid));
    const source = matchesUrl(parsed) ? parsed : null;
    if (source) {
      return {
        videoId: source.videoDetails.videoId,
        title: source.videoDetails.title || '',
        description: source.videoDetails.shortDescription || '',
        channelName: source.videoDetails.author || '',
        channelId: source.videoDetails.channelId || null,
      };
    }
    // Not in a trusted script payload (in-page navigation): read the
    // rendered watch metadata for the video named in the URL.
    if (urlVid) {
      const text = (sel) => {
        try {
          const el = document.querySelector(sel);
          return el && el.textContent ? el.textContent.trim() : '';
        } catch (e) {
          return '';
        }
      };
      const title =
        text('ytd-watch-metadata h1') || (document.title || '').replace(/ - YouTube$/, '');
      const channelName = text('ytd-watch-metadata #owner ytd-channel-name a') || text('ytd-watch-metadata #owner ytd-channel-name');
      const description = text('ytd-watch-metadata #description-inner') || text('ytd-watch-metadata #description');
      return { videoId: urlVid, title, description, channelName, channelId: null };
    }
    return null;
  }

  function showBlockedOverlay(info, opts) {
    opts = opts || {};
    document.querySelectorAll('video').forEach((v) => {
      try {
        v.pause();
      } catch (e) {}
    });
    if (document.getElementById('ratio-blocked-overlay')) return;
    const overlay = document.createElement('div');
    overlay.id = 'ratio-blocked-overlay';
    overlay.setAttribute('data-video-id', info.videoId || '');
    overlay.style.cssText =
      'position:fixed;inset:0;z-index:2147483647;background:#0f0f0f;color:#fff;' +
      'display:flex;flex-direction:column;align-items:center;justify-content:center;' +
      'gap:12px;padding:32px;text-align:center;font-family:Roboto,Arial,sans-serif;';
    const heading = document.createElement('strong');
    heading.style.cssText = 'font-size:20px;';
    heading.textContent = 'Blocked by Ratio';
    const message = document.createElement('p');
    message.style.cssText = 'max-width:480px;font-size:14px;color:#aaa;margin:0;';
    message.textContent =
      (info.title ? `"${info.title}"` : 'This video') + ' matches something on your block list.';
    overlay.appendChild(heading);
    overlay.appendChild(message);

    if (opts.trainingNote) {
      const note = document.createElement('p');
      note.style.cssText = 'max-width:480px;font-size:12px;color:#888;margin:0;';
      note.textContent = opts.trainingNote;
      overlay.appendChild(note);
    }

    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;margin-top:8px;';
    const closeBtn = document.createElement('button');
    closeBtn.textContent = opts.autoClose ? 'Closing this tab…' : 'Close this tab';
    closeBtn.style.cssText =
      'padding:10px 16px;border-radius:8px;border:1px solid #555;background:#222;color:#fff;cursor:pointer;';
    closeBtn.addEventListener('click', () => {
      try {
        chrome.runtime.sendMessage({ type: 'ratio-close-blocked-tab' });
      } catch (e) {}
    });
    const stayBtn = document.createElement('button');
    stayBtn.textContent = 'Stay (leave paused)';
    stayBtn.style.cssText =
      'padding:10px 16px;border-radius:8px;border:1px solid #555;background:transparent;color:#fff;cursor:pointer;';
    stayBtn.addEventListener('click', () => {
      try {
        overlay.remove();
      } catch (e) {}
    });
    row.appendChild(closeBtn);
    if (!opts.autoClose) row.appendChild(stayBtn);
    overlay.appendChild(row);
    document.documentElement.appendChild(overlay);
  }

  async function enforceBlockOnWatchPage() {
    if (!profile || !settings || settings.paused) return;
    const info = extractCurrentVideoInfo();
    // The overlay belongs to one video: drop it when the user has moved on
    // (SPA navigation) to a different or non-blocked video.
    const existing = document.getElementById('ratio-blocked-overlay');
    if (existing) {
      if (info && existing.getAttribute('data-video-id') === info.videoId) return;
      try {
        existing.remove();
      } catch (e) {}
    }
    if (!info) return;
    if (!ruleEngine.isBlocked(info, profile)) return;
    const train = (settings && settings.trainSignals) || {};
    let trainingNote = '';
    // Queue history removal for later when the user visits history, and
    // note it. Never auto-delete without opt-in.
    if (train.enabled && train.removeFromHistory) {
      trainingNote = 'It will be queued for removal from your watch history.';
      try {
        const key = 'ratio-pending-history-removals';
        const raw = safeSessionGet(key, '[]');
        const list = JSON.parse(raw || '[]');
        if (!list.includes(info.videoId)) {
          list.push(info.videoId);
          safeSessionSet(key, JSON.stringify(list.slice(-50)));
        }
      } catch (e) {}
    } else if (train.enabled) {
      trainingNote = 'Training signals are on for feed cards.';
    }
    showBlockedOverlay(info, {
      autoClose: !!(settings && settings.autoCloseBlockedTabs),
      trainingNote,
    });
    if (settings && settings.autoCloseBlockedTabs) {
      try {
        chrome.runtime.sendMessage({ type: 'ratio-close-blocked-tab' });
      } catch (e) {}
    }
  }

  function safeSessionGet(key, fallback) {
    try {
      const v = sessionStorage.getItem(key);
      return v == null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  function safeSessionSet(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch (e) {}
  }

  function findContainer() {
    if (!surface) return null;
    try {
      const sel = adapter.getContainerSelector(surface);
      return sel ? document.querySelector(sel) : null;
    } catch (e) {
      return null;
    }
  }

  function resetSupplyGate() {
    supplyRuns = 0;
    supplyCooldownUntil = 0;
  }

  // (Re)starts filtering for the current URL's surface from the current
  // settings/profile. Idempotent: used at load, after SPA navigation to a
  // new surface, and after any settings change, so un-pausing or enabling
  // a surface takes effect without a page reload.
  function activateSurface() {
    let next = null;
    try {
      next = adapter.detectSurface(location);
    } catch (e) {}
    surface = next;
    resetSupplyGate();
    if (surface === null) {
      disconnectContainerObserver();
      return;
    }
    if (!isSurfaceEnabled(surface)) {
      // Paused or surface off: stop observing and un-hide whatever we hid.
      disconnectContainerObserver();
      const el = findContainer();
      if (el) recompose(el);
      return;
    }
    try {
      const snap = safeSessionGet('ratio-pool-snapshot', null);
      if (snap) {
        pool.hydrateAll(JSON.parse(snap));
        try {
          sessionStorage.removeItem('ratio-pool-snapshot');
        } catch (e) {}
      }
    } catch (e) {}
    waitForContainer();
  }

  async function reloadSettingsAndProfileThenRecompose() {
    try {
      settings = model.migrateSettings(await storage.storageGet('settings'));
    } catch (e) {
      return;
    }
    if (!settings) return;
    try {
      profile = await storage.storageGet('profile:' + settings.activeProfileId);
    } catch (e) {
      return;
    }
    if (settings.paused) {
      try {
        const o = document.getElementById('ratio-blocked-overlay');
        if (o) o.remove();
      } catch (e) {}
    }
    enforceBlockOnWatchPage();
    activateSurface();
  }

  function handleSpaNavigation(evt) {
    // Re-check a few times: after in-page navigation YouTube renders the
    // watch metadata (title/channel/description) shortly after the event,
    // and the extension cannot read the event's page-world detail.
    enforceBlockOnWatchPage();
    setTimeout(enforceBlockOnWatchPage, 1500);
    setTimeout(enforceBlockOnWatchPage, 4000);
    let next = null;
    try {
      next = adapter.detectSurface(location);
    } catch (e) {}
    if (next === surface) {
      // Same surface type: re-check container (YouTube may have swapped it).
      if (surface && isSurfaceEnabled(surface)) {
        const el = findContainer();
        if (el) watchContainer(el);
        else waitForContainer();
      }
      return;
    }
    // Surface changed: tear down old observer, clear per-surface state.
    disconnectContainerObserver();
    try {
      supply.resetReloadBudget();
    } catch (e) {}
    supplyInFlight = false;
    fillInFlight = false;
    activateSurface();
    if (surface === 'history') maybeOfferHistorySweep();
  }

  async function bootstrap() {
    try {
      settings = model.migrateSettings(await storage.storageGet('settings'));
    } catch (e) {
      return;
    }
    // Registered before any early return so that settings written later
    // (first install, un-pausing) are picked up without a reload.
    if (chrome && chrome.storage && chrome.storage.onChanged) {
      let reloadTimer = null;
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'sync') return;
        // storage.js writes chunked keys ("settings:0", "settings:count",
        // "profile:<id>:0", ...) - there is never a bare "settings" key.
        const relevant = Object.keys(changes).some(
          (k) => k.startsWith('settings:') || k.startsWith('profile:')
        );
        if (!relevant) return;
        clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => {
          try {
            supply.resetReloadBudget();
          } catch (e) {}
          reloadSettingsAndProfileThenRecompose();
        }, 100);
      });
    }
    document.addEventListener('yt-navigate-finish', (evt) => {
      try {
        handleSpaNavigation(evt);
      } catch (e) {}
    });
    if (!settings) return;
    try {
      profile = await storage.storageGet('profile:' + settings.activeProfileId);
    } catch (e) {
      profile = null;
    }
    enforceBlockOnWatchPage();
    activateSurface();
    // History sweep: if the user opted into remove-from-history and we have
    // pending blocked videoIds, surface a one-click banner on history pages.
    if (surface === 'history') maybeOfferHistorySweep();
  }

  function maybeOfferHistorySweep() {
    const train = (settings && settings.trainSignals) || {};
    if (!train.enabled || !train.removeFromHistory) return;
    let pending = [];
    try {
      pending = JSON.parse(safeSessionGet('ratio-pending-history-removals', '[]') || '[]');
    } catch (e) {
      pending = [];
    }
    if (!pending.length) return;
    if (document.getElementById('ratio-history-sweep')) return;
    const banner = document.createElement('div');
    banner.id = 'ratio-history-sweep';
    banner.style.cssText =
      'position:fixed;bottom:16px;right:16px;z-index:2147483646;background:#0f0f0f;color:#fff;' +
      'padding:12px 16px;border-radius:12px;font-size:13px;display:flex;gap:8px;align-items:center;' +
      'box-shadow:0 8px 24px rgba(0,0,0,0.4);max-width:360px;';
    banner.textContent = `${pending.length} blocked video(s) can be removed from history. `;
    const btn = document.createElement('button');
    btn.textContent = 'Remove now';
    btn.style.cssText =
      'padding:8px 12px;border-radius:8px;border:1px solid #555;background:#222;color:#fff;cursor:pointer;';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      let remaining = [];
      try {
        const cards = Array.from(document.querySelectorAll(adapter.getCardSelector('history') || 'ytd-video-renderer'));
        for (const card of cards) {
          let cand = null;
          try {
            cand = adapter.extractCandidate(card);
          } catch (e) {}
          if (cand && pending.includes(cand.videoId)) {
            try {
              const res = await adapter.dismissCard(card, 'remove-from-history');
              if (!res.ok) remaining.push(cand.videoId);
            } catch (e) {
              remaining.push(cand.videoId);
            }
          }
        }
        const stillPending = pending.filter((id) => {
          try {
            return !document.querySelector(`[data-ratio-video-id="${id}"]`) && remaining.includes(id);
          } catch (e) {
            return remaining.includes(id);
          }
        });
        safeSessionSet('ratio-pending-history-removals', JSON.stringify(stillPending));
        banner.remove();
      } catch (e) {
        btn.disabled = false;
      }
    });
    banner.appendChild(btn);
    document.documentElement.appendChild(banner);
  }

  bootstrap();
})();
