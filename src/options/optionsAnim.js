/*
 * optionsAnim.js — collapse/entrance animation helpers for the options page.
 *
 * Job: the ONE collapse mechanism (setCollapsed) plus removal (animateRemoval)
 * and list-reorder (withFlip) animations, so every expanding/collapsing/
 * removed/moved element looks and feels the same.
 * Contract: setCollapsed animates bodyEl (must carry theme.css's
 * .collapsible-body) and optionally rotates chevronEl. animateRemoval calls
 * onComplete exactly once after the collapse finishes (transitionend, with a
 * 300ms timeout safety net). withFlip matches rows before/after by
 * data-category-id. Throws nothing.
 */
(function () {
  const ns = (globalThis.__Ratio = globalThis.__Ratio || {});
  const options = (ns.options = ns.options || {});

  // Animates el collapsing away, then calls onComplete exactly once — so a
  // removal reads as "this collapses away" instead of an instant deletion.
  // max-height can't transition from `auto`, so the current rendered height
  // is pinned as an explicit starting max-height first.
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
    el.addEventListener("transitionend", finish, { once: true });
    setTimeout(finish, 300);
  }

  // FLIP animation around a category-list mutation: record where every row
  // is (First), mutate + re-render (Last), then invert + play so remaining
  // rows glide to their new position. Rows match before/after by
  // data-category-id, since indices shift but ids don't.
  function withFlip(mutateAndRerender) {
    const { categoriesList } = options.els;
    const before = new Map();
    categoriesList.querySelectorAll(".category-row").forEach((el) => {
      before.set(el.dataset.categoryId, el.getBoundingClientRect());
    });

    mutateAndRerender();

    requestAnimationFrame(() => {
      categoriesList.querySelectorAll(".category-row").forEach((el) => {
        const oldRect = before.get(el.dataset.categoryId);
        if (!oldRect) return; // brand-new row — its stagger-enter handles this instead
        const newRect = el.getBoundingClientRect();
        const deltaY = oldRect.top - newRect.top;
        if (Math.abs(deltaY) < 1) return;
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

  // Expands/collapses bodyEl with a smooth height animation and rotates
  // chevronEl to match. Measures scrollHeight as the explicit pixel target
  // (max-height can't animate to/from `auto`); clears the fixed height once
  // fully expanded so later-added content can grow freely.
  function setCollapsed(bodyEl, chevronEl, collapsed) {
    if (chevronEl) chevronEl.classList.toggle("collapsed", collapsed);
    const target = bodyEl.scrollHeight;
    if (collapsed) {
      bodyEl.style.maxHeight = target + "px";
      void bodyEl.offsetHeight;
      bodyEl.classList.add("collapsed");
    } else {
      bodyEl.style.maxHeight = "0px";
      void bodyEl.offsetHeight;
      bodyEl.classList.remove("collapsed");
      bodyEl.style.maxHeight = target + "px";
      const onEnd = (e) => {
        if (e.propertyName !== "max-height") return;
        bodyEl.style.maxHeight = "";
        bodyEl.removeEventListener("transitionend", onEnd);
      };
      bodyEl.addEventListener("transitionend", onEnd);
    }
  }

  // Wires every STATIC section collapse-toggle (they exist in options.html
  // at page-load, unlike category rows which wire their own toggle when
  // created). Each button's aria-controls names the body it controls.
  function wireStaticCollapseToggles() {
    document.querySelectorAll(".collapse-toggle[aria-controls]").forEach((btn) => {
      const body = document.getElementById(btn.getAttribute("aria-controls"));
      if (!body) return;
      const chevron = btn.querySelector(".collapse-chevron");
      btn.addEventListener("click", () => {
        const wasExpanded = btn.getAttribute("aria-expanded") === "true";
        btn.setAttribute("aria-expanded", wasExpanded ? "false" : "true");
        options.setCollapsed(body, chevron, wasExpanded);
      });
    });
  }

  options.animateRemoval = animateRemoval;
  options.withFlip = withFlip;
  options.setCollapsed = setCollapsed;
  options.wireStaticCollapseToggles = wireStaticCollapseToggles;
})();
