/*
 * popup.js — behavior for the small toolbar popup (src/popup/popup.html).
 *
 * WHAT THIS FILE DOES:
 * This popup is a lightweight, fast-access control panel. It reads and
 * writes the SAME `settings` object (via core.storage) that every
 * YouTube content script reads on page load. That means any change made
 * here — switching the active profile, pausing the extension, toggling
 * a surface checkbox — is not "popup-only" state; it is the shared
 * source of truth. Because content-entry.js (running in already-open
 * YouTube tabs) listens for chrome.storage.onChanged, edits made in
 * this popup take effect on those open tabs within about a second,
 * with no page reload required.
 *
 * WHAT THIS FILE DOES NOT DO:
 * It never talks to YouTube tabs directly and has no filtering logic of
 * its own — it is purely a thin UI layer over core.storage's
 * settings/profile APIs. All the actual filtering behavior lives in the
 * content scripts and core modules this popup merely configures.
 */
(function () {
  // core.storage exposes the settings/profile read-write API shared by
  // every page in this extension (popup, options, content scripts).
  const { core } = globalThis.__Ratio;

  // Cache every DOM element this popup drives. Each id below is also
  // read by src/popup/popup.html and MUST stay in sync with it.
  // profileSelectMount is an empty <div> a custom RatioUI dropdown
  // gets mounted into (see profileDropdown below) — not a native
  // <select>, so there's no .value/.addEventListener("change") on it.
  const profileSelectMount = document.getElementById("profileSelectMount");
  const pauseToggle = document.getElementById("pauseToggle");
  const surfaceHome = document.getElementById("surfaceHome");
  const surfaceSearch = document.getElementById("surfaceSearch");
  const surfaceWatch = document.getElementById("surfaceWatch");
  const surfaceShorts = document.getElementById("surfaceShorts");
  const surfaceHistory = document.getElementById("surfaceHistory");
  const surfaceSubs = document.getElementById("surfaceSubs");
  const trainEnabled = document.getElementById("trainEnabled");
  const trainDontRecommend = document.getElementById("trainDontRecommend");
  const trainRemoveHistory = document.getElementById("trainRemoveHistory");
  const autoReload = document.getElementById("autoReload");
  const autoCloseBlocked = document.getElementById("autoCloseBlocked");
  const openOptions = document.getElementById("openOptions");
  // The brief loading spinner (#loadingState) and the real content
  // wrapper (#popupContent) it's swapped out for once loadAndRender()'s
  // storage read resolves — see the call at the bottom of this file.
  const loadingState = document.getElementById("loadingState");
  const popupContent = document.getElementById("popupContent");

  // The custom dropdown that replaces a native <select> for picking the
  // active profile — see src/shared/dropdown.js. Its onChange fires only
  // from a real user pick (never from loadAndRender()'s own setValue()
  // calls below, which pass no {notify:true}) and immediately persists
  // the new active profile id, the same as the old <select>'s "change"
  // listener used to.
  const profileDropdown = RatioUI.createDropdown({
    options: [],
    ariaLabel: "Active profile",
    onChange: (id) => {
      updateSettings((settings) => {
        settings.activeProfileId = id;
      });
    },
  });
  profileSelectMount.appendChild(profileDropdown.el);

  // Runs once, immediately when the popup opens (see the call at the
  // bottom of this file). Fetches the current settings and the list of
  // saved profiles from storage, then paints the whole popup UI to
  // match: rebuilds the profile dropdown's options, and sets every
  // checkbox's checked state from the corresponding settings field.
  // If no settings exist yet (e.g. first install, before defaults are
  // written), it still populates the profile list but leaves the
  // checkboxes at their HTML defaults rather than throwing.
  async function loadAndRender() {
    let settings = await core.storage.storageGet("settings");
    const profiles = await core.storage.listProfileIds();

    // Rebuild the profile dropdown's options from scratch every time the
    // popup opens, in case a profile was added/renamed/removed since the
    // popup was last open (e.g. from the options page in another tab).
    profileDropdown.setOptions(profiles.map((p) => ({ value: p.id, label: p.name })));

    // No settings saved yet (e.g. very first run before defaults are
    // written) — leave the checkboxes at their HTML defaults instead
    // of crashing on undefined fields below.
    if (!settings) return;
    try {
      settings = core.model.migrateSettings(settings);
    } catch (e) {}

    profileDropdown.setValue(settings.activeProfileId);
    pauseToggle.checked = !!settings.paused;
    const surfaces = settings.surfaces || {};
    // Legacy surfaces default on; new ones (history, subscriptions)
    // default off so older installs don't suddenly filter new pages.
    surfaceHome.checked = surfaces.home !== false;
    surfaceSearch.checked = surfaces.search !== false;
    surfaceWatch.checked = surfaces.watchSidebar !== false;
    surfaceShorts.checked = surfaces.shorts !== false;
    if (surfaceHistory) surfaceHistory.checked = surfaces.history === true;
    if (surfaceSubs) surfaceSubs.checked = surfaces.subscriptions === true;
    const train = settings.trainSignals || {};
    if (trainEnabled) trainEnabled.checked = !!train.enabled;
    if (trainDontRecommend) trainDontRecommend.checked = !!train.dontRecommendChannel;
    if (trainRemoveHistory) trainRemoveHistory.checked = !!train.removeFromHistory;
    if (autoReload) autoReload.checked = !!settings.autoReload;
    if (autoCloseBlocked) autoCloseBlocked.checked = !!settings.autoCloseBlockedTabs;
    syncTrainChildren();
  }

  function syncTrainChildren() {
    const on = trainEnabled && trainEnabled.checked;
    if (trainDontRecommend) trainDontRecommend.disabled = !on;
    if (trainRemoveHistory) trainRemoveHistory.disabled = !on;
  }

  // Shared helper used by every control's change handler below: reads
  // the current settings, lets the caller-supplied `mutator` function
  // change whichever field it cares about in place, then writes the
  // whole settings object back to storage. Writing through
  // core.storage.storageSet is what triggers chrome.storage.onChanged
  // in any open YouTube tab, so this one write is what actually makes
  // a popup toggle take effect on the page.
  async function updateSettings(mutator) {
    const settings = await core.storage.storageGet("settings");
    if (!settings) return;
    mutator(settings);
    await core.storage.storageSet("settings", settings);
  }

  // Fires when the user checks/unchecks "Pause". When paused, the
  // content scripts stop filtering entirely regardless of the active
  // profile's rules — this is the global kill switch.
  pauseToggle.addEventListener("change", () => {
    updateSettings((settings) => {
      settings.paused = pauseToggle.checked;
    });
  });

  // Fires when the user toggles the "Home" surface checkbox, turning
  // filtering on/off for the YouTube home feed specifically.
  surfaceHome.addEventListener("change", () => {
    updateSettings((settings) => {
      settings.surfaces = settings.surfaces || {};
      settings.surfaces.home = surfaceHome.checked;
    });
  });

  // Fires when the user toggles the "Search" surface checkbox, turning
  // filtering on/off for YouTube search results specifically.
  surfaceSearch.addEventListener("change", () => {
    updateSettings((settings) => {
      settings.surfaces = settings.surfaces || {};
      settings.surfaces.search = surfaceSearch.checked;
    });
  });

  // Fires when the user toggles the "Watch Sidebar" surface checkbox,
  // turning filtering on/off for the up-next/recommended sidebar shown
  // next to a playing video.
  surfaceWatch.addEventListener("change", () => {
    updateSettings((settings) => {
      settings.surfaces = settings.surfaces || {};
      settings.surfaces.watchSidebar = surfaceWatch.checked;
    });
  });

  // Fires when the user toggles the "Shorts" surface checkbox, turning
  // filtering on/off for the YouTube Shorts feed/shelf specifically.
  surfaceShorts.addEventListener("change", () => {
    updateSettings((settings) => {
      settings.surfaces = settings.surfaces || {};
      settings.surfaces.shorts = surfaceShorts.checked;
    });
  });

  if (surfaceHistory) {
    surfaceHistory.addEventListener("change", () => {
      updateSettings((settings) => {
        settings.surfaces = settings.surfaces || {};
        settings.surfaces.history = surfaceHistory.checked;
      });
    });
  }

  if (surfaceSubs) {
    surfaceSubs.addEventListener("change", () => {
      updateSettings((settings) => {
        settings.surfaces = settings.surfaces || {};
        settings.surfaces.subscriptions = surfaceSubs.checked;
      });
    });
  }

  if (trainEnabled) {
    trainEnabled.addEventListener("change", () => {
      syncTrainChildren();
      updateSettings((settings) => {
        settings.trainSignals = settings.trainSignals || {};
        settings.trainSignals.enabled = trainEnabled.checked;
      });
    });
  }

  if (trainDontRecommend) {
    trainDontRecommend.addEventListener("change", () => {
      updateSettings((settings) => {
        settings.trainSignals = settings.trainSignals || {};
        settings.trainSignals.dontRecommendChannel = trainDontRecommend.checked;
      });
    });
  }

  if (trainRemoveHistory) {
    trainRemoveHistory.addEventListener("change", () => {
      updateSettings((settings) => {
        settings.trainSignals = settings.trainSignals || {};
        settings.trainSignals.removeFromHistory = trainRemoveHistory.checked;
      });
    });
  }

  if (autoReload) {
    autoReload.addEventListener("change", () => {
      updateSettings((settings) => {
        settings.autoReload = autoReload.checked;
      });
    });
  }

  if (autoCloseBlocked) {
    autoCloseBlocked.addEventListener("change", () => {
      updateSettings((settings) => {
        settings.autoCloseBlockedTabs = autoCloseBlocked.checked;
      });
    });
  }

  // Fires when the user clicks "Open full settings". Opens the
  // extension's dedicated options page (src/options/options.html) via
  // the standard chrome.runtime API rather than a plain link, so it
  // opens/focuses the browser's registered options tab for this
  // extension instead of a generic new tab.
  openOptions.addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
  });

  // Kick off the initial render as soon as this script runs (the popup
  // has just been opened by the user clicking the toolbar icon). While
  // the async storage read is in flight, #loadingState's spinner stays
  // visible and #popupContent stays hidden; once it resolves (settings
  // read, or not — either way the render is done), swap the spinner out
  // for the real, now-populated content. The `.catch()` is a safety net:
  // if loadAndRender() ever throws (a storage API error, a malformed
  // saved settings object, etc.), the popup must still reveal whatever
  // content it has rather than leaving the user staring at a spinner
  // that never resolves — a visibly broken/empty popup is recoverable
  // (the user can open full settings or retry), an infinite spinner isn't.
  loadAndRender()
    .catch((err) => {
      console.error("Ratio popup: failed to load settings", err);
    })
    .then(() => {
      loadingState.hidden = true;
      popupContent.hidden = false;
    });
})();
