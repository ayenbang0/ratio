/**
 * feedback.js — opt-in YouTube training-signal queue. ONE job: serialize
 * "not interested / don't recommend / remove from history" clicks within
 * per-load and per-day budgets, with an audit log.
 * Contract: enqueueDismiss never throws and never exceeds budgets;
 * getAuditLog always resolves to an array; cosmetic hiding stays the
 * caller's job (adapter.hideCard on success is applied here).
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  const MAX_PER_PAGE_LOAD = 8;
  const MAX_PER_DAY = 40;
  const MIN_DELAY_MS = 900;
  const MAX_DELAY_MS = 2200;
  const AUDIT_KEY = 'ratio-feedback-audit';
  const AUDIT_MAX = 100;

  /**
   * @typedef {Object} AuditEntry
   * @property {string} [videoId]
   * @property {string} action
   * @property {boolean} ok
   * @property {string} reason
   * @property {number} at
   */

  let dispatchedThisLoad = 0;
  let lastRunAt = 0;
  let queue = Promise.resolve();
  // Serializes read-modify-write audit updates so concurrent enqueues
  // cannot clobber each other's entries.
  let auditChain = Promise.resolve();

  function randomDelay() {
    return MIN_DELAY_MS + Math.random() * (MAX_DELAY_MS - MIN_DELAY_MS);
  }

  function todayKey() {
    return new Date().toISOString().slice(0, 10);
  }

  function chromeLocal() {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return null;
    return chrome.storage.local;
  }

  function chromeGet(store, key) {
    return new Promise((resolve) => {
      try {
        store.get(key, resolve);
      } catch (e) {
        // Extension context invalidated mid-call: fall back to localStorage.
        resolve(undefined);
      }
    });
  }

  function chromeSet(store, obj) {
    return new Promise((resolve) => {
      try {
        store.set(obj, resolve);
      } catch (e) {
        resolve();
      }
    });
  }

  function chromeRemove(store, key) {
    return new Promise((resolve) => {
      try {
        store.remove(key, resolve);
      } catch (e) {
        resolve();
      }
    });
  }

  function localRead() {
    if (typeof localStorage === 'undefined') return [];
    let raw = null;
    try {
      raw = localStorage.getItem(AUDIT_KEY);
    } catch (e) {
      // Storage blocked: no cached audit to read.
      return [];
    }
    if (!raw) return [];
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      // Corrupt audit JSON from an older version: start fresh.
      return [];
    }
    return Array.isArray(parsed) ? parsed : [];
  }

  function localWrite(list) {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(AUDIT_KEY, JSON.stringify(list));
    } catch (e) {
      // Quota denied in private mode: audit is best-effort, dispatch continues.
    }
  }

  async function readAudit() {
    const store = chromeLocal();
    if (store) {
      const out = await chromeGet(store, AUDIT_KEY);
      const list = out && out[AUDIT_KEY];
      if (Array.isArray(list)) return list;
      // chrome present but empty/blocked: localStorage holds the fallback copy.
    }
    return localRead();
  }

  function writeAudit(list) {
    const store = chromeLocal();
    if (store) return chromeSet(store, { [AUDIT_KEY]: list });
    localWrite(list);
    return Promise.resolve();
  }

  function appendAudit(entry) {
    const task = auditChain.then(async () => {
      const list = await readAudit();
      list.push({ ...entry, at: Date.now() });
      await writeAudit(list.slice(-AUDIT_MAX));
    });
    // readAudit/writeAudit degrade gracefully, so the chain cannot reject;
    // keep the settled tail so one slow write never poisons later ones.
    auditChain = task.then(
      () => undefined,
      () => undefined
    );
    return auditChain;
  }

  function sameDay(at, day) {
    if (typeof at !== 'number' || !Number.isFinite(at)) return false;
    return new Date(at).toISOString().slice(0, 10) === day;
  }

  async function countToday() {
    const day = todayKey();
    return (await readAudit()).filter((e) => e && e.ok && sameDay(e.at, day)).length;
  }

  function trainingAllowed(settings, profile) {
    if (!settings || settings.paused) return null;
    const train = settings.trainSignals || {};
    if (!train.enabled) return null;
    if (profile && profile.allowTraining === false) return null;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return null;
    return train;
  }

  // Blocked videos get the strongest available negative signal. Hidden-but-
  // not-blocked videos get no signal: per-category training stays conservative
  // (dontRecommend off by default) until the dials UI exposes it.
  function pickAction(classification, train) {
    if (classification && classification.bucket === 'blocked') {
      if (train.dontRecommendChannel) return 'dont-recommend-channel';
      if (train.notInterested) return 'not-interested';
    }
    return null;
  }

  function enqueueDismiss(adapter, cardEl, candidate, classification, settings, profile) {
    const train = trainingAllowed(settings, profile || null);
    if (!train) return;
    if (dispatchedThisLoad >= MAX_PER_PAGE_LOAD) return;
    const action = pickAction(classification, train);
    if (!action) return;
    queue = queue.then(async () => {
      if (dispatchedThisLoad >= MAX_PER_PAGE_LOAD) return;
      if ((await countToday()) >= MAX_PER_DAY) return;
      const elapsed = Date.now() - lastRunAt;
      const wait = randomDelay();
      if (elapsed < wait) await new Promise((r) => setTimeout(r, wait - elapsed));
      lastRunAt = Date.now();
      let result = { ok: false, reason: 'adapter-missing' };
      if (adapter && typeof adapter.dismissCard === 'function') {
        try {
          result = await adapter.dismissCard(cardEl, action);
        } catch (e) {
          // Platform adapter threw on hostile DOM: record, don't break queue.
          result = { ok: false, reason: 'exception' };
        }
      }
      dispatchedThisLoad++;
      await appendAudit({
        videoId: candidate && candidate.videoId,
        action,
        ok: !!result.ok,
        reason: result.reason || 'unknown',
      });
      // On success also hide cosmetically so the feed stays consistent
      // even if YouTube's own dismissal animation is delayed.
      if (result.ok && adapter && typeof adapter.hideCard === 'function') {
        adapter.hideCard(cardEl);
      }
    });
  }

  async function getAuditLog() {
    return readAudit();
  }

  async function clearAuditLog() {
    const store = chromeLocal();
    if (store) await chromeRemove(store, AUDIT_KEY);
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(AUDIT_KEY);
      } catch (e) {
        // Storage denied: nothing cached to clear.
      }
    }
  }

  core.feedback = {
    enqueueDismiss,
    getAuditLog,
    clearAuditLog,
    MAX_PER_PAGE_LOAD,
    MAX_PER_DAY,
  };
})(globalThis);

if (typeof module !== 'undefined' && module.exports) {
  module.exports = globalThis.__Ratio;
}
