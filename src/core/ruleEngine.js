/**
 * ruleEngine.js — decides what to do with one scraped video ("candidate"):
 * blocked, one of the user's categories, or "other". One job: compare
 * candidates against the user's rules. No DOM, no storage. Ratio only
 * ever removes content (block list + weights); there is no allow/pin list.
 *
 * Shapes (see model.js): candidate `{videoId,title,description,
 * channelName,...}`; Rule `{type: "keyword"|"channelName", value}`.
 * Preconditions: classify/isBlocked take a candidate object and a profile
 * object with `blockList`/`categories` arrays (missing arrays are treated
 * as empty; a null profile is a caller bug and throws). Postconditions:
 * matchesRule/isBlocked return booleans (never throw); classify returns
 * `{bucket:"blocked"}`, `{bucket:"category",categoryId}`, or
 * `{bucket:"other"}`. parseVideoIdFromUrl returns an id string or null
 * (never throws). extractBalancedJson returns the balanced substring or
 * null (never throws).
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  // Pulls the video id out of watch (?v=), /shorts/|/live/|/embed/, and
  // youtu.be URLs, including relative paths (parsed against a base).
  function parseVideoIdFromUrl(url) {
    if (!url) return null;
    let u;
    try {
      u = new URL(url, "https://www.youtube.com");
    } catch (e) {
      return null; // Not a parseable URL: no id to find.
    }
    const vParam = u.searchParams.get("v");
    if (vParam) return vParam;
    const pathMatch = u.pathname.match(/\/(?:shorts|live|embed)\/([^/?#]+)/);
    if (pathMatch) return pathMatch[1];
    if (u.hostname === "youtu.be" || u.hostname.endsWith(".youtu.be")) {
      const seg = u.pathname.replace(/^\/+/, "").split("/")[0];
      if (seg) return seg;
    }
    return null;
  }

  // Shared needle for both matchable rule types: trimmed, lowercase;
  // empty/whitespace matches nothing (else every video would match).
  // If this fails: blank rules either hide the whole feed or never match.
  function needleOf(value) {
    const needle = String(value || "").trim().toLowerCase();
    return needle || null;
  }

  // Single place where rule types differ. Unknown types never match.
  function matchesRule(candidate, rule) {
    if (!rule || !candidate) return false;
    if (rule.type === "keyword") {
      const needle = needleOf(rule.value);
      if (!needle) return false;
      const haystack = `${candidate.title || ""} ${candidate.description || ""}`.toLowerCase();
      return haystack.includes(needle);
    }
    if (rule.type === "channelName") {
      const needle = needleOf(rule.value);
      if (!needle) return false;
      return (candidate.channelName || "").toLowerCase().includes(needle);
    }
    return false;
  }

  // Any block-list entry matching hides the video entirely.
  function isBlocked(candidate, profile) {
    return (profile.blockList || []).some((entry) => matchesRule(candidate, entry));
  }
  // Block beats everything; first matching category wins (order matters);
  // the rest falls into "other".
  function classify(candidate, profile) {
    if (isBlocked(candidate, profile)) {
      return { bucket: "blocked" };
    }
    for (const category of profile.categories || []) {
      if ((category.rules || []).some((rule) => matchesRule(candidate, rule))) {
        return { bucket: "category", categoryId: category.id };
      }
    }
    return { bucket: "other" };
  }

  // Scans from text[startIdx] to its matching "}", counting brace depth
  // and skipping quoted strings with escapes, so braces inside
  // titles/descriptions don't fool it. Used to lift YouTube's embedded
  // JSON out of page HTML. startIdx should point at (or just before) the
  // opening "{"; the scan tolerates leading whitespace/other chars.
  function extractBalancedJson(text, startIdx) {
    if (typeof text !== "string" || !(startIdx >= 0)) return null;
    let depth = 0;
    let inString = false;
    let escapeNext = false;
    for (let i = startIdx; i < text.length; i++) {
      const ch = text[i];
      if (escapeNext) {
        escapeNext = false;
        continue;
      }
      if (ch === "\\") {
        escapeNext = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) return text.slice(startIdx, i + 1);
      }
    }
    return null;
  }

  core.ruleEngine = {
    parseVideoIdFromUrl,
    matchesRule,
    isBlocked,
    classify,
    extractBalancedJson,
  };
})(globalThis);

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.__Ratio;
}
