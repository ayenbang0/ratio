// ============================================================================
// BACKGROUND SERVICE WORKER
// ----------------------------------------------------------------------------
// This is the extension's tiny background process (a Manifest V3 "service
// worker" — see manifest.json). Unlike content-entry.js, this script does
// NOT run on every page; Chrome starts it up briefly, runs whatever event
// listener needs to fire, then shuts it down again to save resources.
//
// Right now this file only wakes up once, the very first time the extension
// is installed, to create a starter "Default" profile and starter settings
// object in storage — so that the very first time you open the popup or the
// options page, there's already something there to show instead of a blank
// screen.
//
// A service worker runs in its own isolated context (no `<html>`/`<script>`
// tags, no DOM) and can't load other scripts the way a normal web page does
// with `<script src="...">`. Instead it must use the special `importScripts`
// function (see below) to pull in code from other files.
// ============================================================================
// `importScripts` is the service-worker equivalent of adding `<script>` tags:
// it synchronously loads and runs the listed files in this worker's global
// scope before continuing, which is how `model.js` and `storage.js` get
// their exports attached to `globalThis.__Ratio.core` before the listener
// below tries to use them. A content script can just list multiple `<script>` tags
// in the manifest instead, but a service worker has no HTML document to put
// tags in, so this function is its only way to bring in extra files.
importScripts('../core/model.js', '../core/storage.js');

// Fires once, the first time this extension is installed (not on every
// browser startup, and not on extension updates — see the `reason` check
// below). Params: `details` (an object Chrome provides describing why this
// event fired; `details.reason` is `'install'`, `'update'`, or
// `'chrome_update'`). No return value; the side effect is writing a brand
// new default profile and default settings object into `chrome.storage` so
// the popup and options page have something to display immediately, before
// the user has configured anything.
chrome.runtime.onInstalled.addListener(async (details) => {
  // Only act on a fresh install — an update or Chrome update firing this
  // same event must never overwrite a profile/settings the user already set up.
  if (details.reason !== 'install') return;
  const { core } = globalThis.__Ratio;
  const profile = core.model.createDefaultProfile();
  const settings = core.model.createDefaultSettings(profile.id);
  await core.storage.storageSet('profile:' + profile.id, profile);
  await core.storage.saveProfileIndexEntry(profile.id, profile.name);
  await core.storage.storageSet('settings', settings);
});

// Fires whenever any content script sends a runtime message — right now
// the only sender is content-entry.js's `enforceBlockOnWatchPage`, right
// after it detects the currently playing video matches the active
// profile's block list and has already shown the warning overlay. A
// content script cannot close its own tab directly (there is no
// `chrome.tabs` API available there), so it asks this background script
// to do it instead. Params: `message` (`{ type }` — only
// `'ratio-close-blocked-tab'` is handled, so a future message type
// can be added here without this listener mistakenly reacting to it);
// `sender` (Chrome-provided; `sender.tab.id` identifies which tab sent
// this, without needing the `"tabs"` manifest permission — that's only
// required for reading sensitive Tab fields like `url`/`title`, not for
// `chrome.tabs.remove`). No return value (`true` isn't returned since
// this listener never calls `sendResponse` asynchronously).
chrome.runtime.onMessage.addListener((message, sender) => {
  if (!message || message.type !== 'ratio-close-blocked-tab') return;
  if (!sender.tab || sender.tab.id == null) return;
  chrome.tabs.remove(sender.tab.id);
});
