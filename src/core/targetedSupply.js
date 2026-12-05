/**
 * targetedSupply.js — guaranteed-fill via YouTube search scraping. ONE job:
 * turn starved dial buckets into keyword searches whose results classify
 * back into those buckets. No API key; same-origin fetch from the
 * content-script context. Best-effort: markup changes or consent walls
 * yield empty results, never throws.
 * Contract: fetchTargetedCandidates always resolves to an array of
 * Candidates (possibly empty); queriesForDeficit returns [{bucketId, query}].
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  const MAX_QUERIES_PER_DEFICIT = 3;
  const MAX_RESULTS_PER_QUERY = 8;
  const MAX_TOTAL_RESULTS = 12;
  const FETCH_TIMEOUT_MS = 9000;
  const BETWEEN_QUERY_DELAY_MS = 400;
  const RENDERER_WALK_MAX_DEPTH = 12;
  const RENDERER_WALK_MAX_NODES = 40;

  /**
   * @typedef {Object} TargetedQuery
   * @property {string} bucketId Category id owed videos.
   * @property {string} query Keyword sent to /results.
   */

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // fetch aborts after FETCH_TIMEOUT_MS so one hung search cannot stall the
  // feed. Non-OK statuses (consent wall, throttling) reject and the caller
  // skips that query.
  async function fetchWithTimeout(url) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS) : null;
    try {
      const res = await fetch(url, ctrl ? { signal: ctrl.signal, credentials: 'include' } : undefined);
      if (!res.ok) throw new Error('fetch failed: ' + res.status);
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  }

  function extractYtInitialData(html) {
    if (typeof html !== 'string' || !html) return null;
    const markers = ['var ytInitialData = ', 'window["ytInitialData"] = ', 'ytInitialData = '];
    for (const marker of markers) {
      const idx = html.indexOf(marker);
      if (idx === -1) continue;
      // Only JSON.parse can fail here (truncated markup); try the next marker.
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

  // Depth- and count-bounded walk: search pages are huge, we only need the
  // first few video renderers. Shorts/reel renderers carry videoId under
  // different keys, so harvest those too.
  function collectVideoRenderers(node, out, depth) {
    if (!node || typeof node !== 'object' || depth > RENDERER_WALK_MAX_DEPTH) return;
    if (out.length >= RENDERER_WALK_MAX_NODES) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        collectVideoRenderers(item, out, depth + 1);
        if (out.length >= RENDERER_WALK_MAX_NODES) return;
      }
      return;
    }
    if (node.videoRenderer) {
      out.push(node.videoRenderer);
      if (out.length >= RENDERER_WALK_MAX_NODES) return;
    } else if (node.reelItemRenderer && node.reelItemRenderer.videoId) {
      out.push({
        videoId: node.reelItemRenderer.videoId,
        title: node.reelItemRenderer.headline || node.reelItemRenderer.title,
        ownerText: node.reelItemRenderer.ownerText,
        shortBylineText: node.reelItemRenderer.shortBylineText,
      });
      if (out.length >= RENDERER_WALK_MAX_NODES) return;
    }
    for (const key of Object.keys(node)) {
      if (key === 'videoRenderer' || key === 'reelItemRenderer') continue;
      collectVideoRenderers(node[key], out, depth + 1);
      if (out.length >= RENDERER_WALK_MAX_NODES) return;
    }
  }

  function textOf(runsOrText) {
    if (!runsOrText) return '';
    if (typeof runsOrText === 'string') return runsOrText;
    if (runsOrText.simpleText) return runsOrText.simpleText;
    if (Array.isArray(runsOrText.runs)) return runsOrText.runs.map((r) => (r && r.text) || '').join('');
    return '';
  }

  function channelIdOfRenderer(vr) {
    const runs = (vr.ownerText && vr.ownerText.runs) || (vr.shortBylineText && vr.shortBylineText.runs) || null;
    const nav = runs && runs[0] && runs[0].navigationEndpoint;
    const browse = nav && (nav.browseEndpoint || (nav.commandMetadata && nav.commandMetadata.webCommandMetadata));
    const id = browse && browse.browseId;
    return typeof id === 'string' && id.startsWith('UC') ? id : null;
  }

  // Total: unknown renderer shapes yield null, never throw.
  function rendererToCandidate(vr) {
    if (!vr || typeof vr !== 'object' || !vr.videoId) return null;
    const description =
      textOf(vr.descriptionSnippet) ||
      (Array.isArray(vr.detailedMetadataSnippets)
        ? vr.detailedMetadataSnippets.map((s) => textOf(s && s.snippetText)).join(' ')
        : '');
    return {
      videoId: vr.videoId,
      title: textOf(vr.title) || '',
      description,
      channelName: textOf(vr.ownerText) || textOf(vr.shortBylineText) || textOf(vr.longBylineText) || '',
      channelId: channelIdOfRenderer(vr),
      url: 'https://www.youtube.com/watch?v=' + vr.videoId,
      durationSeconds: null,
    };
  }

  function keywordsOf(category) {
    return (category.rules || [])
      .filter((r) => r && r.type === 'keyword' && r.value && String(r.value).trim())
      .map((r) => String(r.value).trim())
      .slice(0, MAX_QUERIES_PER_DEFICIT);
  }

  function channelNamesOf(category) {
    return (category.rules || [])
      .filter((r) => r && r.type === 'channelName' && r.value)
      .map((r) => String(r.value).trim())
      .filter(Boolean)
      .slice(0, 1);
  }

  const MAX_TOTAL_QUERIES = MAX_QUERIES_PER_DEFICIT * 2;

  // Contract: returns at most MAX_TOTAL_QUERIES queries across ALL buckets,
  // in deficitStatus key order; earlier buckets win the cap.
  function queriesForDeficit(profile, deficitStatus) {
    const queries = [];
    const categories = (profile && profile.categories) || [];
    for (const bucketId of Object.keys(deficitStatus || {})) {
      if (queries.length >= MAX_TOTAL_QUERIES) break;
      if (bucketId === 'other') continue;
      const cat = categories.find((c) => c.id === bucketId);
      if (!cat) continue;
      let terms = keywordsOf(cat);
      // Channel-name-only category: search the channel name itself.
      if (!terms.length) terms = channelNamesOf(cat);
      for (const query of terms) {
        if (queries.length >= MAX_TOTAL_QUERIES) break;
        queries.push({ bucketId, query });
      }
    }
    return queries;
  }

  function searchUrl(query) {
    return 'https://www.youtube.com/results?search_query=' + encodeURIComponent(query);
  }

  async function candidatesForQuery(query, bucketId, profile, seenIds) {
    const html = await fetchWithTimeout(searchUrl(query));
    const data = extractYtInitialData(html);
    if (!data) return [];
    const renderers = [];
    collectVideoRenderers(data, renderers, 0);
    const found = [];
    for (const vr of renderers) {
      const cand = rendererToCandidate(vr);
      if (!cand || seenIds.has(cand.videoId)) continue;
      // Only keep candidates that classify into the starved bucket —
      // never inject off-target videos. Blocked ones are never injected.
      const cls = core.ruleEngine.classify(cand, profile);
      if (cls.bucket !== 'category' || cls.categoryId !== bucketId) continue;
      if (core.ruleEngine.isBlocked(cand, profile)) continue;
      seenIds.add(cand.videoId);
      found.push(cand);
      if (found.length >= MAX_RESULTS_PER_QUERY) break;
    }
    return found;
  }

  async function fetchTargetedCandidates(profile, deficitStatus, pool, surface) {
    const out = [];
    if (!deficitStatus || !Object.keys(deficitStatus).length) return out;
    if (!profile) return out;
    const queries = queriesForDeficit(profile, deficitStatus);
    const seenIds = new Set();
    const existing = pool && surface && typeof pool.getPool === 'function' ? pool.getPool(surface) : [];
    for (const c of Array.isArray(existing) ? existing : []) {
      if (c && c.videoId != null) seenIds.add(c.videoId);
    }
    for (let i = 0; i < queries.length; i++) {
      const { bucketId, query } = queries[i];
      try {
        for (const cand of await candidatesForQuery(query, bucketId, profile, seenIds)) {
          out.push(cand);
        }
      } catch (e) {
        // One bad query (network, markup change, consent wall): skip it.
        continue;
      }
      if (out.length >= MAX_TOTAL_RESULTS) break;
      if (i < queries.length - 1) await sleep(BETWEEN_QUERY_DELAY_MS);
    }
    return out;
  }

  core.targetedSupply = {
    fetchTargetedCandidates,
    queriesForDeficit,
  };
})(globalThis);

if (typeof module !== 'undefined' && module.exports) {
  module.exports = globalThis.__Ratio;
}
