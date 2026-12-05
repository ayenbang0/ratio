/*
 * dropdown.js — reusable custom dropdown, one job: replace a native
 * <select> whose OS-drawn popup list can't be styled or positioned.
 *
 * Contract: `createDropdown({ options, value?, ariaLabel, onChange? })`
 * returns `{ el, getValue, setValue(v, { notify? }?), setOptions(options,
 * { keepValue? }?), destroy }`. onChange fires only on real user picks (or
 * setValue with { notify: true }). The open menu is a document.body-level
 * "portal" (position: fixed) so ancestor overflow:hidden (e.g. options
 * page .collapsible-body) can never clip it.
 * Exposed as window.RatioUI.createDropdown (no bundler in this project).
 */
(function (global) {
  "use strict";
  const ns = (global.RatioUI = global.RatioUI || {});

  /**
   * @param {Object} config
   * @param {{value: string, label: string}[]} config.options - the choices.
   * @param {string} [config.value] - initially-selected option's value.
   * @param {string} config.ariaLabel - accessible name for the trigger button.
   * @param {(value: string) => void} [config.onChange] - called with the new
   *   value whenever the USER picks a different option (never by a
   *   programmatic setValue() unless { notify: true } is passed).
   * @returns {{ el: HTMLElement, getValue: () => string,
   *   setValue: (v: string, opts?: { notify?: boolean }) => void,
   *   setOptions: (options: {value:string,label:string}[],
   *     opts?: { keepValue?: boolean }) => void, destroy: () => void }}
   */
  function createDropdown({ options, value, ariaLabel, onChange }) {
    let items = options ? options.slice() : [];
    let currentValue = value;
    let open = false;
    let activeIndex = -1;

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

    // Detached until first open; open_() appends it to document.body.
    const menu = document.createElement("ul");
    menu.className = "dropdown-menu";
    menu.setAttribute("role", "listbox");
    menu.hidden = true;

    wrapper.appendChild(trigger);

    function renderTriggerLabel() {
      const match = items.find((o) => o.value === currentValue);
      triggerLabel.textContent = match ? match.label : items[0] ? items[0].label : "";
    }

    function renderMenuItems() {
      menu.innerHTML = "";
      items.forEach((opt, i) => {
        const li = document.createElement("li");
        li.className = "dropdown-option";
        li.setAttribute("role", "option");
        li.tabIndex = -1;
        li.dataset.value = opt.value;
        li.textContent = opt.label;
        if (opt.value === currentValue) {
          li.setAttribute("aria-selected", "true");
          li.classList.add("dropdown-option-selected");
        } else {
          li.setAttribute("aria-selected", "false");
        }
        li.addEventListener("click", () => {
          selectByIndex(i, { notify: true });
          close();
          trigger.focus();
        });
        menu.appendChild(li);
      });
    }

    // Syncs the already-built <li>s to currentValue without rebuilding
    // them (no DOM churn, no listener re-attachment on every pick).
    function updateSelectionUI() {
      for (const li of menu.children) {
        const selected = li.dataset.value === currentValue;
        li.setAttribute("aria-selected", selected ? "true" : "false");
        li.classList.toggle("dropdown-option-selected", selected);
      }
    }

    function selectByIndex(index, opts) {
      const opt = items[index];
      if (!opt) return;
      currentValue = opt.value;
      renderTriggerLabel();
      updateSelectionUI();
      if (opts && opts.notify && typeof onChange === "function") {
        onChange(currentValue);
      }
    }

    function focusActive() {
      const el = menu.children[activeIndex];
      if (el) el.focus({ preventScroll: true });
    }

    // Viewport-anchored position (the menu is position:fixed): below the
    // trigger, or above it when there is no room below. Never covers its
    // own trigger.
    function positionMenu() {
      const rect = trigger.getBoundingClientRect();
      const menuHeight = Math.min(menu.scrollHeight, 240); // matches max-height in theme.css
      const openUpward = window.innerHeight - rect.bottom < menuHeight + 8 && rect.top > menuHeight + 8;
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

    // Document-level handlers live only while the menu is open (added in
    // open_, removed in close) so they can never accumulate. Scroll/resize
    // close the menu instead of tracking the trigger: a position:fixed
    // portal would otherwise point at stale coordinates.
    function onOutsideMouseDown(e) {
      if (!wrapper.contains(e.target) && !menu.contains(e.target)) close();
    }

    function onScroll(e) {
      // Scrolling the menu's own list must not close it — only any other
      // scroll, which moved the trigger. Capture phase catches scrolls of
      // any scrollable ancestor, not just window-level scrolls.
      if (e.target && e.target !== document && menu.contains(e.target)) return;
      close();
    }

    function onResize() {
      close();
    }

    function bindGlobalHandlers() {
      document.addEventListener("mousedown", onOutsideMouseDown, true);
      document.addEventListener("scroll", onScroll, true);
      window.addEventListener("resize", onResize);
    }

    function unbindGlobalHandlers() {
      document.removeEventListener("mousedown", onOutsideMouseDown, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    }

    function open_() {
      if (open) return;
      open = true;
      document.body.appendChild(menu); // re-append moves it; never duplicates
      menu.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      positionMenu();
      activeIndex = items.findIndex((o) => o.value === currentValue);
      if (activeIndex < 0) activeIndex = 0;
      focusActive();
      bindGlobalHandlers();
    }

    function close() {
      if (!open) return;
      open = false;
      menu.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      unbindGlobalHandlers();
    }

    trigger.addEventListener("click", () => {
      if (open) close();
      else open_();
    });

    trigger.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        open_();
      }
    });

    // Standard listbox keys once an option has focus: arrows move,
    // Enter/Space picks, Home/End jump, Escape cancels, Tab exits the
    // portal back through the trigger so focus order stays in the page.
    menu.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        activeIndex = Math.min(items.length - 1, activeIndex + 1);
        focusActive();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        activeIndex = Math.max(0, activeIndex - 1);
        focusActive();
      } else if (e.key === "Home") {
        e.preventDefault();
        activeIndex = 0;
        focusActive();
      } else if (e.key === "End") {
        e.preventDefault();
        activeIndex = Math.max(0, items.length - 1);
        focusActive();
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
      setValue(v, opts) {
        currentValue = v;
        renderTriggerLabel();
        renderMenuItems();
        if (opts && opts.notify && typeof onChange === "function") onChange(currentValue);
      },
      // Rebuilds the option list (e.g. after a profile add/rename/delete).
      // Keeps the current value when it still exists; otherwise falls back
      // to the first new option (pass { keepValue: false } to always take
      // the first new option).
      setOptions(newOptions, opts) {
        items = newOptions ? newOptions.slice() : [];
        const keepValue = !opts || opts.keepValue !== false;
        if (!keepValue || !items.some((o) => o.value === currentValue)) {
          currentValue = items[0] ? items[0].value : undefined;
        }
        renderTriggerLabel();
        renderMenuItems();
      },
      // Drops document-level listeners and removes the body-level portal,
      // so discarding `el` (e.g. a removed rule row) leaves nothing behind
      // in document.body.
      destroy() {
        close();
        if (menu.parentNode) menu.parentNode.removeChild(menu);
      },
    };
  }

  ns.createDropdown = createDropdown;
})(globalThis);
