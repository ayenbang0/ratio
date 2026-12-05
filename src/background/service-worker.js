// ============================================================================
// BACKGROUND SERVICE WORKER
// ----------------------------------------------------------------------------
// Tiny Manifest V3 worker: seeds default storage on first install, and
// closes tabs the content script flags as blocked. Runs briefly on events,
// then shuts down — no filtering logic lives here.
// Uses importScripts (no DOM/<script> tags exist in a worker) to pull in
// core/model.js and core/storage.js before the listeners below run.
// ============================================================================
importScripts('../core/model.js', '../core/storage.js');

// First-install seeding: writes the default profile + index entry +
// settings so the popup/options have something to show immediately.
// Never touches existing data: `reason !== 'install'` skips updates, and
// the settings pre-check makes a repeated install event idempotent instead
// of clobbering the user's profiles. The three keys are independent, so
// they are written concurrently behind a single await.
chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason !== 'install') return;
  const { core } = globalThis.__Ratio;
  const existing = await core.storage.storageGet('settings');
  if (existing) return;
  const profile = core.model.createDefaultProfile();
  const settings = core.model.createDefaultSettings(profile.id);
  await Promise.all([
    core.storage.storageSet('profile:' + profile.id, profile),
    core.storage.saveProfileIndexEntry(profile.id, profile.name),
    core.storage.storageSet('settings', settings),
  ]);
});

// Closes a tab the content script just overlaid as blocked. A content
// script cannot close its own tab (no chrome.tabs there), so it messages
// here; sender.tab.id needs no "tabs" permission. The tab may already be
// gone (user closed it first) — tabs.remove rejects then, which is
// expected and reported, not fatal.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (!message || message.type !== 'ratio-close-blocked-tab') return;
  if (!sender.tab || sender.tab.id == null) return;
  Promise.resolve(chrome.tabs.remove(sender.tab.id)).catch((err) => {
    console.warn('Ratio: failed to close blocked tab', err);
  });
});
