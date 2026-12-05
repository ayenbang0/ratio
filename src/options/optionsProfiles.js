/*
 * optionsProfiles.js — profile load/save/switch plus global settings writes.
 *
 * Job: move profiles and settings between chrome.storage.sync and the
 * editor state, and persist the current profile's edits on Save.
 * Contract: sanitizeProfileForSave(profile) returns a trimmed,
 * empty-rule-free copy (the live profile is untouched). loadProfile is
 * ticketed — only the newest call publishes. Save writes the sanitized copy
 * under the id captured up-front (a mid-save profile switch can't redirect
 * it). QuotaExceededError shows the quota banner; any other error is
 * re-thrown. mountProfileDropdown(onSelect) must run before init().
 */
(function () {
  const ns = (globalThis.__Ratio = globalThis.__Ratio || {});
  const options = (ns.options = ns.options || {});

  // A persist-safe copy: every rule/block value trimmed, empty entries
  // dropped (an empty keyword would match every video). Group ids ride along.
  function sanitizeProfileForSave(profile) {
    const clean = (entries) => {
      const out = [];
      (entries || []).forEach((r) => {
        const value = String(r.value == null ? "" : r.value).trim();
        if (value) out.push({ ...r, value });
      });
      return out;
    };
    return {
      ...profile,
      categories: (profile.categories || []).map((c) => ({ ...c, rules: clean(c.rules) })),
      blockList: clean(profile.blockList),
    };
  }

  // Repaints the whole editor from state.currentProfile, clearing everything
  // when no profile exists.
  function renderEditor() {
    const { state, els } = options;
    if (!state.currentProfile) {
      els.profileNameInput.value = "";
      options.clearList(els.categoriesList);
      options.clearList(els.blockList);
      return;
    }
    els.profileNameInput.value = state.currentProfile.name || "";
    options.renderCategories();
    options.renderHardEntryList(els.blockList, state.currentProfile.blockList);
  }

  // Rebuilds the picker options, marking the active profile, and disables
  // Delete while only one profile remains (there must always be one).
  function renderProfileSelect() {
    const { state } = options;
    if (!state.profileDropdown) return;
    state.profileDropdown.setOptions(
      state.profileIndex.map((p) => ({
        value: p.id,
        label: p.name + (state.settings && state.settings.activeProfileId === p.id ? " (active)" : ""),
      }))
    );
    options.els.deleteProfileBtn.disabled = state.profileIndex.length <= 1;
  }

  // Switches the editor to a different profile. Ticketed: a slow earlier
  // load finishing late can't overwrite a later one; id and profile publish
  // together so Save can't pair old data with a new id.
  async function loadProfile(id) {
    const core = globalThis.__Ratio.core;
    const { state, els } = options;
    const seq = ++state.loadSeq;
    state.loadingProfile = true;
    options.syncSaveBtn();
    if (els.profileLoadingSpinner) els.profileLoadingSpinner.hidden = false;
    let loaded = null;
    try {
      loaded = id ? await core.storage.storageGet("profile:" + id) : null;
    } finally {
      if (seq === state.loadSeq) {
        state.loadingProfile = false;
        options.syncSaveBtn();
        if (els.profileLoadingSpinner) els.profileLoadingSpinner.hidden = true;
      }
    }
    if (seq !== state.loadSeq) return;
    state.currentProfileId = id;
    state.currentProfile = loaded;
    options.renderEditor();
    [els.categoriesList, els.blockList].forEach((el) => {
      el.classList.remove("view-enter");
      void el.offsetHeight;
      el.classList.add("view-enter");
    });
  }

  // Reloads the profile id/name index and global settings, then repaints
  // the picker and training section. Called after anything that
  // adds/removes/renames a profile or flips the active one.
  async function refreshIndexAndSettings() {
    const core = globalThis.__Ratio.core;
    const { state } = options;
    state.profileIndex = await core.storage.listProfileIds();
    try {
      state.settings = core.model.migrateSettings(await core.storage.storageGet("settings"));
    } catch (e) {
      state.settings = await core.storage.storageGet("settings");
    }
    options.renderProfileSelect();
    options.renderTrainingSection();
  }

  // Read-modify-write of global settings. The popup can change settings
  // while this page is open, so the stored object is re-read fresh (never
  // the in-memory copy); mutator returning false means "nothing to write".
  // Chained so two quick changes can't interleave their halves.
  function updateSettings(mutator) {
    const core = globalThis.__Ratio.core;
    const { state } = options;
    const run = async () => {
      const fresh = core.model.migrateSettings(await core.storage.storageGet("settings"));
      if (mutator(fresh) === false) {
        state.settings = fresh;
        return;
      }
      await core.storage.storageSet("settings", fresh);
      state.settings = fresh;
    };
    const result = state.settingsQueue.then(run, run);
    state.settingsQueue = result.catch(() => {});
    return result;
  }

  async function persistSettingsField(mutator) {
    const core = globalThis.__Ratio.core;
    const { state } = options;
    if (!state.settings) return;
    try {
      await options.updateSettings(mutator);
      options.showSavedBanner();
    } catch (e) {
      if (e instanceof core.storage.QuotaExceededError) options.showQuotaBanner();
      else throw e;
    }
  }

  // Writes a brand-new profile plus its index entry. If the index write
  // fails partway, the half-created profile is removed again so it never
  // lingers as an orphan. Quota failure shows the banner (returns false);
  // anything else is re-thrown.
  async function persistNewProfile(profile) {
    const core = globalThis.__Ratio.core;
    const key = "profile:" + profile.id;
    try {
      try {
        await core.storage.storageSet(key, profile);
        await core.storage.saveProfileIndexEntry(profile.id, profile.name);
      } catch (e) {
        try {
          await core.storage.storageRemove(key);
        } catch (cleanupErr) {
          console.warn("Ratio: failed to remove half-created profile.", cleanupErr);
        }
        throw e;
      }
      return true;
    } catch (e) {
      if (e instanceof core.storage.QuotaExceededError) {
        options.showQuotaBanner();
        return false;
      }
      throw e;
    }
  }

  // The custom dropdown replacing a native <select> for picking the edited
  // profile. Starts empty; refreshIndexAndSettings() populates it for real.
  function mountProfileDropdown(onSelect) {
    const { state, els } = options;
    state.profileDropdown = RatioUI.createDropdown({
      options: [],
      ariaLabel: "Active profile",
      onChange: onSelect,
    });
    els.profileSelectMount.appendChild(state.profileDropdown.el);
  }

  // Page entry point: clears stale banners, loads index/settings, opens the
  // active profile (or the first available one).
  async function init() {
    const { state } = options;
    options.hideBanners();
    await options.refreshIndexAndSettings();
    const initialId =
      (state.settings && state.settings.activeProfileId) ||
      (state.profileIndex[0] && state.profileIndex[0].id) ||
      null;
    if (initialId) {
      state.profileDropdown.setValue(initialId);
      await options.loadProfile(initialId);
    }
  }

  options.sanitizeProfileForSave = sanitizeProfileForSave;
  options.renderEditor = renderEditor;
  options.renderProfileSelect = renderProfileSelect;
  options.loadProfile = loadProfile;
  options.refreshIndexAndSettings = refreshIndexAndSettings;
  options.updateSettings = updateSettings;
  options.persistSettingsField = persistSettingsField;
  options.persistNewProfile = persistNewProfile;
  options.mountProfileDropdown = mountProfileDropdown;
  options.init = init;
})();
