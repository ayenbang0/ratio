// One job: narrow guarded DOM and sessionStorage access for hostile YouTube pages.
// Contract: every helper catches only the DOM/session call it wraps and
// returns an explicit fallback (null, [], or the given default); callers
// never wrap these helpers in try/catch. Never swallows core logic errors.
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const content = (ns.content = ns.content || {});

  // Preconditions: key is a string. Postconditions: returns the stored
  // string or `fallback` when sessionStorage is blocked (private mode) or
  // the key is absent.
  function safeSessionGet(key, fallback) {
    try {
      const v = sessionStorage.getItem(key);
      return v == null ? fallback : v;
    } catch (_e) {
      return fallback; // sessionStorage blocked: caller uses the fallback.
    }
  }

  // Preconditions: key/value are strings. Postconditions: best-effort
  // write; a blocked store is ignored because all keys are caches/queues
  // the page rebuilds anyway.
  function safeSessionSet(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch (_e) {
      /* sessionStorage blocked: caches and queues are optional. */
    }
  }

  // Preconditions: root supports querySelector. Postconditions: the first
  // match or null (bad selector on a hostile page reads as "not found").
  function queryOne(root, selector) {
    try {
      return root.querySelector(selector);
    } catch (_e) {
      return null;
    }
  }

  // Preconditions: root supports querySelectorAll. Postconditions: always
  // an array, possibly empty.
  function queryAll(root, selector) {
    try {
      return Array.from(root.querySelectorAll(selector));
    } catch (_e) {
      return [];
    }
  }

  // Preconditions: adapter/surface come from content.state (adapter set at
  // bootstrap). Postconditions: { cardEls, fresh, allEls } where cardEls
  // holds only native cards with an extractable candidate (Ratio's own
  // synthetic placeholders are counted separately by the fill step).
  function extractFromContainer(containerEl, adapter, surface) {
    const allEls = queryAll(containerEl, adapter.getCardSelector(surface));
    const fresh = [];
    const validEls = [];
    for (const el of allEls) {
      if (el.hasAttribute && el.hasAttribute('data-ratio-synthetic')) continue;
      let c = null;
      try {
        c = adapter.extractCandidate(el);
      } catch (_e) {
        c = null; // Unparseable card: excluded from pool and baseline.
      }
      if (c) {
        fresh.push(c);
        validEls.push(el);
      }
    }
    return { cardEls: validEls, fresh, allEls };
  }

  // Preconditions: same as extractFromContainer. Postconditions: ids of
  // every video currently rendered (native cards plus Ratio synthetics).
  // Single helper behind both the compose classification and the
  // targeted-supply dedupe, which previously duplicated this scan.
  function collectRenderedIds(containerEl, adapter, surface) {
    const ids = new Set();
    for (const el of queryAll(containerEl, adapter.getCardSelector(surface))) {
      let c = null;
      try {
        c = adapter.extractCandidate(el);
      } catch (_e) {
        c = null;
      }
      if (c) ids.add(c.videoId);
    }
    for (const el of queryAll(containerEl, '[data-ratio-synthetic]')) {
      const id = el.getAttribute('data-ratio-video-id');
      if (id) ids.add(id);
    }
    return ids;
  }

  // Preconditions: containerEl is attached. Postconditions: Ratio's
  // injected placeholder cards are removed; native cards untouched.
  function removeExistingSynthetics(containerEl) {
    for (const el of queryAll(containerEl, '[data-ratio-synthetic]')) {
      try {
        el.remove();
      } catch (_e) {
        /* Detached mid-sweep: nothing to remove. */
      }
    }
  }

  // Preconditions: el is a card element. Postconditions: best-effort
  // hide/show; a detached node is skipped so one bad card cannot stop
  // the sweep over its siblings.
  function hideCard(adapter, el) {
    try {
      adapter.hideCard(el);
    } catch (_e) {
      /* Detached node: skip, continue with siblings. */
    }
  }

  function showCard(adapter, el) {
    try {
      adapter.showCard(el);
    } catch (_e) {
      /* Detached node: skip, continue with siblings. */
    }
  }

  content.dom = {
    safeSessionGet,
    safeSessionSet,
    queryOne,
    queryAll,
    extractFromContainer,
    collectRenderedIds,
    removeExistingSynthetics,
    hideCard,
    showCard,
  };
})(globalThis);
