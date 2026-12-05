/*
 * Ratio — options page controller.
 *
 * This script drives the full settings page (src/options/options.html),
 * the "everything editor" for the extension: creating/switching/duplicating/
 * deleting profiles, editing each profile's weighted categories and their
 * match rules, and editing the global block list. The popup
 * (src/popup/popup.html) only offers a compact quick-toggle view of the
 * active profile; anything that needs more screen space happens here.
 *
 * It is wrapped in an IIFE so its many top-level variables (profileIndex,
 * settings, currentProfile, etc.) don't leak into the global scope shared
 * by the other classic <script> tags loaded on this page (model.js,
 * storage.js, ruleEngine.js). Those three scripts attach their exports to
 * `globalThis.__Ratio.core`, which is how this file reaches them without
 * a module bundler. The rotary dial (src/shared/dial.js) and the custom
 * dropdown (src/shared/dropdown.js) are separate small UI components on
 * their own `RatioUI` global, used in place of a native <input
 * type="range"> / <select> wherever this page needs a weight control or a
 * picker.
 */
(function () {
  // Pull in the shared data-model/storage helpers exposed by core/model.js
  // and core/storage.js (loaded as separate <script> tags before this file).
  const { core } = globalThis.__Ratio;
  // The two kinds of match rule a category/block entry can use.
  // Matching a single exact channel id or a single exact video used to be
  // separate rule types ("channelId"/"videoUrl") but were removed —
  // channel id added a confusing exact-id-only option most users had no
  // easy way to find, and matching one exact video was rarely useful on
  // its own; the "fetch tags from a video link" feature further down
  // (createVideoTagFetcher) replaces that second one with something far
  // more useful: paste a video's link and it generates several ordinary
  // keyword rules from that video's own tags/topics automatically.
  const RULE_TYPES = ["keyword", "channelName"];

  // --- Cache every element this script reads/writes by id. All of these
  // ids are load-bearing: options.html's markup/styling can change freely,
  // but every id in this block MUST keep existing exactly as-is. ---
  // profileSelectMount is an empty <div> a custom RatioUI dropdown gets
  // mounted into (see profileDropdown below) — not a native <select>, so
  // there's no .value/.addEventListener("change") on it directly.
  const profileSelectMount = document.getElementById("profileSelectMount");
  const setActiveBtn = document.getElementById("setActiveBtn");
  // Brief spinner shown next to the profile picker while loadProfile()'s
  // storage read is in flight — see loadProfile() below.
  const profileLoadingSpinner = document.getElementById("profileLoadingSpinner");
  const newProfileBtn = document.getElementById("newProfileBtn");
  const duplicateProfileBtn = document.getElementById("duplicateProfileBtn");
  const deleteProfileBtn = document.getElementById("deleteProfileBtn");
  const profileNameInput = document.getElementById("profileNameInput");
  const categoriesList = document.getElementById("categoriesList");
  const addCategoryBtn = document.getElementById("addCategoryBtn");
  const otherDialMount = document.getElementById("otherDialMount");
  const blockList = document.getElementById("blockList");
  const addBlockRuleBtn = document.getElementById("addBlockRuleBtn");
  const blockVideoFetchMount = document.getElementById("blockVideoFetchMount");
  const saveBtn = document.getElementById("saveBtn");
  const quotaBanner = document.getElementById("quotaBanner");
  const savedBanner = document.getElementById("savedBanner");
  const trainEnabledEl = document.getElementById("trainEnabled");
  const trainDontRecommendEl = document.getElementById("trainDontRecommend");
  const trainRemoveHistoryEl = document.getElementById("trainRemoveHistory");
  const autoReloadOptEl = document.getElementById("autoReloadOpt");
  const autoCloseOptEl = document.getElementById("autoCloseOpt");
  const viewAuditBtn = document.getElementById("viewAuditBtn");
  const clearAuditBtn = document.getElementById("clearAuditBtn");
  const auditLogEl = document.getElementById("auditLog");

  // The custom dropdown mounted into profileSelectMount, created once
  // below (after loadProfile/refreshIndexAndSettings are defined, since
  // its onChange calls loadProfile). Declared here so every function in
  // this file can reference it.
  let profileDropdown = null;

  // --- In-memory editor state, rebuilt from chrome.storage.sync on load
  // and mutated directly by every input's event listener below. Nothing is
  // written back to storage until the user clicks Save. ---
  let profileIndex = []; // [{ id, name }, ...] summary list for the <select>
  let settings = null; // { activeProfileId } global settings object
  let currentProfileId = null; // id of the profile currently being edited
  let currentProfile = null; // the full profile object currently being edited
  let dragFromIndex = null; // index of the category-row currently being dragged, or null

  // dials[i] holds the live rotary-dial widget (see src/shared/dial.js)
  // for currentProfile.categories[i], and dials[categories.length] holds
  // the dial for the "Other" catch-all bucket. Rebuilt from scratch every
  // time renderCategories() runs (add/remove/reorder/profile-switch), so
  // its old instances are always destroy()ed first to drop their pointer/
  // keyboard listeners before new ones are created.
  let dials = [];

  // Each rule row's type dropdown, keyed by its row element. A dropdown's
  // menu is a body-level portal with document listeners, so merely
  // discarding the row's DOM (innerHTML = "") would leak both — clearList()
  // looks the dropdowns up here and destroy()s them first.
  const ruleRowDropdowns = new WeakMap();

  // Save/load gating state. `loadSeq` numbers loadProfile() calls so only
  // the newest may publish; `loadingProfile`/`saving` keep Save disabled
  // (and ignored) while a profile read or a previous save is in flight.
  let loadSeq = 0;
  let loadingProfile = false;
  let saving = false;

  function syncSaveBtn() {
    saveBtn.disabled = saving || loadingProfile;
  }

  // Empties `container`, first destroying every rule-type dropdown inside
  // it (see ruleRowDropdowns).
  function clearList(container) {
    container.querySelectorAll(".rule-row").forEach((row) => {
      const dd = ruleRowDropdowns.get(row);
      if (dd) dd.destroy();
    });
    container.innerHTML = "";
  }

  // Returns a copy of `profile` that is safe to persist: every rule/block
  // entry has its value trimmed, and entries whose trimmed value is empty
  // are dropped (an empty keyword or channel name would match every
  // video). groupId/groupLabel and every other field ride along via the
  // spread. The live in-memory profile is left untouched.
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

  // Reads the current profile's weights as one flat array: every
  // category's weight, in order, followed by the "Other" bucket's weight
  // last. This array is always meant to sum to 100 — it's the single
  // source of truth `rebalanceWeights` operates on, and the same order
  // `dials` is kept in.
  function currentWeightsArray() {
    return currentProfile.categories.map((c) => c.weight || 0).concat([currentProfile.otherWeight || 0]);
  }

  // Writes a rebalanced weights array (same shape as currentWeightsArray())
  // back onto the actual profile object: every category's `.weight` plus
  // `otherWeight` for the trailing entry.
  function applyWeightsArray(weights) {
    currentProfile.categories.forEach((c, i) => {
      c.weight = weights[i];
    });
    currentProfile.otherWeight = weights[weights.length - 1];
  }

  // Takes a set of integer weights that already sum to 100 except for
  // rounding error, and nudges them by whole percentage points so they
  // sum to EXACTLY 100 — without touching `weights[lockedIndex]`, which is
  // the one value the user (or a caller) just set on purpose and which
  // must come back out unchanged. This uses the "largest remainder"
  // method: floor every non-locked value, then hand out the few leftover
  // percentage points (100 minus the sum of everything floored) one at a
  // time to whichever non-locked entries had the biggest fractional part
  // that got thrown away by flooring — the values "most cheated" by
  // rounding down get the make-up point first.
  function normalizeWeightsKeepingSum(weights, lockedIndex) {
    const lockedValue = Math.round(weights[lockedIndex]);
    const result = weights.slice();
    const remainders = [];
    let flooredOthersSum = 0;
    for (let i = 0; i < weights.length; i++) {
      if (i === lockedIndex) continue;
      const floored = Math.floor(weights[i]);
      result[i] = floored;
      flooredOthersSum += floored;
      remainders.push({ i, frac: weights[i] - floored });
    }
    let remaining = 100 - lockedValue - flooredOthersSum;
    remainders.sort((a, b) => b.frac - a.frac);
    for (let k = 0; k < remaining && k < remainders.length; k++) {
      result[remainders[k].i] += 1;
    }
    result[lockedIndex] = lockedValue;
    return result;
  }

  // THE core percentage-lock rule the user asked for: every category's
  // weight plus the "Other" bucket's weight always sums to exactly 100,
  // the same way a set of linked pie-chart slices would. Params:
  // `weights` (the full current array from currentWeightsArray()),
  // `changedIndex` (which entry the user just moved), `rawNewValue` (the
  // 0-100 value they moved it to). Returns a brand-new weights array,
  // same length, same order, always summing to exactly 100, where
  // `changedIndex` is exactly `rawNewValue` (clamped/rounded) and every
  // OTHER entry has grown or shrunk in proportion to its OWN previous
  // share of "everything except the one that changed" — so raising
  // Nature from 10% to 20% takes that extra 10 percentage points
  // proportionally out of Gaming/Tech/Other/etc. rather than off just one
  // of them arbitrarily.
  function rebalanceWeights(weights, changedIndex, rawNewValue) {
    const n = weights.length;
    const newValue = Math.max(0, Math.min(100, Math.round(rawNewValue)));
    if (n <= 1) return [100];

    const othersSum = weights.reduce((sum, w, i) => (i === changedIndex ? sum : sum + w), 0);
    const desiredOthersSum = 100 - newValue;
    const scaled = weights.slice();
    scaled[changedIndex] = newValue;

    if (othersSum <= 0) {
      // Every other bucket is already at 0 — there's nothing to scale
      // proportionally (anything times zero is still zero), so instead
      // split whatever percentage points the change freed up (or needs)
      // evenly across the other buckets.
      const evenShare = desiredOthersSum / (n - 1);
      for (let i = 0; i < n; i++) {
        if (i !== changedIndex) scaled[i] = evenShare;
      }
    } else {
      // The normal case: shrink or grow every other bucket by the same
      // ratio, so a bucket that currently holds twice as much of "the
      // rest" as another loses/gains twice as many percentage points too.
      const scale = desiredOthersSum / othersSum;
      for (let i = 0; i < n; i++) {
        if (i !== changedIndex) scaled[i] = Math.max(0, weights[i] * scale);
      }
    }

    return normalizeWeightsKeepingSum(scaled, changedIndex);
  }

  // Called by a dial's onChange when the USER drags or keyboard-adjusts
  // it. Recomputes the whole rebalanced weight set, writes it back onto
  // the profile, and silently pushes the new value into every OTHER
  // dial's display (never the one at `index` itself — that dial already
  // shows `newValue` from its own internal render, and re-setting it
  // here mid-drag could visually fight with the pointer still moving it).
  function handleWeightChange(index, newValue) {
    if (!currentProfile) return;
    const weights = currentWeightsArray();
    const rebalanced = rebalanceWeights(weights, index, newValue);
    applyWeightsArray(rebalanced);
    dials.forEach((dial, i) => {
      if (!dial || i === index) return;
      dial.setValue(rebalanced[i]);
    });
  }

  // Animates an element collapsing away (shrink height + fade + margin/
  // padding/border collapse, via theme.css's .list-item-exit class) and
  // only calls `onComplete` (the actual data-mutation + re-render) once
  // that animation has actually finished — so removing a rule/category
  // reads as "this collapses away" instead of an instant DOM deletion.
  // Used for both rule-row removal and category deletion.
  //
  // max-height can't be CSS-transitioned FROM the default `auto` value
  // (browsers can't interpolate to/from "auto"), so this measures the
  // element's current rendered height first and sets that as an explicit
  // starting `max-height` in pixels, forces the browser to register it
  // (`void el.offsetHeight` — reading layout forces a reflow, which is
  // what makes the next style change treated as a genuinely separate step
  // instead of being batched together with this one), and only THEN adds
  // `.list-item-exit`, which snaps `max-height` down to 0 — now there are
  // two real pixel values for the browser to animate between.
  function animateRemoval(el, onComplete) {
    const startHeight = el.getBoundingClientRect().height;
    el.style.maxHeight = startHeight + "px";
    el.style.overflow = "hidden";
    void el.offsetHeight;
    el.classList.add("list-item-exit");

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      onComplete();
    };
    // `transitionend` fires once the collapse animation genuinely
    // completes; the timeout is a safety net for the rare case a
    // transition doesn't fire at all (e.g. the element had literally
    // zero height to begin with), so removal never silently gets stuck.
    el.addEventListener("transitionend", finish, { once: true });
    setTimeout(finish, 300);
  }

  // Implements a "FLIP" animation (First, Last, Invert, Play) around a
  // category-list mutation, so reordering (drag-and-drop) or deleting a
  // category makes the REMAINING rows visibly glide into their new
  // position instead of snapping there the instant the DOM is rebuilt.
  // Params: `mutateAndRerender` — a callback that performs the actual
  // array mutation (splice/reorder) and calls renderCategories(). Every
  // category-row this function moves is matched before/after by its
  // `data-category-id` (set in renderCategoryRow), since renderCategories()
  // fully rebuilds the DOM and array *indices* shift, but each category's
  // *id* doesn't.
  function withFlip(mutateAndRerender) {
    // FIRST: record where every current row visually is right now.
    const before = new Map();
    categoriesList.querySelectorAll(".category-row").forEach((el) => {
      before.set(el.dataset.categoryId, el.getBoundingClientRect());
    });

    // LAST: perform the real mutation and let renderCategories() rebuild
    // the DOM into its new, final layout.
    mutateAndRerender();

    // INVERT + PLAY: for every row that existed both before and after,
    // figure out how far it visually jumped, instantly nudge it back to
    // where it USED to be with no transition (so nothing appears to have
    // moved yet), force the browser to register that, then clear the
    // offset WITH a transition enabled — the browser animates it smoothly
    // from the inverted offset back to its true new position.
    requestAnimationFrame(() => {
      categoriesList.querySelectorAll(".category-row").forEach((el) => {
        const oldRect = before.get(el.dataset.categoryId);
        if (!oldRect) return; // a brand-new row — its own stagger-enter handles this instead
        const newRect = el.getBoundingClientRect();
        const deltaY = oldRect.top - newRect.top;
        if (Math.abs(deltaY) < 1) return; // didn't actually move — nothing to animate
        // A row that's both newly-added AND happens to reuse a stale id
        // is impossible here (ids are freshly generated per category),
        // but a moved row SHOULD NOT also run its stagger-enter fade-in —
        // that entrance animation is for genuinely new rows only.
        el.classList.remove("stagger-enter");
        el.style.transition = "none";
        el.style.transform = `translateY(${deltaY}px)`;
        void el.offsetHeight;
        el.style.transition = "transform var(--duration-base) var(--ease-calm)";
        el.style.transform = "";
        el.addEventListener(
          "transitionend",
          () => {
            el.style.transition = "";
          },
          { once: true }
        );
      });
    });
  }

  // Expands or collapses `bodyEl` with a smooth height animation, and
  // keeps `chevronEl` (a small svg icon) rotated to match — the ONE
  // collapse mechanism reused for every top-level section (Profiles,
  // Categories, Block List) AND every individual category
  // card's own rule list, so collapsing anything in this UI always looks
  // and feels the same. Params: `bodyEl` (the element to hide/reveal —
  // must have theme.css's `.collapsible-body` class), `chevronEl` (may be
  // null), `collapsed` (true = collapse it, false = expand it).
  //
  // Like animateRemoval, this can't animate max-height to/from `auto`, so
  // it always measures `scrollHeight` (the content's true, un-clipped
  // height — reported correctly by the browser even while currently
  // collapsed, since max-height only clips what's PAINTED, not how
  // children actually lay out) and uses that as an explicit pixel target.
  function setCollapsed(bodyEl, chevronEl, collapsed) {
    if (chevronEl) chevronEl.classList.toggle("collapsed", collapsed);
    const target = bodyEl.scrollHeight;
    if (collapsed) {
      bodyEl.style.maxHeight = target + "px";
      void bodyEl.offsetHeight;
      bodyEl.classList.add("collapsed");
    } else {
      // Snap to an explicit 0 first (matching where it visually already
      // is while collapsed) so there's a real starting pixel value to
      // animate away from once `.collapsed`'s !important override is lifted.
      bodyEl.style.maxHeight = "0px";
      void bodyEl.offsetHeight;
      bodyEl.classList.remove("collapsed");
      bodyEl.style.maxHeight = target + "px";
      const onEnd = (e) => {
        if (e.propertyName !== "max-height") return;
        // Clear the fixed height once fully expanded, so content added
        // later (e.g. appendRuleRow while this body is open) can grow
        // freely instead of being clipped by a now-stale pixel value.
        bodyEl.style.maxHeight = "";
        bodyEl.removeEventListener("transitionend", onEnd);
      };
      bodyEl.addEventListener("transitionend", onEnd);
    }
  }

  // Wires up every STATIC top-level section's collapse-toggle button
  // (Profiles/Categories/Block List — each already exists in
  // options.html at page-load time, unlike category rows which are
  // created dynamically and wire their own toggle inside
  // renderCategoryRow). Each button's `aria-controls` names the id of the
  // `.collapsible-body` it controls.
  function wireStaticCollapseToggles() {
    document.querySelectorAll(".collapse-toggle[aria-controls]").forEach((btn) => {
      const body = document.getElementById(btn.getAttribute("aria-controls"));
      if (!body) return;
      const chevron = btn.querySelector(".collapse-chevron");
      btn.addEventListener("click", () => {
        const wasExpanded = btn.getAttribute("aria-expanded") === "true";
        btn.setAttribute("aria-expanded", wasExpanded ? "false" : "true");
        setCollapsed(body, chevron, wasExpanded);
      });
    });
  }

  // Shows the storage-quota-exceeded error banner and hides the "Saved"
  // banner (the two are mutually exclusive — only one status is shown at
  // a time). Toggling a class (rather than inline display) lets
  // theme.css's .banner/.banner.visible rule actually CSS-transition the
  // banner in (fade + small rise) instead of an instant display:none jump
  // — display can't be animated, opacity/transform can. A restrained
  // .shake plays alongside it as an extra "something's wrong" cue — never
  // the ONLY cue, since the banner's red color/icon/text already convey
  // the same meaning independently of the animation.
  function showQuotaBanner() {
    quotaBanner.classList.add("visible");
    savedBanner.classList.remove("visible");
    quotaBanner.classList.remove("shake");
    void quotaBanner.offsetWidth; // restart the shake even on a rapid repeat failure (e.g. clicking Save twice while over quota)
    quotaBanner.classList.add("shake");
  }

  // Shows the "Saved" success banner, hides the quota-error banner, pops
  // its checkmark icon in with a small confirming bounce (theme.css's
  // .pop-in — the ONE place this whole UI uses the slight-overshoot
  // --ease-pop curve, reserved for genuine success confirmations), and
  // auto-dismisses itself after 2 seconds so it doesn't linger as stale
  // status once the user has moved on.
  function showSavedBanner() {
    savedBanner.classList.add("visible");
    quotaBanner.classList.remove("visible");
    const icon = savedBanner.querySelector(".icon");
    if (icon) {
      icon.classList.remove("pop-in");
      void icon.offsetWidth;
      icon.classList.add("pop-in");
    }
    setTimeout(() => {
      savedBanner.classList.remove("visible");
    }, 2000);
  }

  // Hides both status banners. Called on page load so a stale "Saved"/quota
  // message from a previous visit never appears before the user does anything.
  function hideBanners() {
    quotaBanner.classList.remove("visible");
    savedBanner.classList.remove("visible");
  }

  // Builds a small custom dropdown (src/shared/dropdown.js) populated
  // with the four known rule types (keyword/channelName/channelId/
  // videoUrl), pre-selecting `selected` if given, and calling `onChange`
  // whenever the user picks a different one. Used both for per-category
  // rules and for block entries.
  function createRuleTypeDropdown(selected, onChange) {
    return RatioUI.createDropdown({
      options: RULE_TYPES.map((t) => ({ value: t, label: t })),
      value: selected,
      ariaLabel: "Rule type",
      onChange,
    });
  }

  // Builds one editable rule row: a type dropdown, a free-text value
  // <input>, and a remove button. Params: `rule` (the rule object this
  // row edits in place), `rules` (the LIVE backing array `rule` lives in
  // — removal looks the rule up by reference via `rules.indexOf(rule)`
  // at the moment of removal, rather than capturing a fixed index up
  // front, so it stays correct even if other rules above/below it were
  // added or removed in between), `onRemoved` (called once the removal
  // animation finishes and the rule has actually been spliced out — the
  // caller decides what "update the UI" means, typically a full re-render
  // of the list).
  function renderRuleRow(rule, rules, onRemoved) {
    const row = document.createElement("div");
    row.className = "rule-row";

    const typeDropdown = createRuleTypeDropdown(rule.type, (v) => {
      rule.type = v;
    });

    const valueInput = document.createElement("input");
    valueInput.type = "text";
    valueInput.className = "input";
    valueInput.value = rule.value || "";
    valueInput.placeholder = "value";
    // No visible <label> fits in this compact row, so give the input a
    // real accessible name via aria-label instead (the type dropdown's
    // own trigger button already carries its own aria-label).
    valueInput.setAttribute("aria-label", "Rule value");
    valueInput.addEventListener("input", () => {
      rule.value = valueInput.value;
    });

    // Icon-only remove button. The trash icon alone isn't an accessible
    // name, so a visually-hidden "Remove rule" span is included for screen
    // reader users (see .sr-only in theme.css). Clicking it animates this
    // row collapsing away (animateRemoval) and only actually splices the
    // rule out of `rules` once that animation has finished playing;
    // typeDropdown.destroy() drops its outside-click listener if the menu
    // happened to be open at the moment of removal.
    const removeBtn = document.createElement("button");
    removeBtn.className = "btn btn-icon btn-icon-danger";
    removeBtn.innerHTML = '<svg class="icon"><use href="#icon-trash"></use></svg><span class="sr-only">Remove rule</span>';
    removeBtn.addEventListener("click", () => {
      animateRemoval(row, () => {
        typeDropdown.destroy();
        const idx = rules.indexOf(rule);
        if (idx !== -1) rules.splice(idx, 1);
        onRemoved();
      });
    });

    ruleRowDropdowns.set(row, typeDropdown);
    row.appendChild(typeDropdown.el);
    row.appendChild(valueInput);
    row.appendChild(removeBtn);
    return row;
  }

  // Builds one collapsible "rule group" card for a batch of rules that
  // were all added together by the "Add Keywords from Video" fetcher (see
  // createVideoTagFetcher) — so pasting one video link that generates a
  // dozen keyword rules shows up as ONE compact card (the video's title,
  // a count, a collapse toggle, and a single "remove all" action) instead
  // of dumping a dozen loose rows into the list. Params: `groupId`/
  // `groupLabel` — the shared identity/title stamped on every rule in
  // this batch (see model.js's createRule/createHardEntry `group` param);
  // `groupRules` — the subset of `rules` sharing this groupId, in order;
  // `rules` — the LIVE backing array they all live in (for removal, same
  // reasoning as renderRuleRow); `onChanged` — called after removing a
  // single rule from inside the group OR the whole group at once, so the
  // caller can re-render (mirrors renderRuleRow's `onRemoved`).
  // Returns: the group card's root DOM element. Starts collapsed, same as
  // a freshly-rendered category card, so a big fetch doesn't dump its
  // whole keyword list open on screen immediately.
  function renderRuleGroup(groupId, groupLabel, groupRules, rules, onChanged) {
    const card = document.createElement("div");
    card.className = "rule-group";

    const head = document.createElement("div");
    head.className = "rule-group-head";

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "collapse-toggle";
    toggleBtn.setAttribute("aria-expanded", "false");
    toggleBtn.innerHTML =
      '<span class="rule-group-label"></span>' +
      '<svg class="icon collapse-chevron collapsed" aria-hidden="true"><use href="#icon-chevron-down"></use></svg>';
    const labelEl = toggleBtn.querySelector(".rule-group-label");
    // Keeps the header's "Title · N" count in sync after a single keyword
    // is removed from inside this group, without touching anything else
    // (in particular, without rebuilding this card, which would reset it
    // back to collapsed — see the per-row onRemoved handler below).
    const updateLabel = () => {
      labelEl.textContent = (groupLabel || "Video keywords") + ` \u00b7 ${groupRules.length}`;
    };
    updateLabel();

    // Icon-only "remove all" button, same accessible-name pattern as the
    // per-rule remove button. stopPropagation keeps a click here from
    // also toggling the collapse state (the button sits inside the same
    // header the toggle listens on).
    const removeAllBtn = document.createElement("button");
    removeAllBtn.type = "button";
    removeAllBtn.className = "btn btn-icon btn-icon-danger";
    removeAllBtn.innerHTML =
      '<svg class="icon"><use href="#icon-trash"></use></svg><span class="sr-only">Remove all rules from this video</span>';
    removeAllBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const label = groupLabel || "this video";
      const count = groupRules.length;
      if (!confirm(`Remove all ${count} keyword${count === 1 ? "" : "s"} from "${label}"?`)) return;
      animateRemoval(card, () => {
        groupRules.forEach((r) => {
          const idx = rules.indexOf(r);
          if (idx !== -1) rules.splice(idx, 1);
        });
        onChanged();
      });
    });

    head.appendChild(toggleBtn);
    head.appendChild(removeAllBtn);

    // Starts already collapsed, same reasoning/pattern as
    // renderCategoryRow's rulesBody — no animation on initial render.
    const body = document.createElement("div");
    body.className = "collapsible-body collapsed";
    body.style.maxHeight = "0px";
    groupRules.forEach((rule) => {
      body.appendChild(
        renderRuleRow(rule, rules, () => {
          // renderRuleRow has already animated its own row away and
          // spliced `rule` out of `rules` by this point. Mirror that
          // removal in this card's own local `groupRules` snapshot and
          // refresh the count label IN PLACE — deliberately NOT calling
          // the full-list `onChanged()` (which would rebuild this whole
          // card and reset it back to collapsed), so removing one
          // keyword from an open group leaves it open until the user
          // explicitly collapses it. The one exception: once the group
          // has no rules left, there's nothing left for this card to
          // show, so a full re-render is unavoidable (this card, and
          // possibly the "No rules." empty state, need to disappear).
          const idx = groupRules.indexOf(rule);
          if (idx !== -1) groupRules.splice(idx, 1);
          if (groupRules.length === 0) {
            onChanged();
          } else {
            updateLabel();
          }
        })
      );
    });

    toggleBtn.addEventListener("click", () => {
      const wasExpanded = toggleBtn.getAttribute("aria-expanded") === "true";
      toggleBtn.setAttribute("aria-expanded", wasExpanded ? "false" : "true");
      setCollapsed(body, toggleBtn.querySelector(".collapse-chevron"), wasExpanded);
    });

    card.appendChild(head);
    card.appendChild(body);
    return card;
  }

  // Clears `container` and rebuilds it from scratch with one row per
  // ungrouped rule, and one collapsible rule-group card (see
  // renderRuleGroup above) per distinct groupId, in `rules`. Used for the
  // INITIAL render of a rule list (loading a profile, or right after a
  // removal's animation completes) — not for adding a single new rule,
  // which uses appendRuleRow below instead so only the genuinely-new row
  // animates in rather than the whole list flashing back into existence.
  function renderRuleListInto(container, rules) {
    clearList(container);
    if (rules.length === 0) {
      const empty = document.createElement("div");
      empty.className = "list-empty";
      empty.textContent = "No rules.";
      container.appendChild(empty);
      return;
    }
    // Rules stamped with the same groupId (all added together via "Add
    // Keywords from Video") render as ONE group card the first time that
    // groupId is seen; every later rule sharing it is skipped here since
    // it was already included in that card's own groupRules list.
    // Ungrouped rules (manually added, or saved before grouping existed)
    // render individually as before.
    const renderedGroups = new Set();
    rules.forEach((rule) => {
      if (rule.groupId) {
        if (renderedGroups.has(rule.groupId)) return;
        renderedGroups.add(rule.groupId);
        const groupRules = rules.filter((r) => r.groupId === rule.groupId);
        container.appendChild(
          renderRuleGroup(rule.groupId, rule.groupLabel, groupRules, rules, () => renderRuleListInto(container, rules))
        );
      } else {
        container.appendChild(renderRuleRow(rule, rules, () => renderRuleListInto(container, rules)));
      }
    });
  }

  // Appends exactly ONE newly-created rule GROUP card to an
  // already-rendered list, with its own entrance animation — used by
  // createVideoTagFetcher once a fetch succeeds, mirroring appendRuleRow
  // below for the manual "Add Rule" case. Removes the "No rules."
  // empty-state placeholder first if this is the list's first content.
  function appendRuleGroup(container, groupId, groupLabel, groupRules, rules) {
    const emptyEl = container.querySelector(".list-empty");
    if (emptyEl) emptyEl.remove();
    const card = renderRuleGroup(groupId, groupLabel, groupRules, rules, () => renderRuleListInto(container, rules));
    card.classList.add("stagger-enter");
    container.appendChild(card);
  }

  // Appends exactly ONE newly-created rule row to an already-rendered
  // list, with its own entrance animation — used by every "Add Rule"
  // button. Removes the "No rules." empty-state placeholder first if this
  // is the list's first rule.
  function appendRuleRow(container, rule, rules) {
    const emptyEl = container.querySelector(".list-empty");
    if (emptyEl) emptyEl.remove();
    const row = renderRuleRow(rule, rules, () => renderRuleListInto(container, rules));
    row.classList.add("stagger-enter");
    container.appendChild(row);
  }

  // The single biggest cap on how many auto-generated keyword rules one
  // fetch can add — a video can legitimately list dozens of tags, and
  // adding all of them would itself become the kind of clutter the
  // per-category collapse toggle exists to avoid.
  const MAX_FETCHED_KEYWORDS = 20;

  // Given a YouTube video link the user pasted in, fetches that video's
  // own watch page and pulls out its title, creator-assigned tags, and its
  // single topic category (if any) to use as keyword suggestions. This is
  // what "Add Keywords from Video" is built on. No YouTube API key or
  // OAuth is involved — every YouTube watch page embeds this data
  // directly in its HTML (in a `ytInitialPlayerResponse` object also used
  // to actually play the video), so a plain fetch of the public page is
  // enough. Works from this options page specifically because
  // manifest.json's host_permissions already grants
  // https://www.youtube.com/* access to every part of this extension, not
  // just the content script.
  // Params: `videoUrl` — any pasted YouTube link (watch/Shorts/youtu.be).
  // Returns: a Promise resolving to `{ title, keywords }` — `title` is the
  // video's own title (used as the group label so the resulting rules can
  // be shown as one collapsible card instead of a dozen loose rows — see
  // createVideoTagFetcher/renderRuleGroup); `keywords` is an array of
  // keyword strings (deduped, capped at MAX_FETCHED_KEYWORDS). Throws an
  // Error with a short, user-facing message on any failure (bad link,
  // network error, no tags found) — the caller shows `error.message`
  // directly, so it's written for a real user reading it, not a
  // developer.
  async function fetchVideoTagsAsKeywords(videoUrl) {
    const videoId = core.ruleEngine.parseVideoIdFromUrl((videoUrl || "").trim());
    if (!videoId) throw new Error("That doesn't look like a YouTube video link.");

    let html;
    try {
      const res = await fetch("https://www.youtube.com/watch?v=" + encodeURIComponent(videoId), {
        signal: AbortSignal.timeout(9000),
      });
      if (!res.ok) throw new Error();
      html = await res.text();
    } catch (e) {
      throw new Error("Couldn't load that video.");
    }

    const marker = "var ytInitialPlayerResponse = ";
    const markerIdx = html.indexOf(marker);
    const jsonStr =
      markerIdx === -1 ? null : core.ruleEngine.extractBalancedJson(html, markerIdx + marker.length);
    let parsed;
    try {
      parsed = jsonStr ? JSON.parse(jsonStr) : null;
    } catch (e) {
      parsed = null;
    }
    if (!parsed) throw new Error("Couldn't read that video's info.");

    const title = (parsed.videoDetails && parsed.videoDetails.title) || "";
    const rawKeywords = (parsed.videoDetails && parsed.videoDetails.keywords) || [];
    const category =
      parsed.microformat &&
      parsed.microformat.playerMicroformatRenderer &&
      parsed.microformat.playerMicroformatRenderer.category;
    const combined = category ? [category, ...rawKeywords] : rawKeywords.slice();

    // Dedupe case-insensitively (a video's tags sometimes repeat the same
    // word in different casing) and cap the total.
    const seen = new Set();
    const result = [];
    for (const raw of combined) {
      const tag = String(raw || "").trim();
      if (!tag) continue;
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(tag);
      if (result.length >= MAX_FETCHED_KEYWORDS) break;
    }
    if (result.length === 0) throw new Error("That video has no tags to add.");
    return { title, keywords: result };
  }

  // Builds the small "paste a link, get keyword rules" control reused in
  // three places: each category's rule list, and the Block List. Params:
  // `getRules()` — returns the CURRENT live rules array to append to (a
  // function, not a captured array, because for the block list that
  // array belongs to whichever profile is loaded *right now*, which can
  // change after this control is built if the user switches profiles);
  // `getContainer()` — same reasoning, returns the current container
  // element to append new rows into; `makeEntry(type, value, group)` —
  // either `core.model.createRule` (categories) or
  // `core.model.createHardEntry` (block list), matching whichever this
  // rule list already uses for its manually-added rules; `group` is
  // passed straight through so every rule from one fetch shares a
  // groupId/groupLabel (see renderRuleGroup).
  // Returns: the control's root DOM element, ready to append anywhere.
  function createVideoTagFetcher({ getRules, getContainer, makeEntry }) {
    const wrap = document.createElement("div");
    wrap.className = "video-fetch";

    const urlInput = document.createElement("input");
    urlInput.type = "text";
    urlInput.className = "input";
    urlInput.placeholder = "YouTube video link";
    urlInput.setAttribute("aria-label", "YouTube video link");

    const fetchBtn = document.createElement("button");
    fetchBtn.type = "button";
    fetchBtn.className = "btn btn-outline";
    fetchBtn.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-plus"></use></svg> Add Keywords from Video';

    const status = document.createElement("span");
    status.className = "video-fetch-status help-text";

    fetchBtn.addEventListener("click", async () => {
      const url = urlInput.value.trim();
      if (!url) return;
      const profile = currentProfile;
      const rules = getRules();
      const container = getContainer();
      if (!rules || !container) return;

      fetchBtn.disabled = true;
      status.textContent = "Fetching…";
      try {
        const { title, keywords } = await fetchVideoTagsAsKeywords(url);
        // The fetch can take seconds; if the user switched profiles (or
        // the list was rebuilt) meanwhile, `rules`/`container` belong to
        // a profile that's no longer being edited — drop the result
        // quietly instead of writing into it.
        if (currentProfile !== profile || getRules() !== rules || getContainer() !== container || !container.isConnected) {
          status.textContent = "";
          return;
        }
        const existing = new Set(
          rules.filter((r) => r.type === "keyword").map((r) => (r.value || "").trim().toLowerCase())
        );
        // Every keyword this fetch actually adds shares one groupId, so
        // the options page can render them as a single collapsible card
        // (renderRuleGroup) titled with the video's own title, instead of
        // dumping up to MAX_FETCHED_KEYWORDS loose rows into the list.
        const groupId = core.model.generateId();
        const newRules = [];
        for (const tag of keywords) {
          if (existing.has(tag.toLowerCase())) continue;
          existing.add(tag.toLowerCase());
          const rule = makeEntry("keyword", tag, { id: groupId, label: title });
          rules.push(rule);
          newRules.push(rule);
        }
        if (newRules.length > 0) {
          appendRuleGroup(container, groupId, title, newRules, rules);
          urlInput.value = "";
        }
        status.textContent =
          newRules.length > 0
            ? `Added ${newRules.length} keyword${newRules.length === 1 ? "" : "s"}.`
            : "No new keywords.";
      } catch (e) {
        status.textContent = e.message || "Something went wrong.";
      } finally {
        fetchBtn.disabled = false;
      }
    });

    wrap.appendChild(urlInput);
    wrap.appendChild(fetchBtn);
    wrap.appendChild(status);
    return wrap;
  }

  // Builds one draggable category card: a name/color/weight/delete header
  // row plus the list of match rules belonging to that category. Category
  // order matters (it's the priority order categories are matched against),
  // so this row supports drag-and-drop reordering — see the dragstart/
  // dragover/drop handlers below for how that works.
  function renderCategoryRow(category, index) {
    const row = document.createElement("div");
    row.className = "category-row";
    row.dataset.index = String(index);
    // Stable identity across re-renders (unlike `data-index`, which
    // shifts whenever the array reorders) — withFlip() uses this to match
    // a row's before/after screen position by WHICH category it is, not
    // by which slot it currently occupies.
    row.dataset.categoryId = category.id;

    // The drag HANDLE — not the whole row — is the only real HTML5 drag
    // source (draggable=true lives on this small grip icon alone). This
    // is deliberate: the row contains text inputs (category name, and
    // every rule's value field further down), and a click-drag gesture
    // used to select text inside those could get hijacked into starting
    // a category reorder instead, because the ENTIRE row used to be
    // draggable — clicking anywhere in it, including on/near an input,
    // could be interpreted as "pick up this card." Restricting the drag
    // source to just this handle means dragging inside any input always
    // does plain text selection, and reordering only starts when the
    // user actually grabs the grip icon. `row` remains the DROP target
    // (dragover/drop below) — accepting a drop never requires the
    // target itself to be draggable, only the thing being dragged does.
    const dragHandle = document.createElement("span");
    dragHandle.className = "category-drag-handle";
    dragHandle.draggable = true;
    dragHandle.setAttribute("aria-hidden", "true");
    dragHandle.innerHTML = '<svg class="icon" fill="currentColor" stroke="none"><use href="#icon-grip"></use></svg>';
    row.appendChild(dragHandle);

    // Remember which category is being dragged, and dim + visually lift
    // the whole ROW (scale + shadow, via the .dragging CSS rule) while
    // the drag is in progress, so the user gets a tactile "this card is
    // picked up" cue — even though the drag itself started on the handle.
    dragHandle.addEventListener("dragstart", () => {
      dragFromIndex = index;
      row.classList.add("dragging");
    });
    dragHandle.addEventListener("dragend", () => {
      row.classList.remove("dragging");
    });
    // A `dragover` handler that calls preventDefault() is REQUIRED here —
    // by default the browser does not allow dropping onto an arbitrary
    // element at all, and any drop handler below would simply never fire
    // without this.
    row.addEventListener("dragover", (e) => {
      e.preventDefault();
    });
    // On drop, move the dragged category to this row's position in the
    // in-memory `currentProfile.categories` array, then call
    // renderCategories() to rebuild the ENTIRE category list from that
    // array from scratch. This is simpler and less bug-prone than trying
    // to surgically move just the one DOM node (which would also require
    // re-numbering every other row's `data-index` and re-binding their
    // drag handlers). withFlip() wraps the mutation so every row that
    // shifted position as a result visibly glides to its new spot instead
    // of snapping there the instant the DOM rebuilds.
    row.addEventListener("drop", (e) => {
      e.preventDefault();
      const dropIndex = Number(row.dataset.index);
      if (dragFromIndex === null || dragFromIndex === dropIndex) return;
      withFlip(() => {
        const [moved] = currentProfile.categories.splice(dragFromIndex, 1);
        currentProfile.categories.splice(dropIndex, 0, moved);
        dragFromIndex = null;
        renderCategories();
      });
    });

    const head = document.createElement("div");
    head.className = "category-head";

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "input";
    // No visible <label> in this compact header row, so give it a real
    // accessible name via aria-label instead.
    nameInput.setAttribute("aria-label", "Category name");
    nameInput.value = category.name || "";
    nameInput.addEventListener("input", () => {
      category.name = nameInput.value;
    });

    const colorInput = document.createElement("input");
    colorInput.type = "color";
    colorInput.value = category.color || "#9CAF88";
    colorInput.addEventListener("input", () => {
      category.color = colorInput.value;
    });

    // The rotary dial replaces the old <input type="range">. Its onChange
    // fires only from real user interaction (drag or keyboard) and runs
    // the percentage-rebalancing algorithm so every other category (and
    // the Other bucket) visually shrinks/grows to keep the total at 100%.
    const dial = RatioUI.createDial({
      value: category.weight || 0,
      color: category.color || "#9CAF88",
      ariaLabel: (category.name || "Category") + " weight",
      onChange: (v) => handleWeightChange(index, v),
    });
    dials[index] = dial;
    // Keep the dial's arc color in sync with the color swatch without
    // waiting for a full re-render.
    colorInput.addEventListener("input", () => {
      dial.setColor(category.color);
    });

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "btn btn-icon btn-icon-danger";
    deleteBtn.innerHTML = '<svg class="icon"><use href="#icon-trash"></use></svg><span class="sr-only">Delete category</span>';
    // Icon-only delete button, same accessible-name pattern as the rule
    // remove button above. Deleting a category is destructive and
    // irreversible, so clicking it first plays the same row-collapse
    // animation as a rule removal (animateRemoval); only once that's
    // finished does it run the rebalancing algorithm (as if this
    // category's dial had just been dragged to 0%, so its share
    // proportionally redistributes to the remaining categories and the
    // Other bucket) and then withFlip() the actual removal + re-render,
    // so the rows below visibly glide up to fill the gap.
    deleteBtn.addEventListener("click", () => {
      if (!confirm(`Delete category "${category.name}"?`)) return;
      animateRemoval(row, () => {
        const weights = currentWeightsArray();
        const rebalanced = rebalanceWeights(weights, index, 0);
        applyWeightsArray(rebalanced);
        withFlip(() => {
          currentProfile.categories.splice(index, 1);
          renderCategories();
        });
      });
    });

    // Collapse toggle for this specific category's rule list — same
    // mechanism (setCollapsed) as the top-level sections, wired directly
    // here since category rows are created dynamically rather than
    // existing in static HTML with a fixed id to look up. Starts
    // COLLAPSED: with several categories each holding several rules,
    // showing every single rule of every category at once is exactly
    // the clutter this toggle exists to avoid, so the default state
    // keeps only each category's header (name/color/weight) visible
    // until the user actually wants to see or edit its rules.
    const collapseBtn = document.createElement("button");
    collapseBtn.type = "button";
    collapseBtn.className = "btn btn-icon";
    collapseBtn.innerHTML =
      '<svg class="icon collapse-chevron collapsed"><use href="#icon-chevron-down"></use></svg><span class="sr-only">Toggle rule list</span>';
    collapseBtn.setAttribute("aria-expanded", "false");

    head.appendChild(nameInput);
    head.appendChild(colorInput);
    head.appendChild(dial.el);
    head.appendChild(collapseBtn);
    head.appendChild(deleteBtn);
    row.appendChild(head);

    // Everything below the header — the rule list and the Add Rule
    // button — lives inside one collapsible body, so collapsing a
    // category hides both at once (and you naturally have to expand it
    // again to add another rule, which is fine: you'd need to see the
    // list to want to add to it). Starts already collapsed (no animation
    // — this is the initial render, not a user-triggered toggle, so it
    // should just appear in its resting collapsed state immediately).
    const rulesBody = document.createElement("div");
    rulesBody.className = "collapsible-body collapsed";
    rulesBody.style.maxHeight = "0px";

    const rulesContainer = document.createElement("div");
    renderRuleListInto(rulesContainer, category.rules);
    rulesBody.appendChild(rulesContainer);

    const addRuleBtn = document.createElement("button");
    addRuleBtn.className = "btn btn-outline";
    addRuleBtn.innerHTML = '<svg class="icon"><use href="#icon-plus"></use></svg> Add Rule';
    addRuleBtn.addEventListener("click", () => {
      const rule = core.model.createRule("keyword", "");
      category.rules.push(rule);
      appendRuleRow(rulesContainer, rule, category.rules);
    });
    rulesBody.appendChild(addRuleBtn);

    // Category rules never get reassigned to a different backing array
    // the way the block list's does (this whole row, including
    // `category` and `rulesContainer`, is rebuilt fresh from scratch on
    // every profile switch), so plain captured references are fine here
    // — no need for the getter-function indirection createVideoTagFetcher
    // supports for the block list further down.
    rulesBody.appendChild(
      createVideoTagFetcher({
        getRules: () => category.rules,
        getContainer: () => rulesContainer,
        makeEntry: (type, value, group) => core.model.createRule(type, value, group),
      })
    );
    row.appendChild(rulesBody);

    collapseBtn.addEventListener("click", () => {
      const wasExpanded = collapseBtn.getAttribute("aria-expanded") === "true";
      collapseBtn.setAttribute("aria-expanded", wasExpanded ? "false" : "true");
      setCollapsed(rulesBody, collapseBtn.querySelector(".collapse-chevron"), wasExpanded);
    });

    return row;
  }

  // Appends exactly ONE newly-created category card to the
  // already-rendered list, with its own entrance animation — used by
  // "Add Category" so adding one category doesn't replay every EXISTING
  // card's entrance animation too. A full renderCategories() rebuild
  // would reset every row's `stagger-enter` and restart its
  // fade+rise, which reads as "the whole list just reloaded" even
  // though nothing about the other categories changed — the kind of
  // spurious loading-looking animation this helper exists to avoid.
  // Params: `category` — the category object that was just pushed onto
  // `currentProfile.categories` (must already be its LAST element, so
  // its index there matches its new position in the DOM).
  function appendCategoryRow(category) {
    const index = currentProfile.categories.length - 1;
    // dials[index] is still the Other dial (it sat one past the last
    // category before this push). The new category's dial is about to take
    // that slot, so retire the Other dial first and rebuild it afterwards
    // bound to the new otherIndex — otherwise it would keep writing to the
    // old index and the new category's dial would overwrite its slot.
    if (dials[index]) dials[index].destroy();
    const row = renderCategoryRow(category, index);
    row.classList.add("stagger-enter");
    categoriesList.appendChild(row);
    renderOtherDial();
  }

  // Re-renders every category card from `currentProfile.categories`
  // (called after any add/delete/reorder/weight change) and rebuilds the
  // "Other" catch-all dial to match the profile's current otherWeight.
  // Every dial from the previous render is destroy()ed first so its
  // pointer/keyboard listeners don't pile up on detached DOM nodes.
  function renderCategories() {
    dials.forEach((dial) => dial && dial.destroy());
    dials = [];
    clearList(categoriesList);
    if (!currentProfile) return;
    currentProfile.categories.forEach((category, index) => {
      const row = renderCategoryRow(category, index);
      // Staggered entrance: each row fades/rises in ~70ms after the one
      // before it. This is a full-list re-render (add/delete/reorder/
      // profile switch), not a keystroke or drag-frame update, so it
      // qualifies as the kind of "infrequent staged entrance" this
      // animation is meant for rather than a distracting repeated effect.
      row.classList.add("stagger-enter");
      row.style.animationDelay = index * 70 + "ms";
      categoriesList.appendChild(row);
    });

    renderOtherDial();
  }

  // (Re)builds the "Other" catch-all bucket's dial in its mount, bound to
  // the CURRENT otherIndex (= categories.length) — that index changes
  // whenever a category is added/removed, so a dial built earlier must
  // never be reused. Does not destroy a previous Other dial: callers that
  // rebuild just this dial (appendCategoryRow) do that themselves.
  function renderOtherDial() {
    const otherIndex = currentProfile.categories.length;
    otherDialMount.innerHTML = "";
    // The "Other" catch-all bucket's dial deliberately uses the gold
    // accent color (not a user-editable color, since Other has no color
    // picker) so it always reads as visually distinct from every
    // user-defined, individually-colored category dial above it.
    const otherDial = RatioUI.createDial({
      value: currentProfile.otherWeight || 0,
      color: "var(--color-accent)",
      ariaLabel: "Other weight",
      onChange: (v) => handleWeightChange(otherIndex, v),
    });
    dials[otherIndex] = otherDial;
    otherDialMount.appendChild(otherDial.el);
  }

  // Thin wrapper used for the block list, which is a plain array of
  // rules (unlike categories, they have no name/color/weight of their own,
  // so they reuse renderRuleListInto directly).
  function renderHardEntryList(container, entries) {
    renderRuleListInto(container, entries);
  }

  // Repaints the whole editor (profile name field, categories, block
  // list) from `currentProfile`. Called whenever a different profile
  // is loaded, including clearing everything out when no profile exists.
  function renderEditor() {
    if (!currentProfile) {
      profileNameInput.value = "";
      clearList(categoriesList);
      clearList(blockList);
      return;
    }
    profileNameInput.value = currentProfile.name || "";
    renderCategories();
    renderHardEntryList(blockList, currentProfile.blockList);
  }

  // Rebuilds the profile dropdown's option list from `profileIndex`,
  // appending "(active)" to whichever profile is currently the
  // extension's active one, and disables the Delete button when only one
  // profile remains (there must always be at least one profile to fall
  // back to). Does nothing if the dropdown hasn't been created yet (the
  // very first call, from init() via refreshIndexAndSettings(), happens
  // before profileDropdown exists — see the dropdown's own creation code
  // further down, which populates it with the same data directly).
  function renderProfileSelect() {
    if (!profileDropdown) return;
    profileDropdown.setOptions(
      profileIndex.map((p) => ({
        value: p.id,
        label: p.name + (settings && settings.activeProfileId === p.id ? " (active)" : ""),
      }))
    );
    deleteProfileBtn.disabled = profileIndex.length <= 1;
  }

  // Switches the editor to a different profile: fetches its full record
  // from storage (or clears the editor if `id` is falsy) and re-renders.
  // This is the closest thing this single-page app has to a "view
  // change", so once the fresh data is in, the two dynamic panels
  // (categories, block list) get theme.css's `.view-enter`
  // treatment — a calm fade+rise applied to each panel as a whole, which
  // then further staggers internally as each row's own entrance
  // animation plays. While the storage read is in flight, a small
  // spinner appears next to the profile picker so a slow read never
  // looks like the page did nothing.
  async function loadProfile(id) {
    // Every call takes a ticket; only the newest ticket may publish its
    // result, so a slow earlier load finishing late can't overwrite a
    // later one. The id and the profile object are assigned TOGETHER
    // (after the read) so Save can never pair the old profile's data with
    // the new id, and Save stays disabled while a load is pending.
    const seq = ++loadSeq;
    loadingProfile = true;
    syncSaveBtn();
    if (profileLoadingSpinner) profileLoadingSpinner.hidden = false;
    let loaded = null;
    try {
      loaded = id ? await core.storage.storageGet("profile:" + id) : null;
    } finally {
      if (seq === loadSeq) {
        loadingProfile = false;
        syncSaveBtn();
        if (profileLoadingSpinner) profileLoadingSpinner.hidden = true;
      }
    }
    if (seq !== loadSeq) return;
    currentProfileId = id;
    currentProfile = loaded;
    renderEditor();
    [categoriesList, blockList].forEach((el) => {
      el.classList.remove("view-enter");
      void el.offsetHeight; // restart the animation even if this exact class was already present from a prior switch
      el.classList.add("view-enter");
    });
  }

  // Reloads the lightweight profile-id/name index and the global settings
  // object from storage, then re-renders the profile dropdown to reflect
  // them. Called after any change that adds/removes/renames a profile or
  // flips which profile is active.
  async function refreshIndexAndSettings() {
    profileIndex = await core.storage.listProfileIds();
    try {
      settings = core.model.migrateSettings(await core.storage.storageGet("settings"));
    } catch (e) {
      settings = await core.storage.storageGet("settings");
    }
    renderProfileSelect();
    renderTrainingSection();
  }

  function renderTrainingSection() {
    if (!settings) return;
    const train = settings.trainSignals || {};
    if (trainEnabledEl) {
      trainEnabledEl.checked = !!train.enabled;
      syncTrainingChildren();
    }
    if (trainDontRecommendEl) trainDontRecommendEl.checked = !!train.dontRecommendChannel;
    if (trainRemoveHistoryEl) trainRemoveHistoryEl.checked = !!train.removeFromHistory;
    if (autoReloadOptEl) autoReloadOptEl.checked = !!settings.autoReload;
    if (autoCloseOptEl) autoCloseOptEl.checked = !!settings.autoCloseBlockedTabs;
  }

  function syncTrainingChildren() {
    const on = trainEnabledEl && trainEnabledEl.checked;
    if (trainDontRecommendEl) trainDontRecommendEl.disabled = !on;
    if (trainRemoveHistoryEl) trainRemoveHistoryEl.disabled = !on;
  }

  // Read-modify-write of the global settings object. The popup can change
  // settings while this page is open, so the in-memory `settings` copy is
  // never written back directly: the stored object is re-read fresh,
  // `mutator` applies the ONE field being changed (returning `false` means
  // "nothing to write"), it is saved, and only then is the in-memory copy
  // replaced. Calls are chained so two quick changes can't interleave
  // their read and write halves and drop each other's field.
  let settingsQueue = Promise.resolve();
  function updateSettings(mutator) {
    const run = async () => {
      const fresh = core.model.migrateSettings(await core.storage.storageGet("settings"));
      if (mutator(fresh) === false) {
        settings = fresh;
        return;
      }
      await core.storage.storageSet("settings", fresh);
      settings = fresh;
    };
    const result = settingsQueue.then(run, run);
    settingsQueue = result.catch(() => {});
    return result;
  }

  async function persistSettingsField(mutator) {
    if (!settings) return;
    try {
      await updateSettings(mutator);
      showSavedBanner();
    } catch (e) {
      if (e instanceof core.storage.QuotaExceededError) showQuotaBanner();
      else throw e;
    }
  }

  // The custom dropdown that replaces a native <select> for choosing
  // which profile is being edited — see src/shared/dropdown.js. Its
  // onChange is the direct equivalent of the old native <select>'s
  // "change" event: switching the picked profile loads it into the
  // editor. Starts with an empty option list; refreshIndexAndSettings()
  // (called from init() right below) populates it for real.
  profileDropdown = RatioUI.createDropdown({
    options: [],
    ariaLabel: "Active profile",
    onChange: (id) => {
      loadProfile(id);
    },
  });
  profileSelectMount.appendChild(profileDropdown.el);

  // Page entry point: clears any stale banners, loads the profile index/
  // settings, and opens whichever profile is currently active (or the
  // first one available if none is marked active yet).
  async function init() {
    hideBanners();
    await refreshIndexAndSettings();
    const initialId = (settings && settings.activeProfileId) || (profileIndex[0] && profileIndex[0].id) || null;
    if (initialId) {
      profileDropdown.setValue(initialId);
      await loadProfile(initialId);
    }
  }

  // Marks the currently-loaded profile as the extension's active one
  // (the one content-entry.js applies on YouTube). This is independent of
  // Save — it only flips which profile is active, it doesn't persist any
  // unsaved edits to that profile's categories/rules.
  setActiveBtn.addEventListener("click", async () => {
    if (!currentProfileId) return;
    const id = currentProfileId;
    try {
      await updateSettings((s) => {
        s.activeProfileId = id;
      });
      renderProfileSelect();
      showSavedBanner();
    } catch (e) {
      if (e instanceof core.storage.QuotaExceededError) showQuotaBanner();
      else throw e;
    }
  });

  // Writes a brand-new profile record plus its index entry. If the
  // profile write lands but the index write (or the profile write itself,
  // partway) fails, the half-created profile is removed again so it never
  // lingers as an orphan nobody can see. Returns true on success; on a
  // quota failure shows the quota banner and returns false (any other
  // error is re-thrown).
  async function persistNewProfile(profile) {
    const key = "profile:" + profile.id;
    try {
      try {
        await core.storage.storageSet(key, profile);
        await core.storage.saveProfileIndexEntry(profile.id, profile.name);
      } catch (e) {
        try {
          await core.storage.storageRemove(key);
        } catch (_) {}
        throw e;
      }
      return true;
    } catch (e) {
      if (e instanceof core.storage.QuotaExceededError) {
        showQuotaBanner();
        return false;
      }
      throw e;
    }
  }

  // Creates a brand-new default profile, persists it immediately, and
  // switches the editor to it.
  newProfileBtn.addEventListener("click", async () => {
    const profile = core.model.createDefaultProfile();
    profile.name = "New Profile";
    if (!(await persistNewProfile(profile))) return;
    await refreshIndexAndSettings();
    profileDropdown.setValue(profile.id);
    await loadProfile(profile.id);
  });

  // Deep-copies the current profile under a new id/name ("<name> Copy"),
  // persists it, and switches the editor to the new copy.
  duplicateProfileBtn.addEventListener("click", async () => {
    if (!currentProfile) return;
    const copy = JSON.parse(JSON.stringify(currentProfile));
    copy.id = core.model.generateId();
    copy.name = currentProfile.name + " Copy";
    if (!(await persistNewProfile(copy))) return;
    await refreshIndexAndSettings();
    profileDropdown.setValue(copy.id);
    await loadProfile(copy.id);
  });

  // Deletes the current profile after confirmation (refusing to delete the
  // last remaining profile). If the deleted profile was the active one,
  // falls back to whichever profile is now first in the index so the
  // extension is never left with no active profile at all.
  deleteProfileBtn.addEventListener("click", async () => {
    if (!currentProfileId || !currentProfile || profileIndex.length <= 1) return;
    if (!confirm(`Delete profile "${currentProfile.name}"? This cannot be undone.`)) return;
    const deletedId = currentProfileId;
    try {
      await core.storage.storageRemove("profile:" + deletedId);
      await core.storage.removeProfileIndexEntry(deletedId);
      const remaining = await core.storage.listProfileIds();
      // Re-reads settings fresh (the popup may have changed them) and
      // only writes if the deleted profile was actually the active one.
      await updateSettings((s) => {
        if (s.activeProfileId !== deletedId) return false;
        const fallback = remaining[0] && remaining[0].id;
        s.activeProfileId = fallback || null;
      });
    } catch (e) {
      if (e instanceof core.storage.QuotaExceededError) {
        showQuotaBanner();
      } else {
        throw e;
      }
    }
    await refreshIndexAndSettings();
    const nextId = (profileIndex[0] && profileIndex[0].id) || null;
    profileDropdown.setValue(nextId || "");
    await loadProfile(nextId);
  });

  // Typing in the name field updates the in-memory profile immediately;
  // this is not persisted until the user clicks Save.
  profileNameInput.addEventListener("input", () => {
    if (currentProfile) currentProfile.name = profileNameInput.value;
  });

  // Appends a new blank category (with a default blue tag color) to the
  // current profile, animating just the new card in — see
  // appendCategoryRow for why this doesn't call renderCategories().
  addCategoryBtn.addEventListener("click", () => {
    if (!currentProfile) return;
    const category = core.model.createCategory({ name: "New Category", color: "#9CAF88" });
    currentProfile.categories.push(category);
    appendCategoryRow(category);
  });

  // Appends a blank keyword rule to the global block list, animating just
  // the new row in.
  addBlockRuleBtn.addEventListener("click", () => {
    if (!currentProfile) return;
    const rule = core.model.createHardEntry("keyword", "");
    currentProfile.blockList.push(rule);
    appendRuleRow(blockList, rule, currentProfile.blockList);
  });

  // Persists every in-memory edit made to the current profile (name,
  // categories, weights, rules, block list) back to
  // chrome.storage.sync, then shows a confirmation banner.
  //
  // chrome.storage.sync has a hard ~100KB total budget across everything
  // this extension stores there. If the user has piled up enough
  // categories/rules/block-list entries to blow past that
  // budget, `storageSet` (in core/storage.js) throws a
  // `core.storage.QuotaExceededError` specifically for that condition —
  // that's the ONE error this handler treats as recoverable (shown as the
  // "storage limit reached" banner, prompting the user to trim their
  // rules). Any OTHER kind of error (a real bug, a storage API failure
  // unrelated to quota, etc.) is deliberately re-thrown rather than
  // swallowed, so it isn't silently mistaken for a quota problem and
  // surfaces as a real error instead.
  saveBtn.addEventListener("click", async () => {
    // A second click while a save (or a profile load) is still in flight
    // is ignored: two overlapping saves would race each other's writes.
    if (!currentProfile || saving || loadingProfile) return;
    saving = true;
    syncSaveBtn();
    // Captured up front so a profile switch mid-save can't redirect the
    // write onto a different id than the data being saved belongs to.
    const profileId = currentProfileId;
    const toSave = sanitizeProfileForSave(currentProfile);
    try {
      await core.storage.storageSet("profile:" + profileId, toSave);
      await core.storage.saveProfileIndexEntry(profileId, toSave.name);
      await refreshIndexAndSettings();
      showSavedBanner();
    } catch (e) {
      if (e instanceof core.storage.QuotaExceededError) {
        showQuotaBanner();
      } else {
        throw e;
      }
    } finally {
      saving = false;
      syncSaveBtn();
    }
  });

  // The Block List "fetch tags from a video link" control is mounted
  // ONCE here (unlike categories, this static section never gets torn
  // down and rebuilt) — `getRules`/`getContainer` read
  // `currentProfile`/`blockList` fresh on every click instead of
  // capturing them now, since `currentProfile` gets reassigned to a
  // different profile's data whenever the user switches profiles.
  blockVideoFetchMount.appendChild(
    createVideoTagFetcher({
      getRules: () => currentProfile && currentProfile.blockList,
      getContainer: () => blockList,
      makeEntry: (type, value, group) => core.model.createHardEntry(type, value, group),
    })
  );

  if (trainEnabledEl) {
    trainEnabledEl.addEventListener("change", () => {
      syncTrainingChildren();
      persistSettingsField((s) => {
        s.trainSignals = s.trainSignals || {};
        s.trainSignals.enabled = trainEnabledEl.checked;
      });
    });
  }
  if (trainDontRecommendEl) {
    trainDontRecommendEl.addEventListener("change", () => {
      persistSettingsField((s) => {
        s.trainSignals = s.trainSignals || {};
        s.trainSignals.dontRecommendChannel = trainDontRecommendEl.checked;
      });
    });
  }
  if (trainRemoveHistoryEl) {
    trainRemoveHistoryEl.addEventListener("change", () => {
      persistSettingsField((s) => {
        s.trainSignals = s.trainSignals || {};
        s.trainSignals.removeFromHistory = trainRemoveHistoryEl.checked;
      });
    });
  }
  if (autoReloadOptEl) {
    autoReloadOptEl.addEventListener("change", () => {
      persistSettingsField((s) => {
        s.autoReload = autoReloadOptEl.checked;
      });
    });
  }
  if (autoCloseOptEl) {
    autoCloseOptEl.addEventListener("change", () => {
      persistSettingsField((s) => {
        s.autoCloseBlockedTabs = autoCloseOptEl.checked;
      });
    });
  }
  if (viewAuditBtn) {
    viewAuditBtn.addEventListener("click", async () => {
      if (!auditLogEl) return;
      auditLogEl.textContent = "Loading…";
      try {
        let entries = [];
        if (globalThis.__Ratio.core.feedback) {
          entries = await globalThis.__Ratio.core.feedback.getAuditLog();
        } else if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
          const out = await new Promise((r) => chrome.storage.local.get("ratio-feedback-audit", r));
          entries = (out && out["ratio-feedback-audit"]) || [];
        }
        if (!entries.length) {
          auditLogEl.textContent = "No training actions yet.";
          return;
        }
        auditLogEl.textContent = entries
          .slice(-20)
          .reverse()
          .map((e) => `${new Date(e.at).toLocaleString()}: ${e.action} ${e.videoId} — ${e.ok ? "ok" : e.reason}`)
          .join("\n");
      } catch (e) {
        auditLogEl.textContent = "Could not load log.";
      }
    });
  }
  if (clearAuditBtn) {
    clearAuditBtn.addEventListener("click", async () => {
      try {
        if (globalThis.__Ratio.core.feedback) {
          await globalThis.__Ratio.core.feedback.clearAuditLog();
        } else if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
          await new Promise((r) => chrome.storage.local.remove("ratio-feedback-audit", r));
        }
        if (auditLogEl) auditLogEl.textContent = "Log cleared.";
      } catch (e) {}
    });
  }

  // Wires the click handlers for the 3 static section headers
  // (Profiles/Categories/Block List) — see
  // wireStaticCollapseToggles() above. Dynamic per-category collapse
  // toggles wire themselves individually inside renderCategoryRow().
  wireStaticCollapseToggles();

  // Fades/rises the whole page in once, right as this script starts
  // running — the page's very first "view" getting the same calm
  // entrance treatment as every later profile switch, instead of the
  // browser's default instant paint.
  document.body.classList.add("view-enter");
  init();
})();
