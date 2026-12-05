/*
 * Ratio — reusable custom dropdown (replaces native <select>).
 *
 * WHY THIS FILE EXISTS: a native <select>'s open popup list is drawn by
 * the operating system/browser chrome, not by this extension's CSS —
 * there is no reliable, cross-version way to round its corners or
 * guarantee it never overlaps its own closed box (Chrome has only very
 * recent, opt-in, experimental support for styling a <select>'s popup,
 * not safe to depend on here). This file builds a small custom
 * button+listbox dropdown from scratch instead, matching the pattern
 * src/shared/dial.js already established for this project: a single
 * dependency-free factory function on a shared global namespace.
 *
 *   window.RatioUI.createDropdown({ options, value, ariaLabel, onChange })
 *
 * Positioning: the popup list is always anchored to the BOTTOM of the
 * trigger button (or above it, if there isn't enough room below in the
 * viewport), so it can never cover the button that opens it. It is also
 * rendered as a "portal": the open `<ul class="dropdown-menu">` is moved
 * to a direct child of `document.body` with `position: fixed` and a very
 * high z-index, computed from the trigger's live `getBoundingClientRect()`
 * — NOT left nested inside the dropdown's own trigger wrapper. This
 * matters because several containers on the options page (most notably
 * `.collapsible-body`, used by every collapsible category/section) have
 * `overflow: hidden` so their collapse animation can clip their own
 * content — if the menu stayed a normal nested child, opening a rule's
 * type dropdown near the bottom of an expanded category would get its
 * popup silently clipped off by that ancestor. Rendering at the
 * `document.body` level sits the menu in the ROOT stacking context,
 * immune to any ancestor's overflow/opacity/transform/z-index.
 */
