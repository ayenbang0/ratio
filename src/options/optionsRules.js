/*
 * optionsRules.js — match-rule list and rule-group card rendering.
 *
 * Job: render one editable rule row per rule, one collapsible group card
 * per batch of video-fetched keywords, and the full rule list from scratch.
 * Contract: every renderer takes the LIVE backing array (removal looks the
 * rule up by reference at click time, so indices stay correct). onRemoved /
 * onChanged fire only after the removal animation finishes. render*Into is
 * for full rebuilds; appendRuleRow/appendRuleGroup animate in exactly one
 * new row/card. Throws nothing.
 */
(function () {
  const ns = (globalThis.__Ratio = globalThis.__Ratio || {});
  const options = (ns.options = ns.options || {});

  // The two kinds of match rule a category/block entry can use. Channel-id
  // and single-video rules were removed (exact-id is undiscoverable; one
  // exact video is rarely useful) — the video-tag fetcher replaces the
  // latter by generating ordinary keyword rules from a video's own tags.
  const RULE_TYPES = ["keyword", "channelName"];

  function createRuleTypeDropdown(selected, onChange) {
    return RatioUI.createDropdown({
      options: RULE_TYPES.map((t) => ({ value: t, label: t })),
      value: selected,
      ariaLabel: "Rule type",
      onChange,
    });
  }

  // One editable rule row: type dropdown, value input, remove button.
  function renderRuleRow(rule, rules, onRemoved) {
    const row = document.createElement("div");
    row.className = "rule-row";

    const typeDropdown = options.createRuleTypeDropdown(rule.type, (v) => {
      rule.type = v;
    });

    const valueInput = document.createElement("input");
    valueInput.type = "text";
    valueInput.className = "input";
    valueInput.value = rule.value || "";
    valueInput.placeholder = "value";
    valueInput.setAttribute("aria-label", "Rule value");
    valueInput.addEventListener("input", () => {
      rule.value = valueInput.value;
    });

    const removeBtn = options.iconButton(
      "btn btn-icon btn-icon-danger",
      '<svg class="icon"><use href="#icon-trash"></use></svg>',
      "Remove rule"
    );
    removeBtn.addEventListener("click", () => {
      options.animateRemoval(row, () => {
        typeDropdown.destroy();
        const idx = rules.indexOf(rule);
        if (idx !== -1) rules.splice(idx, 1);
        onRemoved();
      });
    });

    options.state.ruleRowDropdowns.set(row, typeDropdown);
    row.appendChild(typeDropdown.el);
    row.appendChild(valueInput);
    row.appendChild(removeBtn);
    return row;
  }

  // One collapsible card for a batch of rules added together by the video
  // fetcher — so one pasted link shows as ONE compact card (title, count,
  // toggle, remove-all) instead of a dozen loose rows. Starts collapsed.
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
    // Keeps the "Title · N" count in sync after a single keyword is removed
    // in place — deliberately NOT a full onChanged() rebuild, which would
    // reset the card back to collapsed.
    const updateLabel = () => {
      labelEl.textContent = (groupLabel || "Video keywords") + ` \u00b7 ${groupRules.length}`;
    };
    updateLabel();

    const removeAllBtn = options.iconButton(
      "btn btn-icon btn-icon-danger",
      '<svg class="icon"><use href="#icon-trash"></use></svg>',
      "Remove all rules from this video",
      "button"
    );
    removeAllBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const label = groupLabel || "this video";
      const count = groupRules.length;
      if (!confirm(`Remove all ${count} keyword${count === 1 ? "" : "s"} from "${label}"?`)) return;
      options.animateRemoval(card, () => {
        groupRules.forEach((r) => {
          const idx = rules.indexOf(r);
          if (idx !== -1) rules.splice(idx, 1);
        });
        onChanged();
      });
    });

    head.appendChild(toggleBtn);
    head.appendChild(removeAllBtn);

    // Starts collapsed, same as a freshly-rendered category card.
    const body = document.createElement("div");
    body.className = "collapsible-body collapsed";
    body.style.maxHeight = "0px";
    groupRules.forEach((rule) => {
      body.appendChild(
        options.renderRuleRow(rule, rules, () => {
          const idx = groupRules.indexOf(rule);
          if (idx !== -1) groupRules.splice(idx, 1);
          if (groupRules.length === 0) {
            onChanged(); // nothing left to show — full re-render is unavoidable
          } else {
            updateLabel();
          }
        })
      );
    });

    toggleBtn.addEventListener("click", () => {
      const wasExpanded = toggleBtn.getAttribute("aria-expanded") === "true";
      toggleBtn.setAttribute("aria-expanded", wasExpanded ? "false" : "true");
      options.setCollapsed(body, toggleBtn.querySelector(".collapse-chevron"), wasExpanded);
    });

    card.appendChild(head);
    card.appendChild(body);
    return card;
  }

  // Full rebuild: one row per ungrouped rule, one group card per distinct
  // groupId. For INITIAL renders and post-removal refreshes — not for
  // adding, which uses appendRuleRow/appendRuleGroup so only the new row
  // animates in.
  function renderRuleListInto(container, rules) {
    options.clearList(container);
    if (rules.length === 0) {
      const empty = document.createElement("div");
      empty.className = "list-empty";
      empty.textContent = "No rules.";
      container.appendChild(empty);
      return;
    }
    const renderedGroups = new Set();
    rules.forEach((rule) => {
      if (rule.groupId) {
        if (renderedGroups.has(rule.groupId)) return;
        renderedGroups.add(rule.groupId);
        const groupRules = rules.filter((r) => r.groupId === rule.groupId);
        container.appendChild(
          options.renderRuleGroup(rule.groupId, rule.groupLabel, groupRules, rules, () =>
            options.renderRuleListInto(container, rules)
          )
        );
      } else {
        container.appendChild(
          options.renderRuleRow(rule, rules, () => options.renderRuleListInto(container, rules))
        );
      }
    });
  }

  function appendRuleGroup(container, groupId, groupLabel, groupRules, rules) {
    const emptyEl = container.querySelector(".list-empty");
    if (emptyEl) emptyEl.remove();
    const card = options.renderRuleGroup(groupId, groupLabel, groupRules, rules, () =>
      options.renderRuleListInto(container, rules)
    );
    card.classList.add("stagger-enter");
    container.appendChild(card);
  }

  function appendRuleRow(container, rule, rules) {
    const emptyEl = container.querySelector(".list-empty");
    if (emptyEl) emptyEl.remove();
    const row = options.renderRuleRow(rule, rules, () => options.renderRuleListInto(container, rules));
    row.classList.add("stagger-enter");
    container.appendChild(row);
  }

  // The block list is a plain rule array (no name/color/weight), so it
  // reuses the rule-list renderer directly.
  function renderHardEntryList(container, entries) {
    options.renderRuleListInto(container, entries);
  }

  options.createRuleTypeDropdown = createRuleTypeDropdown;
  options.renderRuleRow = renderRuleRow;
  options.renderRuleGroup = renderRuleGroup;
  options.renderRuleListInto = renderRuleListInto;
  options.appendRuleGroup = appendRuleGroup;
  options.appendRuleRow = appendRuleRow;
  options.renderHardEntryList = renderHardEntryList;
})();
