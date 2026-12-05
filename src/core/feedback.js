/**
 * feedback.js — opt-in YouTube training-signal queue.
 *
 * Cosmetic hiding (display:none) never reaches YouTube's recommender.
 * This module optionally clicks YouTube's own feedback menu items
 * ("Not interested" / "Don't recommend channel" / "Remove from history")
 * within strict budgets, with audit logging. Default OFF.
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  const MAX_PER_PAGE_LOAD = 8;
  const MAX_PER_DAY = 40;
  const MIN_DELAY_MS = 900;
  const MAX_DELAY_MS = 2200;
  const AUDIT_KEY = "ratio-feedback-audit";
  const AUDIT_MAX = 100;

  let dispatchedThisLoad = 0;
  let queue = Promise.resolve();
  let lastRunAt = 0;

  function randomDelay() {
    return MIN_DELAY_MS + Math.random() * (MAX_DELAY_MS - MIN_DELAY_MS);
  }

  function todayKey() {
    try {
      return new Date().toISOString().slice(0, 10);
    } catch (e) {
      return "unknown-day";
    }
  }

  async function readAudit() {
    try {
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        const out = await new Promise((resolve) => chrome.storage.local.get(AUDIT_KEY, resolve));
        const list = out && out[AUDIT_KEY];
        return Array.isArray(list) ? list : [];
      }
    } catch (e) {}
    try {
      const raw = localStorage.getItem(AUDIT_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  async function appendAudit(entry) {
    try {
      const list = await readAudit();
      list.push({ ...entry, at: Date.now() });
      const trimmed = list.slice(-AUDIT_MAX);
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        await new Promise((resolve) => chrome.storage.local.set({ [AUDIT_KEY]: trimmed }, resolve));
      } else {
        try {
          localStorage.setItem(AUDIT_KEY, JSON.stringify(trimmed));
        } catch (e) {}
      }
    } catch (e) {}
  }

  async function countToday() {
    const day = todayKey();
    const list = await readAudit();
    let n = 0;
    for (const e of list) {
      try {
        if (new Date(e.at).toISOString().slice(0, 10) === day && e.ok) n++;
      } catch (err) {}
    }
    return n;
  }

  function trainingAllowed(settings, profile) {
    if (!settings || settings.paused) return null;
    const train = settings.trainSignals || {};
    if (!train.enabled) return null;
    if (profile && profile.allowTraining === false) return null;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return null;
    return train;
  }

  function pickAction(candidate, classification, train) {
    // Blocked videos get the strongest available negative signal.
    if (classification && classification.bucket === "blocked") {
      if (train.dontRecommendChannel) return "dont-recommend-channel";
      if (train.notInterested) return "not-interested";
      return null;
    }
    // Hidden-but-not-blocked videos only get a gentle signal, and only if
    // the user explicitly enabled per-category training (dontRecommend off
    // by default keeps this conservative).
    return null;
  }

  function enqueueDismiss(adapter, cardEl, candidate, classification, settings, profile) {
    const train = trainingAllowed(settings, profile || null);
    if (!train) return;
    if (dispatchedThisLoad >= MAX_PER_PAGE_LOAD) return;
    const action = pickAction(candidate, classification, train);
    if (!action) return;
    queue = queue
      .then(async () => {
        if (dispatchedThisLoad >= MAX_PER_PAGE_LOAD) return;
        const usedToday = await countToday();
        if (usedToday >= MAX_PER_DAY) return;
        const elapsed = Date.now() - lastRunAt;
        const wait = randomDelay();
        if (elapsed < wait) await new Promise((r) => setTimeout(r, wait - elapsed));
        lastRunAt = Date.now();
        let result = { ok: false, reason: "adapter-missing" };
        try {
          if (adapter && typeof adapter.dismissCard === "function") {
            result = await adapter.dismissCard(cardEl, action);
          }
        } catch (e) {
          result = { ok: false, reason: "exception" };
        }
        dispatchedThisLoad++;
        await appendAudit({
          videoId: candidate && candidate.videoId,
          action,
          ok: !!result.ok,
          reason: result.reason || "unknown",
        });
        // On success also hide cosmetically so the feed stays consistent
        // even if YouTube's own dismissal animation is delayed.
        if (result.ok) {
          try {
            adapter.hideCard(cardEl);
          } catch (e) {}
        }
      })
      .catch(() => {});
  }

  async function getAuditLog() {
    return readAudit();
  }

  async function clearAuditLog() {
    try {
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        await new Promise((resolve) => chrome.storage.local.remove(AUDIT_KEY, resolve));
      }
    } catch (e) {}
    try {
      localStorage.removeItem(AUDIT_KEY);
    } catch (e) {}
  }

  core.feedback = {
    enqueueDismiss,
    getAuditLog,
    clearAuditLog,
    MAX_PER_PAGE_LOAD,
    MAX_PER_DAY,
  };
})(globalThis);

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.__Ratio;
}
