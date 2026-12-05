/*
 * dial.js — reusable rotary "dial" control (one job: show a 0-100 value as
 * an angle on a 270° arc, and report user drag/keyboard changes).
 *
 * Contract: `createDial({ value, color, ariaLabel, size?, onChange? })`
 * returns `{ el, getValue, setValue(v, { notify? }?), setColor, destroy }`.
 * Knows nothing about categories or rebalancing — options.js owns that and
 * syncs sibling dials via silent setValue() calls. setValue() never calls
 * onChange unless passed { notify: true }, so sibling syncs can't recurse.
 * Exposed as window.RatioUI.createDial (no bundler in this project).
 */
(function (global) {
  "use strict";
  const ns = (global.RatioUI = global.RatioUI || {});

  // 270° arc with a 90° gap at the bottom (physical-knob end-stops, so 0%
  // and 100% never overlap). SVG convention: 0° points right, clockwise.
  const START_ANGLE = 135; // bottom-left: value = 0
  const SWEEP_DEGREES = 270;
  const END_ANGLE = START_ANGLE + SWEEP_DEGREES; // bottom-right: value = 100

  function clamp(n, min, max) {
    return Math.min(max, Math.max(min, n));
  }

  // Coerces any value to an integer 0-100. Non-finite input (NaN from a
  // corrupt profile or a buggy rebalance pass) would otherwise poison the
  // dial into rendering "NaN%" with aria-valuenow="NaN"; instead fall back
  // to `fallback` (the initial default, or the last good value).
  function sanitizeValue(v, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return clamp(Math.round(n), 0, 100);
  }

  function valueToAngle(value) {
    return START_ANGLE + (clamp(value, 0, 100) / 100) * SWEEP_DEGREES;
  }

  function polarToCartesian(cx, cy, r, angleDegrees) {
    const rad = (angleDegrees * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  }

  // SVG arc path from startAngle to endAngle on the circle (cx, cy, r).
  function describeArc(cx, cy, r, startAngle, endAngle) {
    const start = polarToCartesian(cx, cy, r, startAngle);
    const end = polarToCartesian(cx, cy, r, endAngle);
    const largeArcFlag = endAngle - startAngle > 180 ? 1 : 0;
    return `M ${start.x} ${start.y} A ${r} ${r} 0 ${largeArcFlag} 1 ${end.x} ${end.y}`;
  }

  // Pointer offset (dx, dy) from the dial center → 0-100 value. Points in
  // the 90° bottom gap snap to the nearer end-stop instead of wrapping.
  function angleToValue(dx, dy) {
    let theta = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (theta < 0) theta += 360;
    let fromStart = theta - START_ANGLE;
    if (fromStart < 0) fromStart += 360;
    if (fromStart <= SWEEP_DEGREES) return (fromStart / SWEEP_DEGREES) * 100;
    const gapMidpoint = SWEEP_DEGREES + (360 - SWEEP_DEGREES) / 2;
    return fromStart < gapMidpoint ? 100 : 0;
  }

  /**
   * Creates one rotary dial control and returns a handle to it.
   *
   * @param {Object} options
   * @param {number} options.value - starting value, 0-100.
   * @param {string} options.color - CSS color for the progress arc/thumb.
   * @param {string} options.ariaLabel - accessible name (e.g. "Gaming weight").
   * @param {number} [options.size=72] - overall diameter in pixels.
   * @param {(value: number) => void} [options.onChange] - called with the
   *   new integer value whenever the USER changes it (drag or keyboard).
   * @returns {{ el: HTMLElement, getValue: () => number,
   *   setValue: (v: number, opts?: { notify?: boolean }) => void,
   *   setColor: (c: string) => void, destroy: () => void }}
   */
  function createDial({ value, color, ariaLabel, size = 72, onChange }) {
    const svgNS = "http://www.w3.org/2000/svg";
    const diameter = Number.isFinite(size) && size > 0 ? size : 72;
    const strokeWidth = Math.max(6, Math.round(diameter * 0.11));
    const radius = diameter / 2 - strokeWidth / 2 - 2;
    const center = diameter / 2;

    let currentValue = sanitizeValue(value, 0);

    // The wrapper is the focusable slider: role="slider" + aria-valuenow
    // make screen readers announce it like a native <input type="range">.
    const wrapper = document.createElement("div");
    wrapper.className = "dial";
    wrapper.style.width = diameter + "px";
    wrapper.style.height = diameter + "px";
    wrapper.setAttribute("role", "slider");
    wrapper.setAttribute("tabindex", "0");
    wrapper.setAttribute("aria-valuemin", "0");
    wrapper.setAttribute("aria-valuemax", "100");
    wrapper.setAttribute("aria-label", ariaLabel || "Weight");

    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", String(diameter));
    svg.setAttribute("height", String(diameter));
    svg.setAttribute("viewBox", `0 0 ${diameter} ${diameter}`);
    svg.classList.add("dial-svg");

    const track = document.createElementNS(svgNS, "path");
    track.setAttribute("d", describeArc(center, center, radius, START_ANGLE, END_ANGLE));
    track.setAttribute("fill", "none");
    track.setAttribute("stroke", "var(--color-border)");
    track.setAttribute("stroke-width", String(strokeWidth));
    track.setAttribute("stroke-linecap", "round");

    const progress = document.createElementNS(svgNS, "path");
    progress.setAttribute("fill", "none");
    progress.setAttribute("stroke", color || "var(--color-primary)");
    progress.setAttribute("stroke-width", String(strokeWidth));
    progress.setAttribute("stroke-linecap", "round");

    const label = document.createElement("div");
    label.className = "dial-label";

    svg.appendChild(track);
    svg.appendChild(progress);
    wrapper.appendChild(svg);
    wrapper.appendChild(label);

    function render() {
      const shown = Math.round(currentValue);
      progress.setAttribute(
        "d",
        currentValue <= 0 ? "" : describeArc(center, center, radius, START_ANGLE, valueToAngle(currentValue))
      );
      label.textContent = shown + "%";
      wrapper.setAttribute("aria-valuenow", String(shown));
      wrapper.setAttribute("aria-valuetext", shown + "%");
    }

    function valueFromPointerEvent(evt) {
      const rect = wrapper.getBoundingClientRect();
      return angleToValue(evt.clientX - (rect.left + rect.width / 2), evt.clientY - (rect.top + rect.height / 2));
    }

    // User-driven change: update visuals AND notify (never called from
    // setValue's programmatic path, so rebalancing can't recurse).
    function applyUserValue(rawValue) {
      const next = sanitizeValue(rawValue, currentValue);
      if (next === currentValue) return;
      currentValue = next;
      render();
      if (typeof onChange === "function") onChange(currentValue);
    }

    // Pointerdown jumps straight to the landing point, then captures the
    // pointer so a fast drag outside the small dial keeps updating.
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
      // hasPointerCapture guards the release: after pointerup the pointer
      // is no longer active and a bare releasePointerCapture would throw
      // NotFoundError, breaking drag-end on strict browsers.
      if (wrapper.hasPointerCapture(evt.pointerId)) wrapper.releasePointerCapture(evt.pointerId);
      wrapper.removeEventListener("pointermove", onPointerMove);
      wrapper.removeEventListener("pointerup", onPointerUp);
      wrapper.removeEventListener("pointercancel", onPointerUp);
    }

    // Standard ARIA slider keys: arrows ±1, PageUp/Down ±10, Home/End.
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
          return;
      }
      evt.preventDefault();
      applyUserValue(next);
    }

    wrapper.addEventListener("pointerdown", onPointerDown);
    wrapper.addEventListener("keydown", onKeyDown);

    render();

    return {
      el: wrapper,

      getValue() {
        return currentValue;
      },

      // Programmatic set for sibling syncs during rebalancing. Silent by
      // default (must never re-trigger onChange); garbage input keeps the
      // last good value instead of poisoning the dial with NaN.
      setValue(v, opts) {
        const next = sanitizeValue(v, currentValue);
        if (next === currentValue) return;
        currentValue = next;
        render();
        if (opts && opts.notify && typeof onChange === "function") {
          onChange(currentValue);
        }
      },

      setColor(c) {
        progress.setAttribute("stroke", c || "var(--color-primary)");
      },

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
