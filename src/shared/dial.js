/*
 * Ratio — reusable rotary "dial" control.
 *
 * WHY THIS FILE EXISTS: the options page lets a user set each category's
 * share of their YouTube feed as a percentage (0-100). A flat
 * <input type="range"> slider works but doesn't match the product's own
 * name/metaphor — "Ratio" — and gives no visual sense that every
 * category's percentage is part of one shared 100% pool. This file builds
 * an actual circular knob control from scratch (there is no native HTML
 * "dial" input), which options.js creates one of per category (plus one
 * for the "Other" catch-all bucket) and wires together with a rebalancing
 * algorithm so turning one dial up visibly turns the others down.
 *
 * This is a small, dependency-free, framework-free widget (consistent
 * with the rest of the project: no bundler, no npm packages) exposed as
 * a single factory function on a shared global namespace, the same
 * pattern core/*.js uses for globalThis.__Ratio:
 *
 *   window.RatioUI.createDial({ value, color, ariaLabel, onChange })
 *
 * It deliberately knows NOTHING about categories, profiles, or the 100%
 * rebalancing rule — it only knows "I show a number between 0 and 100 as
 * an angle, and I tell you when the user changes it by dragging or using
 * the keyboard." All of the "keep everything summing to 100" logic lives
 * in options.js, which calls this dial's `setValue(v, { silent: true })`
 * on every OTHER dial whenever one dial's value changes, so the whole
 * row of dials updates together without each one re-triggering the
 * rebalance loop.
 */
