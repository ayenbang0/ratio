/*
 * optionsState.js — the single mutable editor-state object + cached DOM handles.
 *
 * Job: own every piece of mutable options-page state in ONE explicit object
 * (instead of scattered module-level variables) and cache every load-bearing
 * DOM element by id.
 * Contract: options.state is the only mutable editor state; options.els ids
 * MUST keep existing exactly as-is (options.html markup may change freely
 * otherwise). syncSaveBtn() disables Save while a save or profile load is
 * in flight. Throws nothing.
 */
(function () {
  const ns = (globalThis.__Ratio = globalThis.__Ratio || {});
  const options = (ns.options = ns.options || {});

  // In-memory editor state, rebuilt from chrome.storage.sync on load and
  // mutated directly by input listeners. Nothing is written back to storage
  // until the user clicks Save.
  options.state = {
    profileIndex: [], // [{ id, name }, ...] summary list for the picker
    settings: null, // { activeProfileId } global settings object
    currentProfileId: null, // id of the profile currently being edited
    currentProfile: null, // the full profile object currently being edited
    dragFromIndex: null, // index of the category row being dragged, or null
    dials: [], // live dial widgets; dials[i] belongs to categories[i], dials[categories.length] to Other
    ruleRowDropdowns: new WeakMap(), // rule row element -> its type dropdown (destroyed with the row)
    loadSeq: 0, // ticket counter so only the newest loadProfile() may publish
    loadingProfile: false,
    saving: false,
    settingsQueue: Promise.resolve(), // chains settings read-modify-writes so they can't interleave
    profileDropdown: null, // custom picker mounted into profileSelectMount (created by mountProfileDropdown)
  };

  // Every id in this block is load-bearing: options.html styling can change
  // freely, but these ids must keep existing exactly as-is.
  options.els = {
    profileSelectMount: document.getElementById("profileSelectMount"),
    setActiveBtn: document.getElementById("setActiveBtn"),
    profileLoadingSpinner: document.getElementById("profileLoadingSpinner"),
    newProfileBtn: document.getElementById("newProfileBtn"),
    duplicateProfileBtn: document.getElementById("duplicateProfileBtn"),
    deleteProfileBtn: document.getElementById("deleteProfileBtn"),
    profileNameInput: document.getElementById("profileNameInput"),
    categoriesList: document.getElementById("categoriesList"),
    addCategoryBtn: document.getElementById("addCategoryBtn"),
    otherDialMount: document.getElementById("otherDialMount"),
    blockList: document.getElementById("blockList"),
    addBlockRuleBtn: document.getElementById("addBlockRuleBtn"),
    blockVideoFetchMount: document.getElementById("blockVideoFetchMount"),
    saveBtn: document.getElementById("saveBtn"),
    quotaBanner: document.getElementById("quotaBanner"),
    savedBanner: document.getElementById("savedBanner"),
    trainEnabledEl: document.getElementById("trainEnabled"),
    trainDontRecommendEl: document.getElementById("trainDontRecommend"),
    trainRemoveHistoryEl: document.getElementById("trainRemoveHistory"),
    autoCloseOptEl: document.getElementById("autoCloseOpt"),
    viewAuditBtn: document.getElementById("viewAuditBtn"),
    clearAuditBtn: document.getElementById("clearAuditBtn"),
    auditLogEl: document.getElementById("auditLog"),
  };

  options.syncSaveBtn = function syncSaveBtn() {
    const { state, els } = options;
    els.saveBtn.disabled = state.saving || state.loadingProfile;
  };
})();
