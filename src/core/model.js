/**
 * model.js — factories for Ratio's plain-data shapes (Rule, Category,
 * Profile, Settings) plus settings migration. One job: every object the
 * extension persists or passes around is built here, so field names and
 * defaults stay consistent. No DOM, no storage, no matching logic.
 *
 * Preconditions: factory args are caller-shaped (createCategory takes
 * `{name, color}`); migrateSettings accepts anything (null/malformed
 * yields defaults). Postconditions: every factory returns a fresh,
 * mutable object; factories never throw for well-formed args.
 * Throws: createCategory destructures its arg, so `createCategory()`
 * throws TypeError — loud by design (caller bug, fail fast).
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  /**
   * @typedef {Object} Rule
   * @property {string} type "keyword" | "channelName"
   * @property {string} value text to match (trimmed at match time)
   * @property {string} [groupId] batch id stamping a fetched group
   * @property {string} [groupLabel] display label for that batch
   */

  /**
   * @typedef {Object} Category
   * @property {string} id
   * @property {string} name
   * @property {string} color
   * @property {number} weight 0 = hidden, >0 = share of the feed
   * @property {Rule[]} rules
   */

  /**
   * @typedef {Object} Profile
   * @property {string} id
   * @property {string} name
   * @property {Category[]} categories
   * @property {number} otherWeight share for unmatched videos
   * @property {Rule[]} blockList entries that always hide
   */

  /**
   * @typedef {Object} Settings
   * @property {string} activeProfileId
   * @property {boolean} paused
   * @property {Object<string,boolean>} surfaces per-surface enable flags
   * @property {{enabled:boolean,notInterested:boolean,dontRecommendChannel:boolean,removeFromHistory:boolean}} trainSignals
   * @property {boolean} autoCloseBlockedTabs
   */

  /** @returns {string} collision-resistant id (UUID when available). */
  function generateId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    return `id-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  // Shared body behind createRule/createHardEntry: both are `{type, value}`
  // plus optional fetch-batch stamping. Two names exist because callers
  // (options.js) use the name to say "category match" vs "always block".
  function makeEntry(type, value, group) {
    const entry = { type, value };
    if (group) {
      entry.groupId = group.id;
      entry.groupLabel = group.label;
    }
    return entry;
  }

  /** @returns {Rule} category-match rule. `group` stamps a fetched batch. */
  function createRule(type, value, group) {
    return makeEntry(type, value, group);
  }

  /** @returns {Rule} block-list entry (same shape, block intent). */
  function createHardEntry(type, value, group) {
    return makeEntry(type, value, group);
  }

  /** @returns {Category} new category with weight 0 (hidden until dialed). */
  function createCategory({ name, color }) {
    return { id: generateId(), name, color, weight: 0, rules: [] };
  }

  /** @returns {Profile} starter profile: no categories, all weight on other. */
  function createDefaultProfile() {
    return { id: generateId(), name: "Default", categories: [], otherWeight: 100, blockList: [] };
  }

  /** @returns {Settings} defaults with `activeProfileId` selected. */
  function createDefaultSettings(activeProfileId) {
    return {
      activeProfileId,
      paused: false,
      surfaces: {
        home: true,
        search: true,
        watchSidebar: true,
        shorts: true,
        history: false,
        subscriptions: false,
      },
      // Opt-in training signals. Default OFF: cosmetic hide only.
      trainSignals: {
        enabled: false,
        notInterested: true,
        dontRecommendChannel: false,
        removeFromHistory: false,
      },
      // Disruptive fallbacks. Default OFF for Store safety.
      autoCloseBlockedTabs: false,
    };
  }

  // Non-object inputs (null, strings, arrays from corrupt storage) collapse
  // to {} so the spreads below yield defaults instead of char-spread garbage.
  // If this fails: corrupt stored settings crash the popup/options on load.
  function asRecord(v) {
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  }

  /**
   * Fills keys added after the object was stored; preserves user choices.
   * Accepts anything (null/malformed -> defaults); never throws.
   * @param {*} settings stored settings (possibly stale-shaped)
   * @returns {Settings}
   */
  function migrateSettings(settings) {
    const src = asRecord(settings);
    const out = { ...src };
    out.surfaces = {
      home: true,
      search: true,
      watchSidebar: true,
      shorts: true,
      history: false,
      subscriptions: false,
      ...asRecord(src.surfaces),
    };
    out.trainSignals = {
      enabled: false,
      notInterested: true,
      dontRecommendChannel: false,
      removeFromHistory: false,
      ...asRecord(src.trainSignals),
    };
    delete out.autoReload; // Retired setting: the page is never reloaded.
    if (typeof out.autoCloseBlockedTabs !== "boolean") out.autoCloseBlockedTabs = false;
    return out;
  }

  core.model = {
    generateId,
    createRule,
    createHardEntry,
    createCategory,
    createDefaultProfile,
    createDefaultSettings,
    migrateSettings,
  };
})(globalThis);

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.__Ratio;
}
