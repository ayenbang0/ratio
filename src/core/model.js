/*
 * model.js — the "data model" factory file.
 *
 * What this file is for: nearly everything Ratio keeps track of (a
 * user's rules, categories, profiles, and top-level settings) is a plain
 * JavaScript object with a specific shape. Rather than letting every part of
 * the extension build those objects by hand (and risk typos or missing
 * fields), this file provides small "factory" functions that always build
 * them the same, correct way. Think of it like a form template: instead of
 * everyone drawing their own form, they all use the one printed here.
 *
 * This file attaches its exports to `globalThis.__Ratio.core.model` so
 * that other plain <script> files (which have no import/export system) can
 * reach these functions as `window.__Ratio.core.model.createRule(...)`
 * etc. The whole file is wrapped in an immediately-invoked function
 * expression (IIFE) that receives `global` (the browser's `globalThis`) as
 * an argument, which keeps everything inside from leaking into the global
 * scope except for the one `__Ratio` namespace object.
 */
(function (global) {
  // Grab (or create, if this is the first core file to load) the shared
  // `__Ratio` namespace object that all of Ratio's scripts hang
  // their exports off of. `global.__Ratio = global.__Ratio || {}` means
  // "use the existing one if present, otherwise start with an empty object".
  const ns = (global.__Ratio = global.__Ratio || {});
  // Same idea, one level deeper: this is where all "core" (shared business
  // logic, as opposed to UI) modules attach themselves.
  const core = (ns.core = ns.core || {});

  // generateId(): creates a random, unique-enough string to use as an ID for
  // a rule, category, or profile so that two different items are never
  // confused with each other.
  // Parameters: none.
  // Returns: a string that looks either like a UUID (e.g.
  // "3fa85f64-5717-4562-b3fc-2c963f66afa6") when the browser supports the
  // built-in `crypto.randomUUID()`, or a fallback string built from the
  // current timestamp plus a random chunk of text when it doesn't.
  function generateId() {
    // Prefer the browser's built-in secure random UUID generator when it's
    // available — it's the most reliable way to avoid ID collisions.
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    // Fallback for older/unusual environments that lack `crypto.randomUUID`:
    // stitch together the current time (in milliseconds) and a random base-36
    // string (letters + digits) so the ID is still extremely unlikely to
    // collide with any other generated ID.
    return `id-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  // createRule(type, value, group): builds a small "rule" object used
  // inside a category or block list to describe a matching condition
  // (for example, "title contains the word X" or "channel name equals Y").
  // Parameters: `type` — a short string tag saying what kind of rule this
  // is (e.g. "keyword", "channelName"); `value` — the text/value to match
  // against, whose meaning depends on `type`; `group` (optional) — `{ id,
  // label }` stamping this rule as one of a batch generated together by
  // options.js's "Add Keywords from Video" fetcher (see
  // createVideoTagFetcher/fetchVideoTagsAsKeywords), so the options page
  // can render every rule from the same fetch as one collapsible group
  // instead of a dozen loose rows. Manually-added rules omit `group`
  // entirely and render individually.
  // Returns: a plain `{ type, value }` object, plus `groupId`/`groupLabel`
  // when `group` is given.
  function createRule(type, value, group) {
    const rule = { type, value };
    if (group) {
      rule.groupId = group.id;
      rule.groupLabel = group.label;
    }
    return rule;
  }

  // createHardEntry(type, value, group): builds an entry for the block
  // list. It looks identical in shape to a rule (same `{ type, value }`
  // shape, plus the same optional `group` stamping as createRule above)
  // but is named separately because conceptually a "hard" entry is a
  // forced always-block decision rather than a category match.
  // Parameters: `type` — what kind of thing is being matched (e.g.
  // "channelName", "keyword"); `value` — the specific text/value to
  // match; `group` (optional) — see createRule above.
  // Returns: a plain `{ type, value }` object, plus `groupId`/`groupLabel`
  // when `group` is given.
  function createHardEntry(type, value, group) {
    const entry = { type, value };
    if (group) {
      entry.groupId = group.id;
      entry.groupLabel = group.label;
    }
    return entry;
  }

  // createCategory({ name, color }): builds a new "category" — a named
  // bucket (like "Cooking" or "Gaming") that videos can be sorted into based
  // on rules the user defines, along with a slider "weight" controlling how
  // much of that category the user wants to see.
  // Parameters: a single object with `name` (the category's display name,
  // a string) and `color` (a color used to show the category in the UI).
  // Returns: a new category object containing a freshly generated `id`, the
  // given `name` and `color`, a `weight` of 0 (i.e. "show none of this yet"
  // until the user adjusts it), and an empty `rules` array ready to be
  // filled in with matching rules.
  function createCategory({ name, color }) {
    return {
      id: generateId(),
      name,
      color,
      weight: 0,
      rules: [],
    };
  }

  // createDefaultProfile(): builds the starter "profile" object that a
  // brand-new install (or a user creating a new profile) begins with. A
  // profile bundles together everything needed to filter/curate videos for
  // one particular configuration: its categories, block list, and how much
  // weight goes to videos that don't match any category. There is no
  // allow/pin list — Ratio only ever removes unwanted content
  // (via the block list and low category weights); it never needs a
  // separate "always force-show this" mechanism, since clicking through to
  // an actual video is always still possible unless it's specifically
  // blocked (see content-entry.js's watch-page block enforcement).
  // Parameters: none.
  // Returns: a new profile object with a freshly generated `id`, the name
  // "Default", no categories yet, `otherWeight` of 100 (meaning: until the
  // user creates categories, 100% of the "leftover" slider budget goes to
  // uncategorized videos), and an empty block list.
  function createDefaultProfile() {
    return {
      id: generateId(),
      name: "Default",
      categories: [],
      otherWeight: 100,
      blockList: [],
    };
  }

  // createDefaultSettings(activeProfileId): builds the extension's
  // top-level settings object — the small amount of global state that isn't
  // tied to any one profile, such as which profile is currently active,
  // whether the extension is paused, and which YouTube page "surfaces"
  // (areas of the site) it should be active on.
  // Parameters: `activeProfileId` — the ID of the profile that should be
  // marked as the currently selected/active one.
  // Returns: a settings object with `activeProfileId` set to the given
  // value, `paused` set to `false` (extension runs by default), and a
  // `surfaces` map turning on filtering for the home page, search results,
  // the watch-page sidebar, and Shorts.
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
      // Opt-in YouTube training signals. Default OFF: cosmetic hide only.
      // When enabled, content scripts may click YouTube's own
      // "Not interested" / "Don't recommend channel" items within budget.
      trainSignals: {
        enabled: false,
        notInterested: true,
        dontRecommendChannel: false,
        removeFromHistory: false,
      },
      // Disruptive supply fallbacks. Default OFF for Store safety:
      // scrolling is always allowed; auto-reload and auto-close of
      // blocked watch pages require explicit opt-in.
      autoReload: false,
      autoCloseBlockedTabs: false,
    };
  }

  function migrateSettings(settings) {
    const out = settings && typeof settings === "object" ? { ...settings } : {};
    out.surfaces = {
      home: true,
      search: true,
      watchSidebar: true,
      shorts: true,
      history: false,
      subscriptions: false,
      ...((settings && settings.surfaces) || {}),
    };
    out.trainSignals = {
      enabled: false,
      notInterested: true,
      dontRecommendChannel: false,
      removeFromHistory: false,
      ...((settings && settings.trainSignals) || {}),
    };
    if (typeof out.autoReload !== "boolean") out.autoReload = false;
    if (typeof out.autoCloseBlockedTabs !== "boolean") out.autoCloseBlockedTabs = false;
    return out;
  }

  // The final `core.model` object is what the rest of the extension
  // actually uses — it collects every factory function above under one
  // name so other scripts can call e.g.
  // `__Ratio.core.model.createDefaultProfile()`.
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
