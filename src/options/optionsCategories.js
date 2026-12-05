/*
 * optionsCategories.js — category card list rendering + weight dials.
 *
 * Job: render one draggable category card per category (header + rule list)
 * and the Other catch-all dial, keeping every weight summing to 100.
 * Contract: renderCategories() rebuilds all cards from state.currentProfile
 * (destroying old dials first); appendCategoryRow() animates in exactly one
 * new card. handleWeightChange rebalances via optionsWeights and pushes new
 * values into every OTHER dial display. Category order is match priority.
 * Throws nothing.
 */
(function () {
  const ns = (globalThis.__Ratio = globalThis.__Ratio || {});
  const options = (ns.options = ns.options || {});

  // The weight array is the single source of truth rebalanceWeights acts
  // on: every category weight in order, Other last. Same order dials[] uses.
  function currentWeightsArray() {
    const { currentProfile } = options.state;
    return currentProfile.categories.map((c) => c.weight || 0).concat([currentProfile.otherWeight || 0]);
  }

  function applyWeightsArray(weights) {
    const { currentProfile } = options.state;
    currentProfile.categories.forEach((c, i) => {
      c.weight = weights[i];
    });
    currentProfile.otherWeight = weights[weights.length - 1];
  }

  // Runs on real user dial interaction: recomputes the whole rebalanced set,
  // writes it back, and pushes the new value into every OTHER dial (never
  // the one being dragged — re-setting it mid-drag would fight the pointer).
  function handleWeightChange(index, newValue) {
    const { state } = options;
    if (!state.currentProfile) return;
    const rebalanced = options.rebalanceWeights(options.currentWeightsArray(), index, newValue);
    options.applyWeightsArray(rebalanced);
    state.dials.forEach((dial, i) => {
      if (!dial || i === index) return;
      dial.setValue(rebalanced[i]);
    });
  }

  // One draggable category card: name/color/weight/delete header plus the
  // category's rule list. Only the grip handle is draggable — the whole row
  // used to be, which let text-selection drags inside inputs start a
  // reorder instead (dragover/drop on the row still accept drops; only the
  // drag SOURCE needs draggable=true).
  function renderCategoryRow(category, index) {
    const { state } = options;
    const row = document.createElement("div");
    row.className = "category-row";
    row.dataset.index = String(index);
    // Stable identity across re-renders (indices shift, ids don't) — withFlip
    // matches rows by THIS, not by data-index.
    row.dataset.categoryId = category.id;

    const dragHandle = document.createElement("span");
    dragHandle.className = "category-drag-handle";
    dragHandle.draggable = true;
    dragHandle.setAttribute("aria-hidden", "true");
    dragHandle.innerHTML = '<svg class="icon" fill="currentColor" stroke="none"><use href="#icon-grip"></use></svg>';
    row.appendChild(dragHandle);

    dragHandle.addEventListener("dragstart", () => {
      state.dragFromIndex = index;
      row.classList.add("dragging");
    });
    dragHandle.addEventListener("dragend", () => {
      row.classList.remove("dragging");
    });
    // preventDefault() here is REQUIRED — without it the browser never
    // allows dropping, and the drop handler below would never fire.
    row.addEventListener("dragover", (e) => {
      e.preventDefault();
    });
    // Move the dragged category in the array, then rebuild the whole list
    // from scratch (simpler than surgical DOM moves) with a FLIP glide.
    row.addEventListener("drop", (e) => {
      e.preventDefault();
      const dropIndex = Number(row.dataset.index);
      if (state.dragFromIndex === null || state.dragFromIndex === dropIndex) return;
      options.withFlip(() => {
        const [moved] = state.currentProfile.categories.splice(state.dragFromIndex, 1);
        state.currentProfile.categories.splice(dropIndex, 0, moved);
        state.dragFromIndex = null;
        options.renderCategories();
      });
    });

    const head = document.createElement("div");
    head.className = "category-head";

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "input";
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

    // The dial fires onChange only from real user interaction (drag or
    // keyboard) and rebalances every other bucket to keep the total at 100%.
    const dial = RatioUI.createDial({
      value: category.weight || 0,
      color: category.color || "#9CAF88",
      ariaLabel: (category.name || "Category") + " weight",
      onChange: (v) => options.handleWeightChange(index, v),
    });
    state.dials[index] = dial;
    colorInput.addEventListener("input", () => {
      dial.setColor(category.color);
    });

    const deleteBtn = options.iconButton(
      "btn btn-icon btn-icon-danger",
      '<svg class="icon"><use href="#icon-trash"></use></svg>',
      "Delete category"
    );
    // Deleting is irreversible: collapse first, then rebalance as if the
    // dial had been dragged to 0 (share redistributes proportionally),
    // then FLIP-remove so rows below glide up.
    deleteBtn.addEventListener("click", () => {
      if (!confirm(`Delete category "${category.name}"?`)) return;
      options.animateRemoval(row, () => {
        const rebalanced = options.rebalanceWeights(options.currentWeightsArray(), index, 0);
        options.applyWeightsArray(rebalanced);
        options.withFlip(() => {
          state.currentProfile.categories.splice(index, 1);
          options.renderCategories();
        });
      });
    });

    // Per-category rule-list toggle, same mechanism as top-level sections.
    // Starts COLLAPSED: showing every rule of every category at once is the
    // clutter this toggle exists to avoid.
    const collapseBtn = options.iconButton(
      "btn btn-icon",
      '<svg class="icon collapse-chevron collapsed"><use href="#icon-chevron-down"></use></svg>',
      "Toggle rule list",
      "button"
    );
    collapseBtn.setAttribute("aria-expanded", "false");

    head.appendChild(nameInput);
    head.appendChild(colorInput);
    head.appendChild(dial.el);
    head.appendChild(collapseBtn);
    head.appendChild(deleteBtn);
    row.appendChild(head);

    const rulesBody = document.createElement("div");
    rulesBody.className = "collapsible-body collapsed";
    rulesBody.style.maxHeight = "0px";

    const rulesContainer = document.createElement("div");
    options.renderRuleListInto(rulesContainer, category.rules);
    rulesBody.appendChild(rulesContainer);

    const core = globalThis.__Ratio.core;
    const addRuleBtn = document.createElement("button");
    addRuleBtn.className = "btn btn-outline";
    addRuleBtn.innerHTML = '<svg class="icon"><use href="#icon-plus"></use></svg> Add Rule';
    addRuleBtn.addEventListener("click", () => {
      const rule = core.model.createRule("keyword", "");
      category.rules.push(rule);
      options.appendRuleRow(rulesContainer, rule, category.rules);
    });
    rulesBody.appendChild(addRuleBtn);

    // Plain captured references are fine here: this whole row (including
    // category and rulesContainer) is rebuilt on every profile switch, so
    // the backing array can never go stale the way the block list's can.
    rulesBody.appendChild(
      options.createVideoTagFetcher({
        getRules: () => category.rules,
        getContainer: () => rulesContainer,
        makeEntry: (type, value, group) => core.model.createRule(type, value, group),
      })
    );
    row.appendChild(rulesBody);

    collapseBtn.addEventListener("click", () => {
      const wasExpanded = collapseBtn.getAttribute("aria-expanded") === "true";
      collapseBtn.setAttribute("aria-expanded", wasExpanded ? "false" : "true");
      options.setCollapsed(rulesBody, collapseBtn.querySelector(".collapse-chevron"), wasExpanded);
    });

    return row;
  }

  // Animates in exactly one new card (a full renderCategories() would replay
  // every existing card's entrance, reading as "the whole list reloaded").
  // dials[index] still holds the Other dial — retire it first, since the new
  // category's dial takes that slot, then rebuild Other bound to its new index.
  function appendCategoryRow(category) {
    const { state } = options;
    const index = state.currentProfile.categories.length - 1;
    if (state.dials[index]) state.dials[index].destroy();
    const row = options.renderCategoryRow(category, index);
    row.classList.add("stagger-enter");
    options.els.categoriesList.appendChild(row);
    options.renderOtherDial();
  }

  // Full rebuild (add/delete/reorder/switch): destroys old dials first so
  // pointer/keyboard listeners don't pile up on detached DOM nodes.
  function renderCategories() {
    const { state, els } = options;
    state.dials.forEach((dial) => dial && dial.destroy());
    state.dials = [];
    options.clearList(els.categoriesList);
    if (!state.currentProfile) return;
    state.currentProfile.categories.forEach((category, index) => {
      const row = options.renderCategoryRow(category, index);
      row.classList.add("stagger-enter");
      row.style.animationDelay = index * 70 + "ms";
      els.categoriesList.appendChild(row);
    });

    options.renderOtherDial();
  }

  // (Re)builds the Other catch-all dial bound to the CURRENT otherIndex
  // (= categories.length) — never reuse an older one. The gold accent
  // marks Other as visually distinct from user-colored categories.
  function renderOtherDial() {
    const { state, els } = options;
    const otherIndex = state.currentProfile.categories.length;
    els.otherDialMount.innerHTML = "";
    const otherDial = RatioUI.createDial({
      value: state.currentProfile.otherWeight || 0,
      color: "var(--color-accent)",
      ariaLabel: "Other weight",
      onChange: (v) => options.handleWeightChange(otherIndex, v),
    });
    state.dials[otherIndex] = otherDial;
    els.otherDialMount.appendChild(otherDial.el);
  }

  options.currentWeightsArray = currentWeightsArray;
  options.applyWeightsArray = applyWeightsArray;
  options.handleWeightChange = handleWeightChange;
  options.renderCategoryRow = renderCategoryRow;
  options.appendCategoryRow = appendCategoryRow;
  options.renderCategories = renderCategories;
  options.renderOtherDial = renderOtherDial;
})();
