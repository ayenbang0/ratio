// One job: load settings/profile, track SPA navigation and storage
// changes, and activate filtering for the current surface.
// Contract: `bootstrap()` wires the storage listener and the
// `yt-navigate-finish` handler exactly once, then activates the current
// surface; `activateSurface()` is idempotent and also heals the page after
// un-pausing or re-enabling a surface. Storage filtering (keys starting
// `settings:`/`profile:` in area `sync`, 100ms debounce) and navigation
// re-checks (0/1500/4000ms) are observable behavior and must not change.
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const content = (ns.content = ns.content || {});

  // Preconditions: state.settings loaded (null-safe: unknown surfaces and
  // a missing settings object read as disabled). Postconditions: whether
  // the named surface may be filtered. Unknown/new surfaces default OFF
  // except the three legacy ones.
  function isSurfaceEnabled(name) {
    const settings = content.state.settings;
    if (!settings || settings.paused) return false;
    const surfaces = (settings && settings.surfaces) || {};
    if (name === 'home' || name === 'search' || name === 'watchSidebar') {
      return surfaces[name] !== false;
    }
    return surfaces[name] === true;
  }

  // Preconditions: none. Postconditions: state.surface matches the URL,
  // the per-surface supply budget is reset, and the container is watched
  // (or the observer torn down with hidden cards revealed when the
  // surface is off).
  function activateSurface() {
    const state = content.state;
    const feed = content.feed;
    let next = null;
    try {
      next = state.adapter.detectSurface(location);
    } catch (_e) {
      next = null; // Hostile location: treat as surfaceless.
    }
    state.surface = next;
    content.resetSupplyGate();
    if (state.surface === null) {
      content.observe.disconnectContainerObserver();
      return;
    }
    if (!isSurfaceEnabled(state.surface)) {
      // Paused or surface off: stop observing and un-hide whatever we hid.
      content.observe.disconnectContainerObserver();
      const el = content.observe.findContainer();
      if (el) feed.recompose(el);
      return;
    }
    content.observe.waitForContainer();
  }

  // Preconditions: none. Postconditions: settings/profile reloaded, stale
  // block overlay cleared when paused, watch page and surface re-evaluated.
  async function reloadSettingsAndProfileThenRecompose() {
    const state = content.state;
    const { model, storage } = ns.core || {};
    try {
      state.settings = model.migrateSettings(await storage.storageGet('settings'));
    } catch (_e) {
      return; // Storage refused: keep the last known settings.
    }
    if (!state.settings) return;
    try {
      state.profile = await storage.storageGet('profile:' + state.settings.activeProfileId);
    } catch (_e) {
      return;
    }
    if (state.settings.paused) {
      try {
        const o = document.getElementById('ratio-blocked-overlay');
        if (o) o.remove();
      } catch (_e) {
        /* Already removed. */
      }
    }
    content.block.enforceBlockOnWatchPage();
    activateSurface();
  }

  // Preconditions: none. Postconditions: same-surface navigation re-checks
  // the container; a surface change tears down per-surface state (supply
  // flags) and activates the new surface, offering the
  // history sweep on arrival at history.
  function handleSpaNavigation() {
    const state = content.state;
    // Re-check a few times: after in-page navigation YouTube renders the
    // watch metadata (title/channel/description) shortly after the event,
    // and the extension cannot read the event's page-world detail.
    content.block.enforceBlockOnWatchPage();
    setTimeout(content.block.enforceBlockOnWatchPage, 1500);
    setTimeout(content.block.enforceBlockOnWatchPage, 4000);
    let next = null;
    try {
      next = state.adapter.detectSurface(location);
    } catch (_e) {
      next = null;
    }
    if (next === state.surface) {
      // Same surface type: re-check container (YouTube may have swapped it).
      if (state.surface && isSurfaceEnabled(state.surface)) {
        const el = content.observe.findContainer();
        if (el) content.observe.watchContainer(el);
        else content.observe.waitForContainer();
      }
      return;
    }
    // Surface changed: tear down old observer, clear per-surface state.
    content.observe.disconnectContainerObserver();
    state.supplyInFlight = false;
    state.fillInFlight = false;
    activateSurface();
    if (state.surface === 'history') content.historySweep.maybeOfferHistorySweep();
  }

  // Preconditions: core scripts and the youtube adapter loaded before this
  // file (manifest order). Postconditions: exactly one storage listener
  // and one navigation listener registered; no-ops entirely without the
  // youtube adapter.
  async function bootstrap() {
    const state = content.state;
    const { model, storage, pool: poolModule, platformAdapter } = ns.core || {};
    const adapter = platformAdapter.get('youtube');
    if (!adapter) return;
    state.adapter = adapter;
    state.pool = poolModule.createPool();
    try {
      state.settings = model.migrateSettings(await storage.storageGet('settings'));
    } catch (_e) {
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
          reloadSettingsAndProfileThenRecompose();
        }, 100);
      });
    }
    document.addEventListener('yt-navigate-finish', () => {
      try {
        handleSpaNavigation();
      } catch (_e) {
        /* Never break YouTube's own navigation handling. */
      }
    });
    if (!state.settings) return;
    try {
      state.profile = await storage.storageGet('profile:' + state.settings.activeProfileId);
    } catch (_e) {
      state.profile = null;
    }
    content.block.enforceBlockOnWatchPage();
    activateSurface();
    // History sweep: if the user opted into remove-from-history and we have
    // pending blocked videoIds, surface a one-click banner on history pages.
    if (state.surface === 'history') content.historySweep.maybeOfferHistorySweep();
  }

  content.session = {
    isSurfaceEnabled,
    activateSurface,
    reloadSettingsAndProfileThenRecompose,
    handleSpaNavigation,
    bootstrap,
  };
})(globalThis);
