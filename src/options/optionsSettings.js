/*
 * optionsSettings.js — training/behavior section + audit-log panel.
 *
 * Job: paint the training/behavior checkboxes from settings, keep child
 * checkboxes enabled only while training is on, and show/clear the local
 * training audit log.
 * Contract: renderTrainingSection() is a pure repaint (no writes);
 * refreshAuditLog()/clearAuditLog() read/write only the local audit store
 * (core.feedback when present, chrome.storage.local fallback). A failed
 * clear warns instead of throwing, so one stuck key can't break the page.
 */
(function () {
  const ns = (globalThis.__Ratio = globalThis.__Ratio || {});
  const options = (ns.options = ns.options || {});

  function renderTrainingSection() {
    const { state, els } = options;
    if (!state.settings) return;
    const train = state.settings.trainSignals || {};
    if (els.trainEnabledEl) {
      els.trainEnabledEl.checked = !!train.enabled;
      syncTrainingChildren();
    }
    if (els.trainDontRecommendEl) els.trainDontRecommendEl.checked = !!train.dontRecommendChannel;
    if (els.trainRemoveHistoryEl) els.trainRemoveHistoryEl.checked = !!train.removeFromHistory;
    if (els.autoCloseOptEl) els.autoCloseOptEl.checked = !!state.settings.autoCloseBlockedTabs;
  }

  function syncTrainingChildren() {
    const { els } = options;
    const on = els.trainEnabledEl && els.trainEnabledEl.checked;
    if (els.trainDontRecommendEl) els.trainDontRecommendEl.disabled = !on;
    if (els.trainRemoveHistoryEl) els.trainRemoveHistoryEl.disabled = !on;
  }

  async function getAuditLogEntries() {
    const core = globalThis.__Ratio.core;
    if (core.feedback) return core.feedback.getAuditLog();
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      const out = await new Promise((r) => chrome.storage.local.get("ratio-feedback-audit", r));
      return (out && out["ratio-feedback-audit"]) || [];
    }
    return [];
  }

  async function refreshAuditLog() {
    const { els } = options;
    if (!els.auditLogEl) return;
    els.auditLogEl.textContent = "Loading…";
    try {
      const entries = await getAuditLogEntries();
      if (!entries.length) {
        els.auditLogEl.textContent = "No training actions yet.";
        return;
      }
      els.auditLogEl.textContent = entries
        .slice(-20)
        .reverse()
        .map((e) => `${new Date(e.at).toLocaleString()}: ${e.action} ${e.videoId} — ${e.ok ? "ok" : e.reason}`)
        .join("\n");
    } catch (e) {
      els.auditLogEl.textContent = "Could not load log.";
    }
  }

  async function clearAuditLog() {
    const core = globalThis.__Ratio.core;
    try {
      if (core.feedback) {
        await core.feedback.clearAuditLog();
      } else if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        await new Promise((r) => chrome.storage.local.remove("ratio-feedback-audit", r));
      }
      if (options.els.auditLogEl) options.els.auditLogEl.textContent = "Log cleared.";
    } catch (e) {
      console.warn("Ratio: failed to clear training log.", e);
    }
  }

  options.renderTrainingSection = renderTrainingSection;
  options.syncTrainingChildren = syncTrainingChildren;
  options.refreshAuditLog = refreshAuditLog;
  options.clearAuditLog = clearAuditLog;
})();
