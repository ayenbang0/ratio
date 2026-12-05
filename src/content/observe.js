// One job: observe the surface container and debounce recompose requests.
// Contract: `watchContainer()` composes once then schedules a debounced
// `feed.recompose()` on every childList mutation; `waitForContainer()`
// watches once the container exists without leaking a body observer past
// 20s; `scheduleRecompose()` replays (via `pendingRecompose`) mutations
// that arrive while a compose or supply pass is in flight.
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const content = (ns.content = ns.content || {});

  // Preconditions: none. Postconditions: a recompose runs within 250ms,
  // or `pendingRecompose` is set so the running supply pass replays it.
  function scheduleRecompose(containerEl) {
    const state = content.state;
    if (state.composing || state.supplyInFlight || state.fillInFlight) {
      // Don't lose the mutation: recompose once the running work ends.
      state.pendingRecompose = true;
      return;
    }
    clearTimeout(state.debounceTimer);
    state.debounceTimer = setTimeout(() => content.feed.recompose(containerEl), 250);
  }

  function disconnectContainerObserver() {
    const state = content.state;
    if (state.containerObserver) {
      try {
        state.containerObserver.disconnect();
      } catch (_e) {
        /* Already disconnected. */
      }
    }
    state.containerObserver = null;
    clearTimeout(state.debounceTimer);
  }

  // Preconditions: containerEl attached. Postconditions: it is composed
  // once immediately and every later childList mutation schedules a
  // debounced recompose.
  function watchContainer(containerEl) {
    const state = content.state;
    disconnectContainerObserver();
    try {
      content.feed.recompose(containerEl);
    } catch (_e) {
      /* First compose refused: the observer below still catches updates. */
    }
    try {
      state.containerObserver = new MutationObserver(() => scheduleRecompose(containerEl));
      state.containerObserver.observe(containerEl, { childList: true, subtree: true });
    } catch (_e) {
      state.containerObserver = null; // Hostile DOM: one-shot compose only.
    }
  }

  // Preconditions: state.surface set. Postconditions: the surface
  // container is watched once it exists; the body observer never leaks
  // past 20s on pages where no container appears.
  function waitForContainer() {
    const state = content.state;
    let sel = null;
    try {
      sel = state.adapter.getContainerSelector(state.surface);
    } catch (_e) {
      sel = null;
    }
    if (!sel) return;
    const existing = content.dom.queryOne(document, sel);
    if (existing) {
      watchContainer(existing);
      return;
    }
    if (state.bodyObserver) {
      try {
        state.bodyObserver.disconnect();
      } catch (_e) {
        /* Already disconnected. */
      }
    }
    clearTimeout(state.bodyObserverTimeout);
    try {
      state.bodyObserver = new MutationObserver(() => {
        const el = content.dom.queryOne(document, sel);
        if (el) {
          try {
            state.bodyObserver.disconnect();
          } catch (_e) {
            /* Already disconnected. */
          }
          state.bodyObserver = null;
          clearTimeout(state.bodyObserverTimeout);
          watchContainer(el);
        }
      });
      state.bodyObserver.observe(document.body, { childList: true, subtree: true });
      // Never leak a permanent body observer on pages where the container
      // never appears (channel pages, consent walls).
      state.bodyObserverTimeout = setTimeout(() => {
        try {
          if (state.bodyObserver) state.bodyObserver.disconnect();
        } catch (_e) {
          /* Already disconnected. */
        }
        state.bodyObserver = null;
      }, 20000);
    } catch (_e) {
      state.bodyObserver = null; // Hostile DOM: surface stays unwatched.
    }
  }

  // Preconditions: state.surface set. Postconditions: the surface
  // container element, or null when surfaceless or not yet rendered.
  function findContainer() {
    const state = content.state;
    if (!state.surface) return null;
    try {
      const sel = state.adapter.getContainerSelector(state.surface);
      return sel ? document.querySelector(sel) : null;
    } catch (_e) {
      return null;
    }
  }

  content.observe = {
    scheduleRecompose,
    disconnectContainerObserver,
    watchContainer,
    waitForContainer,
    findContainer,
  };
})(globalThis);
