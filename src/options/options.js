/*
 * options.js — top-level wiring for the options page.
 *
 * Job: mount the profile picker, wire every static control to its handler,
 * and boot the page. All rendering/state/storage logic lives in the sibling
 * options*.js modules (loaded before this file); this file only connects
 * them to DOM events.
 * Contract: script order in options.html must load every options*.js module
 * before this file. Behavior, ids, storage keys, and saved-profile shape are
 * unchanged from the original single-file version. QuotaExceededError shows
 * the quota banner; any other storage error is re-thrown, never swallowed.
 */
(function () {
  const core = globalThis.__Ratio.core;
  const options = globalThis.__Ratio.options;
  const { state, els } = options;

  options.mountProfileDropdown((id) => options.loadProfile(id));

  // Marks the loaded profile as the extension's active one (what
  // content-entry.js applies on YouTube). Independent of Save — it only
  // flips which profile is active, not persisting unsaved edits.
  els.setActiveBtn.addEventListener("click", async () => {
    if (!state.currentProfileId) return;
    const id = state.currentProfileId;
    try {
      await options.updateSettings((s) => {
        s.activeProfileId = id;
      });
      options.renderProfileSelect();
      options.showSavedBanner();
    } catch (e) {
      if (e instanceof core.storage.QuotaExceededError) options.showQuotaBanner();
      else throw e;
    }
  });

  // Creates a brand-new default profile, persists it, switches to it.
  els.newProfileBtn.addEventListener("click", async () => {
    const profile = core.model.createDefaultProfile();
    profile.name = "New Profile";
    if (!(await options.persistNewProfile(profile))) return;
    await options.refreshIndexAndSettings();
    state.profileDropdown.setValue(profile.id);
    await options.loadProfile(profile.id);
  });

  // Deep-copies the current profile under a new id ("<name> Copy").
  els.duplicateProfileBtn.addEventListener("click", async () => {
    if (!state.currentProfile) return;
    const copy = JSON.parse(JSON.stringify(state.currentProfile));
    copy.id = core.model.generateId();
    copy.name = state.currentProfile.name + " Copy";
    if (!(await options.persistNewProfile(copy))) return;
    await options.refreshIndexAndSettings();
    state.profileDropdown.setValue(copy.id);
    await options.loadProfile(copy.id);
  });

  // Deletes the current profile (never the last one); if it was active,
  // falls back to whichever profile is now first so one is always active.
  els.deleteProfileBtn.addEventListener("click", async () => {
    if (!state.currentProfileId || !state.currentProfile || state.profileIndex.length <= 1) return;
    if (!confirm(`Delete profile "${state.currentProfile.name}"? This cannot be undone.`)) return;
    const deletedId = state.currentProfileId;
    try {
      await core.storage.storageRemove("profile:" + deletedId);
      await core.storage.removeProfileIndexEntry(deletedId);
      const remaining = await core.storage.listProfileIds();
      await options.updateSettings((s) => {
        if (s.activeProfileId !== deletedId) return false;
        const fallback = remaining[0] && remaining[0].id;
        s.activeProfileId = fallback || null;
      });
    } catch (e) {
      if (e instanceof core.storage.QuotaExceededError) {
        options.showQuotaBanner();
      } else {
        throw e;
      }
    }
    await options.refreshIndexAndSettings();
    const nextId = (state.profileIndex[0] && state.profileIndex[0].id) || null;
    state.profileDropdown.setValue(nextId || "");
    await options.loadProfile(nextId);
  });

  // Typing updates the in-memory profile immediately; persisted on Save.
  els.profileNameInput.addEventListener("input", () => {
    if (state.currentProfile) state.currentProfile.name = els.profileNameInput.value;
  });

  // Appends a blank category, animating just the new card in (a full
  // renderCategories() would replay every card's entrance).
  els.addCategoryBtn.addEventListener("click", () => {
    if (!state.currentProfile) return;
    const category = core.model.createCategory({ name: "New Category", color: "#9CAF88" });
    state.currentProfile.categories.push(category);
    options.appendCategoryRow(category);
  });

  // Appends a blank block rule, animating just the new row in.
  els.addBlockRuleBtn.addEventListener("click", () => {
    if (!state.currentProfile) return;
    const rule = core.model.createHardEntry("keyword", "");
    state.currentProfile.blockList.push(rule);
    options.appendRuleRow(els.blockList, rule, state.currentProfile.blockList);
  });

  // Persists every in-memory edit. chrome.storage.sync has a ~100KB budget;
  // QuotaExceededError is the ONE recoverable error (quota banner); anything
  // else is re-thrown, never mistaken for quota. A second click mid-save is
  // ignored — overlapping saves would race each other's writes.
  els.saveBtn.addEventListener("click", async () => {
    if (!state.currentProfile || state.saving || state.loadingProfile) return;
    state.saving = true;
    options.syncSaveBtn();
    // Captured up front so a mid-save profile switch can't redirect the
    // write onto a different id than the data belongs to.
    const profileId = state.currentProfileId;
    const toSave = options.sanitizeProfileForSave(state.currentProfile);
    try {
      await core.storage.storageSet("profile:" + profileId, toSave);
      await core.storage.saveProfileIndexEntry(profileId, toSave.name);
      await options.refreshIndexAndSettings();
      options.showSavedBanner();
    } catch (e) {
      if (e instanceof core.storage.QuotaExceededError) {
        options.showQuotaBanner();
      } else {
        throw e;
      }
    } finally {
      state.saving = false;
      options.syncSaveBtn();
    }
  });

  // The block list's fetcher is mounted ONCE (unlike category rows, this
  // static section is never rebuilt) — getRules/getContainer read
  // state.currentProfile fresh on every click since switching profiles
  // reassigns it.
  els.blockVideoFetchMount.appendChild(
    options.createVideoTagFetcher({
      getRules: () => state.currentProfile && state.currentProfile.blockList,
      getContainer: () => els.blockList,
      makeEntry: (type, value, group) => core.model.createHardEntry(type, value, group),
    })
  );

  if (els.trainEnabledEl) {
    els.trainEnabledEl.addEventListener("change", () => {
      options.syncTrainingChildren();
      options.persistSettingsField((s) => {
        s.trainSignals = s.trainSignals || {};
        s.trainSignals.enabled = els.trainEnabledEl.checked;
      });
    });
  }
  if (els.trainDontRecommendEl) {
    els.trainDontRecommendEl.addEventListener("change", () => {
      options.persistSettingsField((s) => {
        s.trainSignals = s.trainSignals || {};
        s.trainSignals.dontRecommendChannel = els.trainDontRecommendEl.checked;
      });
    });
  }
  if (els.trainRemoveHistoryEl) {
    els.trainRemoveHistoryEl.addEventListener("change", () => {
      options.persistSettingsField((s) => {
        s.trainSignals = s.trainSignals || {};
        s.trainSignals.removeFromHistory = els.trainRemoveHistoryEl.checked;
      });
    });
  }
  if (els.autoCloseOptEl) {
    els.autoCloseOptEl.addEventListener("change", () => {
      options.persistSettingsField((s) => {
        s.autoCloseBlockedTabs = els.autoCloseOptEl.checked;
      });
    });
  }
  if (els.viewAuditBtn) {
    els.viewAuditBtn.addEventListener("click", () => options.refreshAuditLog());
  }
  if (els.clearAuditBtn) {
    els.clearAuditBtn.addEventListener("click", () => options.clearAuditLog());
  }

  // Static section headers (Profiles/Categories/Block List); per-category
  // toggles wire themselves inside renderCategoryRow.
  options.wireStaticCollapseToggles();

  // First-view entrance, same calm fade+rise as every profile switch.
  document.body.classList.add("view-enter");
  options.init();
})();
