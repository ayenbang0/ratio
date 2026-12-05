/*
 * optionsDom.js — tiny DOM helpers and status banners for the options page.
 *
 * Job: build icon buttons without repeating boilerplate, empty rule
 * containers without leaking dropdown listeners, and show/hide the two
 * mutually-exclusive status toasts.
 * Contract: clearList(container) destroys every rule-type dropdown inside
 * before clearing (a body-level portal listener would otherwise leak).
 * showQuotaBanner/showSavedBanner are mutually exclusive; hideBanners hides
 * both. Throws nothing.
 */
(function () {
  const ns = (globalThis.__Ratio = globalThis.__Ratio || {});
  const options = (ns.options = ns.options || {});

  // Icon-only button with a visually-hidden accessible name. svgHtml is
  // passed verbatim so each call site keeps its exact icon markup.
  function iconButton(className, svgHtml, srLabel, type) {
    const btn = document.createElement("button");
    if (type) btn.type = type;
    btn.className = className;
    btn.innerHTML = svgHtml + '<span class="sr-only">' + srLabel + "</span>";
    return btn;
  }

  // Empties container, first destroying every rule-type dropdown inside it
  // (a dropdown's menu is a body-level portal with document listeners, so
  // discarding row DOM alone would leak both).
  function clearList(container) {
    container.querySelectorAll(".rule-row").forEach((row) => {
      const dd = options.state.ruleRowDropdowns.get(row);
      if (dd) dd.destroy();
    });
    container.innerHTML = "";
  }

  // Quota and Saved banners are mutually exclusive — only one status shows
  // at a time. Toggling classes (not inline display) lets theme.css
  // transition them in. The .shake is never the only error cue (red
  // color/icon/text already say "error"); .pop-in is reserved for the
  // success checkmark.
  function showQuotaBanner() {
    const { quotaBanner, savedBanner } = options.els;
    quotaBanner.classList.add("visible");
    savedBanner.classList.remove("visible");
    quotaBanner.classList.remove("shake");
    void quotaBanner.offsetWidth; // restart the shake even on a rapid repeat failure
    quotaBanner.classList.add("shake");
  }

  function showSavedBanner() {
    const { quotaBanner, savedBanner } = options.els;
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

  function hideBanners() {
    options.els.quotaBanner.classList.remove("visible");
    options.els.savedBanner.classList.remove("visible");
  }

  options.iconButton = iconButton;
  options.clearList = clearList;
  options.showQuotaBanner = showQuotaBanner;
  options.showSavedBanner = showSavedBanner;
  options.hideBanners = hideBanners;
})();
