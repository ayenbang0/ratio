/*
 * ruleEngine.js — the "decision maker" file.
 *
 * What this file is for: once the extension has scraped basic info about a
 * video off the page (its title, description, channel name, channel ID,
 * video ID — a "candidate" object), this file decides what to *do* with
 * that video: should it be hidden entirely (blocked), or does it belong to
 * one of the user's custom categories? Every one of those decisions boils
 * down to comparing the candidate against a list of "rules" the user
 * configured (in the options page) — this file is the shared logic that
 * does that comparing, so the rest of the extension doesn't have to
 * duplicate it. There is deliberately no "allow-list"/pin concept here —
 * Ratio only ever removes unwanted content; clicking through to
 * any specific video always still works unless it's actually blocked (see
 * content-entry.js's watch-page block enforcement, which also uses
 * `isBlocked` below).
 *
 * Like the other core files, everything here attaches to the shared
 * `globalThis.__Ratio.core.ruleEngine` namespace object so plain
 * <script>-tag files can call these functions without any import system.
 */
(function (global) {
  // Grab (or create) the shared `__Ratio` namespace, and the `core`
  // sub-namespace where all business-logic modules attach themselves.
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  // parseVideoIdFromUrl(url): given any URL that might point at a YouTube
  // video (a full watch URL, a Shorts URL, or a shortened youtu.be link),
  // pulls out just the video's unique ID string. Two callers rely on this:
  // the YouTube adapter (src/platforms/youtube/adapter.js) uses it to turn
  // a scraped card's link into the candidate's bare `videoId`, and
  // options.js's "fetch tags from a video link" feature uses it to turn a
  // pasted video URL into an ID it can request that video's page for.
  // Parameters: `url` — a string URL, or a falsy value (like empty string,
  // null, undefined).
  // Returns: the extracted video ID string if one could be found, otherwise
  // `null`.
  function parseVideoIdFromUrl(url) {
    // No URL at all — nothing to parse.
    if (!url) return null;
    let u;
    try {
      // `new URL(url, base)` parses `url` into its pieces (host, path,
      // query string, etc.). The second argument is a "base" URL used only
      // when `url` is a relative path (e.g. just "/watch?v=abc") rather than
      // a full address, so relative YouTube paths still parse successfully.
      u = new URL(url, "https://www.youtube.com");
    } catch (e) {
      // If the string isn't a valid URL at all, there's no video ID to find.
      return null;
    }
    // Standard watch URLs look like "https://www.youtube.com/watch?v=abc123"
    // — the video ID is the "v" query-string parameter.
    const vParam = u.searchParams.get("v");
    if (vParam) return vParam;
    // Shorts URLs look like "https://www.youtube.com/shorts/abc123" — the ID
    // is a path segment right after "/shorts/", so a regular expression
    // captures whatever comes after it up to the next "/", "?", or "#".
    const pathMatch = u.pathname.match(/\/(?:shorts|live|embed)\/([^/?#]+)/);
    if (pathMatch) return pathMatch[1];
    // Shortened links look like "https://youtu.be/abc123" — the whole path
    // (minus the leading slash(es)) up to the next "/" is the video ID.
    // This also matches subdomains of youtu.be, just in case.
    if (u.hostname === "youtu.be" || u.hostname.endsWith(".youtu.be")) {
      const seg = u.pathname.replace(/^\/+/, "").split("/")[0];
      if (seg) return seg;
    }
    // None of the known YouTube URL shapes matched — give up.
    return null;
  }

  // matchesRule(candidate, rule): checks whether one scraped video
  // ("candidate") satisfies one rule the user configured. This is the
  // single place where the different rule *types* (keyword or channel
  // name) are each compared differently. Rule types are deliberately kept
  // to just these two: a plain keyword lets you match anything about a
  // video's title/description, and channel name lets you target a whole
  // creator — anything more specific than that (an exact channel id, or a
  // single exact video) is handled by the "fetch tags from a video link"
  // generator in options.js instead, which turns a pasted video link into
  // a batch of ordinary keyword rules rather than needing its own
  // permanent matching strategy here.
  // Parameters: `candidate` — the scraped video info object (with fields
  // like `title`, `description`, `channelName`); `rule` — a
  // `{ type, value }` object (see model.js's `createRule`) describing
  // what to match against.
  // Returns: `true` if the candidate matches the rule, `false` otherwise
  // (including when either argument is missing).
  function matchesRule(candidate, rule) {
    if (!rule || !candidate) return false;
    switch (rule.type) {
      case "keyword": {
        // Combine the title and description into one lowercase string and
        // check whether the rule's keyword appears anywhere inside it.
        // An empty/whitespace keyword would match every video; treat it
        // as "no rule".
        const needle = String(rule.value || "").trim().toLowerCase();
        if (!needle) return false;
        const haystack = `${candidate.title || ""} ${candidate.description || ""}`.toLowerCase();
        return haystack.includes(needle);
      }
      case "channelName": {
        // Case-insensitive "does the channel name contain this text" check.
        const needle = String(rule.value || "").trim().toLowerCase();
        if (!needle) return false;
        const haystack = (candidate.channelName || "").toLowerCase();
        return haystack.includes(needle);
      }
      default:
        // Unknown/unsupported rule type — treat as "does not match" rather
        // than throwing an error.
        return false;
    }
  }

  // isBlocked(candidate, profile): checks whether a candidate video matches
  // any entry in the given profile's block list, meaning it should be
  // hidden from the user entirely.
  // Parameters: `candidate` — the scraped video info object; `profile` —
  // the active profile object, which has a `blockList` array of entries.
  // Returns: `true` if any block-list entry matches the candidate, `false`
  // otherwise.
  function isBlocked(candidate, profile) {
    return (profile.blockList || []).some((entry) => matchesRule(candidate, entry));
  }

  // classify(candidate, profile): the main decision function — figures out
  // which "bucket" a candidate video falls into for the given profile:
  // blocked, a specific category, or "other" (matches no category).
  // Parameters: `candidate` — the scraped video info object; `profile` —
  // the active profile, containing `blockList` and `categories`.
  // Returns: an object describing the result — either `{ bucket: "blocked"
  // }`, `{ bucket: "category", categoryId: <id of the matched category> }`,
  // or `{ bucket: "other" }` if nothing matched.
  function classify(candidate, profile) {
    // Blocking takes priority over categorization.
    if (isBlocked(candidate, profile)) {
      return { bucket: "blocked" };
    }
    const categories = profile.categories || [];
    // Walk the categories in order and use the first one whose rules match.
    // Category order therefore matters: earlier categories "win" ties.
    for (let i = 0; i < categories.length; i++) {
      const category = categories[i];
      const rules = category.rules || [];
      if (rules.some((rule) => matchesRule(candidate, rule))) {
        return { bucket: "category", categoryId: category.id };
      }
    }
    // Matched no block rule and no category rule — falls into the
    // "everything else" bucket.
    return { bucket: "other" };
  }

  // extractBalancedJson(text, startIdx): scans `text` starting at
  // `startIdx` (which must point at an opening `{`) and returns the
  // substring up to and including the matching closing `}` — i.e. one
  // complete, balanced JSON object, regardless of how many nested `{}`
  // pairs it contains. Shared by two callers that both need to pull a
  // JSON blob (YouTube's own embedded `ytInitialPlayerResponse` object)
  // out of raw page text/HTML: options.js's "fetch tags from a video
  // link" feature (reads a fetched page's HTML) and content-entry.js's
  // watch-page block enforcement (reads the current page's own <script>
  // tag). A plain `indexOf('};')` would be fooled by a `}` or `;`
  // appearing inside one of the video's own string fields (e.g. its
  // title or description); tracking brace depth and skipping over quoted
  // strings (including escaped quotes) is what makes this reliable
  // regardless of what the video's own text contains.
  // Parameters: `text` — the full string to scan; `startIdx` — the index
  // of the opening `{` to start balancing from.
  // Returns: the balanced JSON substring, or `null` if the braces never
  // balance out before the string ends.
  function extractBalancedJson(text, startIdx) {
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

  // The final `core.ruleEngine` object collects every function above so
  // other scripts can call e.g. `__Ratio.core.ruleEngine.classify(...)`.
  core.ruleEngine = {
    parseVideoIdFromUrl,
    matchesRule,
    isBlocked,
    classify,
    extractBalancedJson,
  };
})(globalThis);
