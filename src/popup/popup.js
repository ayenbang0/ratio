/*
 * popup.js — behavior for the small toolbar popup (src/popup/popup.html).
 *
 * This popup is a thin UI layer over core.storage's settings/profile APIs:
 * it reads and writes the SAME `settings` object the YouTube content
 * scripts read on page load. Edits here take effect in open YouTube tabs
 * via chrome.storage.onChanged, with no reload required. All filtering
 * behavior lives in the content scripts and core modules; this file only
 * paints checkboxes and persists them.
 */
(function () {
  "use strict";
  const { core } = globalThis.__Ratio;

  const $ = (id) => document.getElementById(id);
  const loadingState = $("loadingState");
  const popupContent = $("popupContent");
  const openOptions = $("openOptions");
  const trainEnabled = $("trainEnabled");
  const trainDontRecommend = $("trainDontRecommend");
  const trainRemoveHistory = $("trainRemoveHistory");

  // Reads the current settings, lets `mutator` change them in place, then
  // writes them back — the write is what triggers chrome.storage.onChanged
  // in open YouTube tabs. Storage can fail (e.g. context invalidated while
  // the popup is open); that is expected and reported, never fatal.
  async function updateSettings(mutator) {
    let settings;
    try {
      settings = await core.storage.storageGet("settings");
    } catch (err) {
      console.warn("Ratio popup: failed to read settings", err);
      return;
    }
    if (!settings) return;
    mutator(settings);
    try {
      await core.storage.storageSet("settings", settings);
    } catch (err) {
      console.warn("Ratio popup: failed to save settings", err);
    }
  }

  function surfaceGetter(key, defaultOn) {
    return (s) => {
      const v = (s.surfaces || {})[key];
      return defaultOn ? v !== false : v === true;
    };
  }

  function surfaceSetter(key) {
    return (s, v) => {
      s.surfaces = s.surfaces || {};
      s.surfaces[key] = v;
    };
  }

  function trainGetter(key) {
    return (s) => !!((s.trainSignals || {})[key]);
  }

  function trainSetter(key) {
    return (s, v) => {
      s.trainSignals = s.trainSignals || {};
      s.trainSignals[key] = v;
    };
  }

  // Every checkbox in the popup, as { el, get, set, after? }. One table
  // drives both painting (loadAndRender) and persistence (change events):
  // adding a toggle means adding one row here plus one label in popup.html.
  // Surface defaults: legacy surfaces (home/search/watch/shorts) default
  // ON so old installs don't suddenly stop filtering; newer ones default
  // OFF so old installs don't suddenly start filtering new pages.
  const CHECKBOX_BINDS = [
    { el: $("pauseToggle"), get: (s) => !!s.paused, set: (s, v) => { s.paused = v; } },
    { el: $("surfaceHome"), get: surfaceGetter("home", true), set: surfaceSetter("home") },
    { el: $("surfaceSearch"), get: surfaceGetter("search", true), set: surfaceSetter("search") },
    { el: $("surfaceWatch"), get: surfaceGetter("watchSidebar", true), set: surfaceSetter("watchSidebar") },
    { el: $("surfaceShorts"), get: surfaceGetter("shorts", true), set: surfaceSetter("shorts") },
    { el: $("surfaceHistory"), get: surfaceGetter("history", false), set: surfaceSetter("history") },
    { el: $("surfaceSubs"), get: surfaceGetter("subscriptions", false), set: surfaceSetter("subscriptions") },
    { el: trainEnabled, get: trainGetter("enabled"), set: trainSetter("enabled"), after: syncTrainChildren },
    { el: trainDontRecommend, get: trainGetter("dontRecommendChannel"), set: trainSetter("dontRecommendChannel") },
    { el: trainRemoveHistory, get: trainGetter("removeFromHistory"), set: trainSetter("removeFromHistory") },
    { el: $("autoCloseBlocked"), get: (s) => !!s.autoCloseBlockedTabs, set: (s, v) => { s.autoCloseBlockedTabs = v; } },
  ];

  function syncTrainChildren() {
    const on = trainEnabled.checked;
    trainDontRecommend.disabled = !on;
    trainRemoveHistory.disabled = !on;
  }

  // Profile picker. onChange fires only on real user picks (never on the
  // setValue/setOptions calls in loadAndRender) and persists the new id.
  const profileDropdown = RatioUI.createDropdown({
    options: [],
    ariaLabel: "Active profile",
    onChange: (id) => {
      updateSettings((settings) => {
        settings.activeProfileId = id;
      });
    },
  });
  $("profileSelectMount").appendChild(profileDropdown.el);

  for (const bind of CHECKBOX_BINDS) {
    bind.el.addEventListener("change", () => {
      if (bind.after) bind.after();
      updateSettings((settings) => bind.set(settings, bind.el.checked));
    });
  }

  openOptions.addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
  });

  // Reads settings + profiles concurrently (independent keys), rebuilds
  // the profile dropdown, then paints every checkbox. With no saved
  // settings yet (first run before the service worker wrote defaults),
  // leaves checkboxes at their HTML defaults instead of throwing.
  // migrateSettings is a pure object spread that cannot throw on
  // JSON-serializable storage data, so no try/catch here: a genuine bug
  // must surface, and the boot chain below still reveals the popup.
  async function loadAndRender() {
    const [stored, profiles] = await Promise.all([
      core.storage.storageGet("settings"),
      core.storage.listProfileIds(),
    ]);
    profileDropdown.setOptions(profiles.map((p) => ({ value: p.id, label: p.name })));
    if (!stored) return;
    const settings = core.model.migrateSettings(stored);
    profileDropdown.setValue(settings.activeProfileId);
    for (const bind of CHECKBOX_BINDS) bind.el.checked = bind.get(settings);
    syncTrainChildren();
  }

  // While the storage read is in flight the spinner shows; once it settles
  // (or fails) the real content is revealed — an empty popup the user can
  // act on beats a spinner that never resolves.
  loadAndRender()
    .catch((err) => {
      console.error("Ratio popup: failed to load settings", err);
    })
    .then(() => {
      loadingState.hidden = true;
      popupContent.hidden = false;
    });
})();
