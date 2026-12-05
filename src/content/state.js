// One job: own all mutable per-page session state for the content script.
// Contract: `state` holds every flag/timer/observer the feed, overlay and
// session modules share; `resetSupplyGate()` clears the per-surface-visit
// supply budget. No DOM or chrome access here, so this file cannot throw.
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const content = (ns.content = ns.content || {});

  const state = {
    adapter: null,
    pool: null,
    settings: null,
    profile: null,
    surface: null,
    // Re-entrancy model: `composing` guards the synchronous recompose body,
    // `supplyInFlight`/`fillInFlight` guard the async supply work, and
    // `pendingRecompose` remembers a mutation that arrived while any of
    // those were set so it is replayed once the work ends.
    composing: false,
    supplyInFlight: false,
    fillInFlight: false,
    pendingRecompose: false,
    debounceTimer: null,
    containerObserver: null,
    bodyObserver: null,
    bodyObserverTimeout: null,
    // Supply rate limiting: a permanent strict-ratio deficit must not
    // scroll/fetch forever, so each surface visit gets at most
    // MAX_SUPPLY_RUNS runs with a cooldown between them.
    MAX_SUPPLY_RUNS: 6,
    SUPPLY_COOLDOWN_MS: 5000,
    SUPPLY_IDLE_COOLDOWN_MS: 60000,
    supplyRuns: 0,
    supplyCooldownUntil: 0,
  };

  // Preconditions: none. Postconditions: supplyRuns is 0 and no cooldown
  // is pending. Called on every surface activation.
  function resetSupplyGate() {
    state.supplyRuns = 0;
    state.supplyCooldownUntil = 0;
  }

  content.state = state;
  content.resetSupplyGate = resetSupplyGate;
})(globalThis);