(function (global) {
  const ns = (global.RatioUI = global.RatioUI || {});

  // The dial is drawn as a 270-degree arc (not a full 360-degree circle)
  // with a 90-degree gap at the bottom. This is the same visual language
  // as a physical volume knob: it makes "all the way down/left" (0%) and
  // "all the way up/right" (100%) feel like distinct physical end-stops
  // instead of an ambiguous full circle where 0% and 100% would overlap
  // at the same spot. Angles here follow the SVG convention where 0
  // degrees points right and angles increase CLOCKWISE (because SVG's
  // y-axis points down, not up like ordinary math graph paper).
  const START_ANGLE = 135; // bottom-left: value = 0
  const SWEEP_DEGREES = 270; // total arc the knob travels
  const END_ANGLE = START_ANGLE + SWEEP_DEGREES; // bottom-right (405 = 45 mod 360): value = 100

  // Converts a percentage value (0-100) into the absolute angle (in
  // degrees, can exceed 360) where that value sits on the arc.
  function valueToAngle(value) {
    return START_ANGLE + (clamp(value, 0, 100) / 100) * SWEEP_DEGREES;
  }

  // Converts an absolute angle in degrees to an {x, y} point on the
  // circle of radius `r` centered at (cx, cy). This is standard
  // polar-to-cartesian conversion; `Math.cos`/`Math.sin` expect radians,
  // hence the `* Math.PI / 180` conversion.
  function polarToCartesian(cx, cy, r, angleDegrees) {
    const rad = (angleDegrees * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  }

  // Builds the "d" attribute string for an SVG <path> that draws an arc
  // from `startAngle` to `endAngle` (both in degrees) along a circle of
  // radius `r` centered at (cx, cy). Used both for the always-visible
  // full track (drawn once, startAngle=START_ANGLE, endAngle=END_ANGLE)
  // and for the colored "progress" arc that grows as the value increases
  // (startAngle=START_ANGLE, endAngle=valueToAngle(currentValue)).
  function describeArc(cx, cy, r, startAngle, endAngle) {
    const start = polarToCartesian(cx, cy, r, startAngle);
    const end = polarToCartesian(cx, cy, r, endAngle);
    // SVG's elliptical-arc command needs to know whether to take the
    // "long way" or "short way" around — anything over a 180-degree
    // sweep needs the large-arc flag set, or the browser would instead
    // draw the shorter arc going the wrong direction.
    const largeArcFlag = endAngle - startAngle > 180 ? 1 : 0;
    // sweep-flag=1 means "draw clockwise", matching our angle convention.
    return `M ${start.x} ${start.y} A ${r} ${r} 0 ${largeArcFlag} 1 ${end.x} ${end.y}`;
  }

  // Restricts `n` to the inclusive range [min, max]. Used everywhere a
  // computed value (from a drag position, a keyboard step, or a
  // rebalance calculation) might otherwise land slightly outside 0-100.
  function clamp(n, min, max) {
    return Math.min(max, Math.max(min, n));
  }

  // Given a pointer's on-screen position and the dial's own center and
  // radius, works out what 0-100 value that pointer position corresponds
  // to. This is what makes both "click anywhere on the ring to jump
  // there" and "drag around to fine-tune" work with the same code path:
  // every pointer event, from the initial press onward, just re-runs this
  // calculation.
  function angleToValue(dx, dy) {
    // atan2 gives the angle (in radians, -180..180) from the positive
    // x-axis to the point (dx, dy); converting to degrees and normalizing
    // into 0-360 matches the START_ANGLE/END_ANGLE convention above.
    let theta = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (theta < 0) theta += 360;
    // How far around from the dial's zero-point (START_ANGLE) the
    // pointer currently is, normalized to 0-360.
    let fromStart = theta - START_ANGLE;
    if (fromStart < 0) fromStart += 360;

    if (fromStart <= SWEEP_DEGREES) {
      // Pointer is somewhere along the actual 270-degree track.
      return (fromStart / SWEEP_DEGREES) * 100;
    }
    // Pointer is in the 90-degree "gap" at the bottom where there is no
    // track (between the value=100 end-stop and the value=0 end-stop).
    // Snap to whichever end-stop the pointer is closer to, so a drag that
    // sweeps past either end doesn't wrap around to the opposite value.
    const gapMidpoint = SWEEP_DEGREES + (360 - SWEEP_DEGREES) / 2;
    return fromStart < gapMidpoint ? 100 : 0;
  }

  /**
   * Creates one rotary dial control and returns a handle to it.
   *
   * @param {Object} options
   * @param {number} options.value - starting value, 0-100.
   * @param {string} options.color - CSS color for the progress arc/thumb
   *   (typically the category's own color, so the dial visually matches
   *   its category's color swatch elsewhere in the row).
   * @param {string} options.ariaLabel - accessible name announced by
   *   screen readers (e.g. "Gaming weight").
   * @param {number} [options.size=72] - overall diameter in pixels.
   * @param {(value: number) => void} [options.onChange] - called with the
   *   new integer value whenever the USER changes it (drag or keyboard).
   *   Never called by setValue() unless you explicitly pass
   *   { notify: true } to setValue.
   * @returns {{
   *   el: HTMLElement,
   *   getValue: () => number,
   *   setValue: (v: number, opts?: { notify?: boolean }) => void,
   *   setColor: (c: string) => void,
   *   destroy: () => void,
   * }}
   */
  function createDial({ value, color, ariaLabel, size = 72, onChange }) {
    const svgNS = "http://www.w3.org/2000/svg";
    const strokeWidth = Math.max(6, Math.round(size * 0.11));
    const radius = size / 2 - strokeWidth / 2 - 2;
    const center = size / 2;

    let currentValue = clamp(Math.round(value || 0), 0, 100);

    // The outer wrapper is the focusable, keyboard- and pointer-
    // interactive element. It carries the ARIA "slider" role so screen
    // readers announce it the same way they'd announce a native <input
    // type="range"> — its current value, minimum, and maximum — even
    // though visually it's a custom-drawn circular control.
    const wrapper = document.createElement("div");
    wrapper.className = "dial";
    wrapper.style.width = size + "px";
    wrapper.style.height = size + "px";
    wrapper.setAttribute("role", "slider");
    wrapper.setAttribute("tabindex", "0");
    wrapper.setAttribute("aria-valuemin", "0");
    wrapper.setAttribute("aria-valuemax", "100");
    wrapper.setAttribute("aria-label", ariaLabel || "Weight");

    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
    svg.classList.add("dial-svg");

    // The full 270-degree track, always visible, drawn once (it never
    // changes) in a neutral color so the colored progress arc drawn on
    // top of it clearly shows "how much of the full range" is filled.
    const track = document.createElementNS(svgNS, "path");
    track.setAttribute("d", describeArc(center, center, radius, START_ANGLE, END_ANGLE));
    track.setAttribute("fill", "none");
    track.setAttribute("stroke", "var(--color-border)");
    track.setAttribute("stroke-width", String(strokeWidth));
    track.setAttribute("stroke-linecap", "round");

    // The colored progress arc, redrawn every time the value changes to
    // sweep from the zero-point up to the current value's angle.
    const progress = document.createElementNS(svgNS, "path");
    progress.setAttribute("fill", "none");
    progress.setAttribute("stroke", color || "var(--color-primary)");
    progress.setAttribute("stroke-width", String(strokeWidth));
    progress.setAttribute("stroke-linecap", "round");
    // A short, specific-property transition on the drawn path itself
    // would require animating the "d" attribute, which browsers can't
    // tween smoothly — so instead we transition the whole SVG's opacity
    // on creation only (see stagger-enter usage in options.js) and let
    // per-frame value updates redraw the arc instantly, which reads as
    // perfectly smooth during an active drag (many redraws per second)
    // without needing CSS animation on unsupported SVG path morphing.

    // Center label showing the current value as a plain number, so the
    // exact percentage is always readable at a glance without hovering
    // or dragging — this also gives sighted keyboard users the same
    // precise feedback a screen reader gets from aria-valuetext.
    const label = document.createElement("div");
    label.className = "dial-label";

    svg.appendChild(track);
    svg.appendChild(progress);
    wrapper.appendChild(svg);
    wrapper.appendChild(label);

    // Repaints the progress arc and center label to match `currentValue`,
    // and keeps the ARIA attributes in sync so assistive tech always
    // reports the true current value. Called after every change,
    // regardless of whether that change came from a user interaction or
    // a programmatic setValue() call.
    function render() {
      const angle = valueToAngle(currentValue);
      progress.setAttribute(
        "d",
        currentValue <= 0 ? "" : describeArc(center, center, radius, START_ANGLE, angle)
      );
      label.textContent = Math.round(currentValue) + "%";
      wrapper.setAttribute("aria-valuenow", String(Math.round(currentValue)));
      wrapper.setAttribute("aria-valuetext", Math.round(currentValue) + "%");
    }

    // Given a pointer event, works out the dial's own center in page
    // coordinates (getBoundingClientRect gives the element's current
    // on-screen box) and delegates to angleToValue() to turn the
    // pointer's position relative to that center into a 0-100 value.
    function valueFromPointerEvent(evt) {
      const rect = wrapper.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      return angleToValue(evt.clientX - cx, evt.clientY - cy);
    }

    // Applies a new value as the result of direct user interaction: updates
    // the visual state AND calls the caller's onChange callback, since
    // this path is only reached from pointer/keyboard handlers, never
    // from setValue()'s programmatic sibling-sync calls.
    function applyUserValue(rawValue) {
      const next = clamp(Math.round(rawValue), 0, 100);
      if (next === currentValue) return;
      currentValue = next;
      render();
      if (typeof onChange === "function") onChange(currentValue);
    }

    // Pressing down on the dial immediately jumps the value to wherever
    // the pointer landed (standard rotary-knob behavior: you don't have
    // to already be "on" the thumb to start adjusting it), then captures
    // the pointer so all subsequent move events keep reaching this
    // element even if the cursor drifts outside the small dial's bounds
    // mid-drag — without capture, a fast drag would "escape" the element
    // and stop updating.
    function onPointerDown(evt) {
      evt.preventDefault();
      wrapper.setPointerCapture(evt.pointerId);
      wrapper.focus();
      applyUserValue(valueFromPointerEvent(evt));
      wrapper.addEventListener("pointermove", onPointerMove);
      wrapper.addEventListener("pointerup", onPointerUp);
      wrapper.addEventListener("pointercancel", onPointerUp);
    }

    function onPointerMove(evt) {
      applyUserValue(valueFromPointerEvent(evt));
    }

    function onPointerUp(evt) {
      wrapper.releasePointerCapture(evt.pointerId);
      wrapper.removeEventListener("pointermove", onPointerMove);
      wrapper.removeEventListener("pointerup", onPointerUp);
      wrapper.removeEventListener("pointercancel", onPointerUp);
    }

    // Keyboard support, matching the standard ARIA "slider" pattern so
    // this control is fully usable without a mouse/touchscreen: arrow
    // keys nudge by 1, Page Up/Down jump by 10, Home/End snap to the
    // two extremes.
    function onKeyDown(evt) {
      let next = null;
      switch (evt.key) {
        case "ArrowUp":
        case "ArrowRight":
          next = currentValue + 1;
          break;
        case "ArrowDown":
        case "ArrowLeft":
          next = currentValue - 1;
          break;
        case "PageUp":
          next = currentValue + 10;
          break;
        case "PageDown":
          next = currentValue - 10;
          break;
        case "Home":
          next = 0;
          break;
        case "End":
          next = 100;
          break;
        default:
          return; // let every other key behave normally (e.g. Tab)
      }
      evt.preventDefault();
      applyUserValue(next);
    }

    wrapper.addEventListener("pointerdown", onPointerDown);
    wrapper.addEventListener("keydown", onKeyDown);

    render();

    return {
      el: wrapper,

      // Reads the dial's current value without triggering anything.
      getValue() {
        return currentValue;
      },

      // Programmatically sets the dial's value — used by options.js to
      // keep every OTHER dial in a row visually in sync after the user
      // drags just one of them. By default this does NOT call onChange
      // (silent sibling updates must never themselves trigger another
      // round of rebalancing, which would recurse); pass
      // { notify: true } on the rare occasion a caller actually wants
      // the callback to fire too.
      setValue(v, opts) {
        const next = clamp(Math.round(v), 0, 100);
        if (next === currentValue) return;
        currentValue = next;
        render();
        if (opts && opts.notify && typeof onChange === "function") {
          onChange(currentValue);
        }
      },

      // Updates the progress arc's color — used when the user changes a
      // category's color swatch, so the dial immediately matches.
      setColor(c) {
        progress.setAttribute("stroke", c || "var(--color-primary)");
      },

      // Removes all event listeners this dial registered. options.js
      // calls this before discarding a dial instance (e.g. when a
      // category row is deleted or the whole list is rebuilt), so
      // detached DOM nodes don't leave dangling pointer/keyboard
      // listeners behind.
      destroy() {
        wrapper.removeEventListener("pointerdown", onPointerDown);
        wrapper.removeEventListener("keydown", onKeyDown);
        wrapper.removeEventListener("pointermove", onPointerMove);
        wrapper.removeEventListener("pointerup", onPointerUp);
        wrapper.removeEventListener("pointercancel", onPointerUp);
      },
    };
  }

  ns.createDial = createDial;
})(globalThis);
