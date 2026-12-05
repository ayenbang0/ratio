/*
 * optionsVideoFetch.js — "Add Keywords from Video" fetcher control.
 *
 * Job: turn a pasted YouTube link into keyword rules (from the video's own
 * tags/topics) and append them as one collapsible group card.
 * Contract: fetchVideoTagsAsKeywords(videoUrl) resolves { title, keywords }
 * (deduped, capped) or throws a user-facing Error; createVideoTagFetcher
 * takes getRules/getContainer getters (not captured arrays — the block
 * list's backing array changes on profile switch) plus a makeEntry factory,
 * and returns the control's root element. Drops late results quietly if the
 * profile switched mid-fetch. Throws only user-facing Errors from the fetch.
 */
(function () {
  const ns = (globalThis.__Ratio = globalThis.__Ratio || {});
  const options = (ns.options = ns.options || {});

  // Cap on auto-generated rules per fetch — a video can list dozens of
  // tags, and adding them all would become its own clutter.
  const MAX_FETCHED_KEYWORDS = 20;

  // No API key/OAuth: every watch page embeds ytInitialPlayerResponse in
  // its HTML, and host_permissions already grants youtube.com access.
  async function fetchVideoTagsAsKeywords(videoUrl) {
    const core = globalThis.__Ratio.core;
    const videoId = core.ruleEngine.parseVideoIdFromUrl((videoUrl || "").trim());
    if (!videoId) throw new Error("That doesn't look like a YouTube video link.");

    let html;
    try {
      const res = await fetch("https://www.youtube.com/watch?v=" + encodeURIComponent(videoId), {
        signal: AbortSignal.timeout(9000),
      });
      if (!res.ok) throw new Error();
      html = await res.text();
    } catch (e) {
      throw new Error("Couldn't load that video.");
    }

    const marker = "var ytInitialPlayerResponse = ";
    const markerIdx = html.indexOf(marker);
    const jsonStr =
      markerIdx === -1 ? null : core.ruleEngine.extractBalancedJson(html, markerIdx + marker.length);
    let parsed;
    try {
      parsed = jsonStr ? JSON.parse(jsonStr) : null;
    } catch (e) {
      parsed = null;
    }
    if (!parsed) throw new Error("Couldn't read that video's info.");

    const title = (parsed.videoDetails && parsed.videoDetails.title) || "";
    const rawKeywords = (parsed.videoDetails && parsed.videoDetails.keywords) || [];
    const category =
      parsed.microformat &&
      parsed.microformat.playerMicroformatRenderer &&
      parsed.microformat.playerMicroformatRenderer.category;
    const combined = category ? [category, ...rawKeywords] : rawKeywords.slice();

    const seen = new Set();
    const result = [];
    for (const raw of combined) {
      const tag = String(raw || "").trim();
      if (!tag) continue;
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(tag);
      if (result.length >= MAX_FETCHED_KEYWORDS) break;
    }
    if (result.length === 0) throw new Error("That video has no tags to add.");
    return { title, keywords: result };
  }

  function createVideoTagFetcher({ getRules, getContainer, makeEntry }) {
    const core = globalThis.__Ratio.core;
    const wrap = document.createElement("div");
    wrap.className = "video-fetch";

    const urlInput = document.createElement("input");
    urlInput.type = "text";
    urlInput.className = "input";
    urlInput.placeholder = "YouTube video link";
    urlInput.setAttribute("aria-label", "YouTube video link");

    const fetchBtn = document.createElement("button");
    fetchBtn.type = "button";
    fetchBtn.className = "btn btn-outline";
    fetchBtn.innerHTML =
      '<svg class="icon" aria-hidden="true"><use href="#icon-plus"></use></svg> Add Keywords from Video';

    const status = document.createElement("span");
    status.className = "video-fetch-status help-text";

    fetchBtn.addEventListener("click", async () => {
      const url = urlInput.value.trim();
      if (!url) return;
      const profile = options.state.currentProfile;
      const rules = getRules();
      const container = getContainer();
      if (!rules || !container) return;

      fetchBtn.disabled = true;
      status.textContent = "Fetching…";
      try {
        const { title, keywords } = await options.fetchVideoTagsAsKeywords(url);
        // The fetch takes seconds; if the user switched profiles meanwhile,
        // drop the result quietly instead of writing into a stale profile.
        if (
          options.state.currentProfile !== profile ||
          getRules() !== rules ||
          getContainer() !== container ||
          !container.isConnected
        ) {
          status.textContent = "";
          return;
        }
        const existing = new Set(
          rules.filter((r) => r.type === "keyword").map((r) => (r.value || "").trim().toLowerCase())
        );
        const groupId = core.model.generateId();
        const newRules = [];
        for (const tag of keywords) {
          if (existing.has(tag.toLowerCase())) continue;
          existing.add(tag.toLowerCase());
          const rule = makeEntry("keyword", tag, { id: groupId, label: title });
          rules.push(rule);
          newRules.push(rule);
        }
        if (newRules.length > 0) {
          options.appendRuleGroup(container, groupId, title, newRules, rules);
          urlInput.value = "";
        }
        status.textContent =
          newRules.length > 0
            ? `Added ${newRules.length} keyword${newRules.length === 1 ? "" : "s"}.`
            : "No new keywords.";
      } catch (e) {
        status.textContent = e.message || "Something went wrong.";
      } finally {
        fetchBtn.disabled = false;
      }
    });

    wrap.appendChild(urlInput);
    wrap.appendChild(fetchBtn);
    wrap.appendChild(status);
    return wrap;
  }

  options.MAX_FETCHED_KEYWORDS = MAX_FETCHED_KEYWORDS;
  options.fetchVideoTagsAsKeywords = fetchVideoTagsAsKeywords;
  options.createVideoTagFetcher = createVideoTagFetcher;
})();