(function (global) {
  const ns = (global.RatioUI = global.RatioUI || {});

  /**
   * @param {Object} config
   * @param {{value: string, label: string}[]} config.options - the choices.
   * @param {string} [config.value] - initially-selected option's value.
   * @param {string} config.ariaLabel - accessible name for the trigger button.
   * @param {(value: string) => void} [config.onChange] - called with the new
   *   value whenever the USER picks a different option (never called by a
   *   programmatic setValue() unless { notify: true } is passed).
   * @returns {{
   *   el: HTMLElement,
   *   getValue: () => string,
   *   setValue: (v: string, opts?: { notify?: boolean }) => void,
   *   setOptions: (options: {value:string,label:string}[], opts?: { keepValue?: boolean }) => void,
   *   destroy: () => void,
   * }}
   */
  function createDropdown({ options, value, ariaLabel, onChange }) {
    let items = options ? options.slice() : [];
    let currentValue = value;
    let open = false;
    let activeIndex = -1;
    let outsideClickHandler = null;

    const wrapper = document.createElement("div");
    wrapper.className = "dropdown";

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "dropdown-trigger input";
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("aria-label", ariaLabel || "");

    const triggerLabel = document.createElement("span");
    triggerLabel.className = "dropdown-trigger-label";

    const chevron = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    chevron.setAttribute("class", "icon dropdown-chevron");
    chevron.setAttribute("aria-hidden", "true");
    const chevronUse = document.createElementNS("http://www.w3.org/2000/svg", "use");
    chevronUse.setAttribute("href", "#icon-chevron-down");
    chevron.appendChild(chevronUse);

    trigger.appendChild(triggerLabel);
    trigger.appendChild(chevron);

    // The menu is intentionally NOT appended into `wrapper` — see the
    // file header comment on why it's a document.body-level "portal"
    // instead. It starts fully detached from the document; open_()
    // appends it to document.body the first time it's shown.
    const menu = document.createElement("ul");
    menu.className = "dropdown-menu";
    menu.setAttribute("role", "listbox");
    menu.hidden = true;

    wrapper.appendChild(trigger);

    // Rebuilds the label shown on the closed trigger button to match
    // `currentValue` — falls back to the first option's label if the
    // current value doesn't match anything (e.g. it was never set).
    function renderTriggerLabel() {
      const match = items.find((o) => o.value === currentValue);
      triggerLabel.textContent = match ? match.label : items[0] ? items[0].label : "";
    }

    // Rebuilds every <li role="option"> from `items`, marking whichever
    // one matches `currentValue` as aria-selected and visually highlighted.
    function renderMenuItems() {
      menu.innerHTML = "";
      items.forEach((opt, i) => {
        const li = document.createElement("li");
        li.className = "dropdown-option";
        li.setAttribute("role", "option");
        li.tabIndex = -1;
        li.dataset.value = opt.value;
        li.textContent = opt.label;
        const selected = opt.value === currentValue;
        li.setAttribute("aria-selected", selected ? "true" : "false");
        if (selected) li.classList.add("dropdown-option-selected");
        li.addEventListener("click", () => {
          selectByIndex(i, { notify: true });
          close();
          trigger.focus();
        });
        menu.appendChild(li);
      });
    }

    // Applies `items[index]` as the current value. Params: `opts.notify` —
    // when true (real user selection), calls the caller's onChange; a
    // silent internal call (e.g. re-rendering after setOptions) never does.
    function selectByIndex(index, opts) {
      const opt = items[index];
      if (!opt) return;
      currentValue = opt.value;
      renderTriggerLabel();
      renderMenuItems();
      if (opts && opts.notify && typeof onChange === "function") {
        onChange(currentValue);
      }
    }

    // A scroll or resize while the menu is open would leave a
    // position:fixed portal pointing at stale coordinates (the trigger
    // has visually moved but the menu hasn't), so both close the menu
    // outright rather than trying to continuously re-track the trigger.
    // `true` (capture phase) on scroll is required to catch scrolling of
    // ANY scrollable ancestor (like this long options page's own
    // document scroll), not just window-level scroll events, which don't
    // bubble.
    let scrollCloseHandler = null;
    let resizeCloseHandler = null;

    // Computes where the menu should sit in VIEWPORT coordinates (since
    // it's position:fixed, detached from document.body, not a sibling of
    // the trigger anymore) and whether it needs to flip above the
    // trigger instead of below — this is what guarantees the menu never
    // covers its own trigger AND never gets clipped off the bottom of
    // the screen on a long page.
    function positionMenu() {
      const rect = trigger.getBoundingClientRect();
      const menuHeight = Math.min(menu.scrollHeight, 240); // matches max-height in theme.css
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUpward = spaceBelow < menuHeight + 8 && rect.top > menuHeight + 8;
      menu.style.left = rect.left + "px";
      menu.style.width = rect.width + "px";
      if (openUpward) {
        menu.style.top = "auto";
        menu.style.bottom = window.innerHeight - rect.top + 6 + "px";
      } else {
        menu.style.bottom = "auto";
        menu.style.top = rect.bottom + 6 + "px";
      }
    }

    function open_() {
      if (open) return;
      open = true;
      // Attach the portal to document.body the first time this dropdown
      // is opened (and every time thereafter — appendChild on an element
      // already in the document just moves it, so re-opening after a
      // close is a cheap no-op re-attach, not a duplicate).
      document.body.appendChild(menu);
      menu.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      positionMenu();
      activeIndex = items.findIndex((o) => o.value === currentValue);
      if (activeIndex < 0) activeIndex = 0;
      const activeEl = menu.children[activeIndex];
      if (activeEl) activeEl.focus();

      // Any click outside the trigger AND outside the (now body-level)
      // menu closes it. Attached only while open, removed the instant it
      // closes, so this never accumulates as a lingering listener.
      outsideClickHandler = (e) => {
        if (!wrapper.contains(e.target) && !menu.contains(e.target)) close();
      };
      document.addEventListener("mousedown", outsideClickHandler, true);
      // Scrolling the menu's own list (it has a max-height) must not close
      // it — only scrolls of anything else, which move the trigger.
      scrollCloseHandler = (e) => {
        if (e.target && e.target !== document && menu.contains(e.target)) return;
        close();
      };
      document.addEventListener("scroll", scrollCloseHandler, true);
      resizeCloseHandler = () => close();
      window.addEventListener("resize", resizeCloseHandler);
    }

    function close() {
      if (!open) return;
      open = false;
      menu.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      if (outsideClickHandler) {
        document.removeEventListener("mousedown", outsideClickHandler, true);
        outsideClickHandler = null;
      }
      if (scrollCloseHandler) {
        document.removeEventListener("scroll", scrollCloseHandler, true);
        scrollCloseHandler = null;
      }
      if (resizeCloseHandler) {
        window.removeEventListener("resize", resizeCloseHandler);
        resizeCloseHandler = null;
      }
    }

    trigger.addEventListener("click", () => {
      if (open) close();
      else open_();
    });

    // Keyboard support on the trigger: Enter/Space/ArrowDown/ArrowUp all
    // open the menu (matching native <select> behavior).
    trigger.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        open_();
      }
    });

    // Keyboard support once the menu is open and an option has focus:
    // arrow keys move between options, Enter/Space selects the focused
    // one, Escape closes and returns focus to the trigger without
    // changing the value.
    menu.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        activeIndex = Math.min(items.length - 1, activeIndex + 1);
        const el = menu.children[activeIndex];
        if (el) el.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        activeIndex = Math.max(0, activeIndex - 1);
        const el = menu.children[activeIndex];
        if (el) el.focus();
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        selectByIndex(activeIndex, { notify: true });
        close();
        trigger.focus();
      } else if (e.key === "Escape") {
        e.preventDefault();
        close();
        trigger.focus();
      } else if (e.key === "Tab") {
        // Focus is inside the body-level portal, so move it back to the
        // trigger first; the browser's default Tab then continues from the
        // trigger's place in the page instead of from the end of <body>.
        trigger.focus();
        close();
      }
    });

    renderTriggerLabel();
    renderMenuItems();

    return {
      el: wrapper,
      getValue() {
        return currentValue;
      },
      // Programmatically sets the value (e.g. loading a saved profile's
      // active id) without treating it as a user selection.
      setValue(v, opts) {
        currentValue = v;
        renderTriggerLabel();
        renderMenuItems();
        if (opts && opts.notify && typeof onChange === "function") onChange(currentValue);
      },
      // Replaces the whole option list (e.g. the profile picker rebuilding
      // after a profile is added/renamed/deleted). By default keeps
      // whatever `currentValue` already was if it still exists among the
      // new options; pass `{ keepValue: false }` to instead fall back to
      // the first new option.
      setOptions(newOptions, opts) {
        items = newOptions ? newOptions.slice() : [];
        const keepValue = !opts || opts.keepValue !== false;
        if (!keepValue || !items.some((o) => o.value === currentValue)) {
          currentValue = items[0] ? items[0].value : undefined;
        }
        renderTriggerLabel();
        renderMenuItems();
      },
      // Closes the menu (dropping its listeners) and removes the portal
      // `<ul>` from document.body entirely — since the menu lives outside
      // `wrapper` now, simply discarding `wrapper` (e.g. a rule row's DOM
      // node being removed) would otherwise leave an orphaned, permanently
      // detached-but-still-in-body list element behind.
      destroy() {
        close();
        if (menu.parentNode) menu.parentNode.removeChild(menu);
      },
    };
  }

  ns.createDropdown = createDropdown;
})(globalThis);
