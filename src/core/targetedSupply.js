/**
 * targetedSupply.js — guaranteed-fill via YouTube search scraping.
 *
 * The scroll/reload pipeline in supply.js only re-rolls YouTube's own feed.
 * When a dial bucket is starved, this module fetches /results?search_query=
 * for that bucket's keywords, parses videoRenderer candidates, classifies
 * them locally, and returns ones matching the deficit buckets so the caller
 * can pool.addCandidates + inject placeholder cards.
 *
 * No API key. Same-origin fetch from content-script context (host_permissions
 * already cover youtube.com). Rate-limited, best-effort: markup changes or
 * consent walls yield empty results rather than throwing.
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  const MAX_QUERIES_PER_DEFICIT = 3;
  const MAX_RESULTS_PER_QUERY = 8;
  const FETCH_TIMEOUT_MS = 9000;

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async function fetchWithTimeout(url) {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS) : null;
    try {
      const res = await fetch(url, ctrl ? { signal: ctrl.signal, credentials: "include" } : undefined);
      if (!res.ok) throw new Error("fetch failed: " + res.status);
      return await res.text();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function extractYtInitialData(html) {
    const markers = ["var ytInitialData = ", "window[\"ytInitialData\"] = ", "ytInitialData = "];
    for (const marker of markers) {
      const idx = html.indexOf(marker);
      if (idx === -1) continue;
      try {
        const jsonStr = core.ruleEngine.extractBalancedJson(html, idx + marker.length);
        if (!jsonStr) continue;
        return JSON.parse(jsonStr);
      } catch (e) {
        continue;
      }
    }
    return null;
  }

  function collectVideoRenderers(node, out, depth) {
    if (!node || typeof node !== "object" || depth > 12 || out.length >= 40) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        collectVideoRenderers(item, out, depth + 1);
        if (out.length >= 40) return;
      }
      return;
    }
    if (node.videoRenderer) {
      out.push(node.videoRenderer);
      if (out.length >= 40) return;
    }
    // Shorts / reel renderers sometimes carry videoId differently; harvest those too.
    if (node.reelItemRenderer && node.reelItemRenderer.videoId) {
      out.push({
        videoId: node.reelItemRenderer.videoId,
        title: node.reelItemRenderer.headline || node.reelItemRenderer.title,
        ownerText: node.reelItemRenderer.ownerText,
        shortBylineText: node.reelItemRenderer.shortBylineText,
      });
    }
    for (const key of Object.keys(node)) {
      if (key === "videoRenderer" || key === "reelItemRenderer") continue;
      collectVideoRenderers(node[key], out, depth + 1);
      if (out.length >= 40) return;
    }
  }

  function textOf(runsOrText) {
    if (!runsOrText) return "";
    if (typeof runsOrText === "string") return runsOrText;
    if (runsOrText.simpleText) return runsOrText.simpleText;
    if (Array.isArray(runsOrText.runs)) return runsOrText.runs.map((r) => r.text || "").join("");
    return "";
  }

  function rendererToCandidate(vr) {
    try {
      const videoId = vr.videoId;
      if (!videoId) return null;
      const title = textOf(vr.title) || "";
      const channelName = textOf(vr.ownerText) || textOf(vr.shortBylineText) || textOf(vr.longBylineText) || "";
      let channelId = null;
      try {
        const nav =
          (vr.ownerText && vr.ownerText.runs && vr.ownerText.runs[0] && vr.ownerText.runs[0].navigationEndpoint) ||
          (vr.shortBylineText && vr.shortBylineText.runs && vr.shortBylineText.runs[0] && vr.shortBylineText.runs[0].navigationEndpoint);
        const browse = nav && (nav.browseEndpoint || (nav.commandMetadata && nav.commandMetadata.webCommandMetadata));
        if (browse && browse.browseId && String(browse.browseId).startsWith("UC")) channelId = browse.browseId;
      } catch (e) {}
      let description = "";
      try {
        description =
          textOf(vr.descriptionSnippet) ||
          (Array.isArray(vr.detailedMetadataSnippets) ? vr.detailedMetadataSnippets.map((s) => textOf(s.snippetText)).join(" ") : "");
      } catch (e) {}
      return {
        videoId,
        title,
        description,
        channelName,
        channelId,
        url: "https://www.youtube.com/watch?v=" + videoId,
        durationSeconds: null,
      };
    } catch (e) {
      return null;
    }
  }

  function queriesForDeficit(profile, deficitStatus) {
    const queries = [];
    const categories = (profile && profile.categories) || [];
    for (const bucketId of Object.keys(deficitStatus || {})) {
      if (bucketId === "other") continue;
      const cat = categories.find((c) => c.id === bucketId);
      if (!cat) continue;
      const keywords = (cat.rules || [])
        .filter((r) => r && r.type === "keyword" && r.value && String(r.value).trim())
        .map((r) => String(r.value).trim())
        .slice(0, MAX_QUERIES_PER_DEFICIT);
      for (const kw of keywords) {
        queries.push({ bucketId, query: kw });
        if (queries.length >= MAX_QUERIES_PER_DEFICIT * 2) break;
      }
      if (!keywords.length) {
        // Channel-name-only category: search the channel name itself.
        const names = (cat.rules || [])
          .filter((r) => r && r.type === "channelName" && r.value)
          .map((r) => String(r.value).trim())
          .slice(0, 1);
        for (const n of names) queries.push({ bucketId, query: n });
      }
    }
    return queries.slice(0, MAX_QUERIES_PER_DEFICIT * 2);
  }

  async function fetchTargetedCandidates(profile, deficitStatus, pool, surface) {
    const out = [];
    if (!deficitStatus || !Object.keys(deficitStatus).length) return out;
    if (!profile) return out;
    const queries = queriesForDeficit(profile, deficitStatus);
    const seenIds = new Set();
    try {
      const existing = pool && surface ? pool.getPool(surface).map((c) => c.videoId) : [];
      for (const id of existing) seenIds.add(id);
    } catch (e) {}
    for (const { bucketId, query } of queries) {
      try {
        const html = await fetchWithTimeout(
          "https://www.youtube.com/results?search_query=" + encodeURIComponent(query)
        );
        const data = extractYtInitialData(html);
        if (!data) continue;
        const renderers = [];
        collectVideoRenderers(data, renderers, 0);
        let added = 0;
        for (const vr of renderers) {
          const cand = rendererToCandidate(vr);
          if (!cand || seenIds.has(cand.videoId)) continue;
          // Only keep candidates that actually classify into the starved bucket
          // (or other when other is starved) — never inject off-target videos.
          try {
            const cls = core.ruleEngine.classify(cand, profile);
            const matches =
              (cls.bucket === "category" && cls.categoryId === bucketId) ||
              (bucketId === "other" && cls.bucket === "other");
            if (!matches) continue;
          } catch (e) {
            continue;
          }
          // Never inject blocked videos.
          try {
            if (core.ruleEngine.isBlocked(cand, profile)) continue;
          } catch (e) {}
          seenIds.add(cand.videoId);
          out.push(cand);
          added++;
          if (added >= MAX_RESULTS_PER_QUERY) break;
        }
      } catch (e) {
        continue;
      }
      await sleep(400);
      if (out.length >= 12) break;
    }
    return out;
  }

  core.targetedSupply = {
    fetchTargetedCandidates,
    queriesForDeficit,
  };
})(globalThis);

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.__Ratio;
}
