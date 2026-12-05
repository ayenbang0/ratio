// One job: enforce watch-page blocks with a full-screen overlay.
// Contract: `enforceBlockOnWatchPage()` pauses video and shows/removes the
// `#ratio-blocked-overlay` for the video named in the URL; no-ops when
// paused, when no profile/settings is loaded, or when the video is not
// blocked. Session key `ratio-pending-history-removals` queues blocked ids
// for the history sweep. Overlay id, text, styles, and the
// `ratio-close-blocked-tab` message are user-visible and must not change.
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const content = (ns.content = ns.content || {});

  function cores() {
    return ns.core || {};
  }

  function ctx() {
    return { state: content.state, dom: content.dom, ruleEngine: cores().ruleEngine };
  }

  // Preconditions: none. Postconditions: metadata of the video named in
  // the URL, or null when the page is not a watch page with a readable
  // video. Reads the trusted script payload only when its videoId matches
  // the URL (in-page navigation leaves stale payloads behind), else falls
  // back to the rendered watch metadata.
  function extractCurrentVideoInfo() {
    const { ruleEngine, dom } = ctx();
    let parsed = null;
    try {
      const markers = ['var ytInitialPlayerResponse = ', 'var ytInitialData = '];
      for (const script of document.scripts) {
        const text = script.textContent || '';
        for (const marker of markers) {
          const idx = text.indexOf(marker);
          if (idx === -1) continue;
          const jsonStr = ruleEngine.extractBalancedJson(text, idx + marker.length);
          if (!jsonStr) continue;
          try {
            parsed = JSON.parse(jsonStr);
          } catch (_e) {
            parsed = null; // Page-truncated payload: try the next marker.
          }
          if (parsed) break;
        }
        if (parsed) break;
      }
    } catch (_e) {
      parsed = null; // Hostile DOM: fall through to rendered metadata.
    }
    let urlVid = null;
    try {
      urlVid = ruleEngine.parseVideoIdFromUrl(location.href);
    } catch (_e) {
      urlVid = null;
    }
    const matchesUrl = (pr) =>
      !!(pr && pr.videoDetails && pr.videoDetails.videoId && (!urlVid || pr.videoDetails.videoId === urlVid));
    const source = matchesUrl(parsed) ? parsed : null;
    if (source) {
      return {
        videoId: source.videoDetails.videoId,
        title: source.videoDetails.title || '',
        description: source.videoDetails.shortDescription || '',
        channelName: source.videoDetails.author || '',
        channelId: source.videoDetails.channelId || null,
      };
    }
    if (urlVid) {
      const text = (sel) => {
        const el = dom.queryOne(document, sel);
        return el && el.textContent ? el.textContent.trim() : '';
      };
      const title =
        text('ytd-watch-metadata h1') || (document.title || '').replace(/ - YouTube$/, '');
      const channelName =
        text('ytd-watch-metadata #owner ytd-channel-name a') ||
        text('ytd-watch-metadata #owner ytd-channel-name');
      const description =
        text('ytd-watch-metadata #description-inner') || text('ytd-watch-metadata #description');
      return { videoId: urlVid, title, description, channelName, channelId: null };
    }
    return null;
  }

  // Preconditions: info has a videoId. Postconditions: a `#ratio-blocked-overlay`
  // exists for that video (created unless already present); video paused.
  function showBlockedOverlay(info, opts) {
    opts = opts || {};
    for (const v of document.querySelectorAll('video')) {
      try {
        v.pause();
      } catch (_e) {
        /* Already detached: nothing to pause. */
      }
    }
    if (document.getElementById('ratio-blocked-overlay')) return;
    const overlay = document.createElement('div');
    overlay.id = 'ratio-blocked-overlay';
    overlay.setAttribute('data-video-id', info.videoId || '');
    overlay.style.cssText =
      'position:fixed;inset:0;z-index:2147483647;background:#0f0f0f;color:#fff;' +
      'display:flex;flex-direction:column;align-items:center;justify-content:center;' +
      'gap:12px;padding:32px;text-align:center;font-family:Roboto,Arial,sans-serif;';
    const heading = document.createElement('strong');
    heading.style.cssText = 'font-size:20px;';
    heading.textContent = 'Blocked by Ratio';
    const message = document.createElement('p');
    message.style.cssText = 'max-width:480px;font-size:14px;color:#aaa;margin:0;';
    message.textContent =
      (info.title ? `"${info.title}"` : 'This video') + ' matches something on your block list.';
    overlay.appendChild(heading);
    overlay.appendChild(message);

    if (opts.trainingNote) {
      const note = document.createElement('p');
      note.style.cssText = 'max-width:480px;font-size:12px;color:#888;margin:0;';
      note.textContent = opts.trainingNote;
      overlay.appendChild(note);
    }

    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;margin-top:8px;';
    const closeBtn = document.createElement('button');
    closeBtn.textContent = opts.autoClose ? 'Closing this tab…' : 'Close this tab';
    closeBtn.style.cssText =
      'padding:10px 16px;border-radius:8px;border:1px solid #555;background:#222;color:#fff;cursor:pointer;';
    closeBtn.addEventListener('click', () => {
      try {
        chrome.runtime.sendMessage({ type: 'ratio-close-blocked-tab' });
      } catch (_e) {
        /* Extension context invalidated: the tab cannot be closed. */
      }
    });
    const stayBtn = document.createElement('button');
    stayBtn.textContent = 'Stay (leave paused)';
    stayBtn.style.cssText =
      'padding:10px 16px;border-radius:8px;border:1px solid #555;background:transparent;color:#fff;cursor:pointer;';
    stayBtn.addEventListener('click', () => {
      try {
        overlay.remove();
      } catch (_e) {
        /* Already removed: nothing to do. */
      }
    });
    row.appendChild(closeBtn);
    if (!opts.autoClose) row.appendChild(stayBtn);
    overlay.appendChild(row);
    document.documentElement.appendChild(overlay);
  }

  // Preconditions: none. Postconditions: overlay reflects the current URL's
  // video (stale overlays from SPA navigation removed); blocked ids queued
  // in sessionStorage only with the remove-from-history opt-in.
  function enforceBlockOnWatchPage() {
    const { state, dom, ruleEngine } = ctx();
    const settings = state.settings;
    const profile = state.profile;
    if (!profile || !settings || settings.paused) return;
    const info = extractCurrentVideoInfo();
    const existing = document.getElementById('ratio-blocked-overlay');
    if (existing) {
      if (info && existing.getAttribute('data-video-id') === info.videoId) return;
      try {
        existing.remove();
      } catch (_e) {
        /* Already removed: continue to evaluate the new video. */
      }
    }
    if (!info) return;
    if (!ruleEngine.isBlocked(info, profile)) return;
    const train = (settings && settings.trainSignals) || {};
    let trainingNote = '';
    if (train.enabled && train.removeFromHistory) {
      trainingNote = 'It will be queued for removal from your watch history.';
      try {
        const list = JSON.parse(dom.safeSessionGet('ratio-pending-history-removals', '[]') || '[]');
        if (!list.includes(info.videoId)) {
          list.push(info.videoId);
          dom.safeSessionSet('ratio-pending-history-removals', JSON.stringify(list.slice(-50)));
        }
      } catch (_e) {
        /* Corrupt queue: keep the old value, queue nothing this time. */
      }
    } else if (train.enabled) {
      trainingNote = 'Training signals are on for feed cards.';
    }
    showBlockedOverlay(info, {
      autoClose: !!(settings && settings.autoCloseBlockedTabs),
      trainingNote,
    });
    if (settings && settings.autoCloseBlockedTabs) {
      try {
        chrome.runtime.sendMessage({ type: 'ratio-close-blocked-tab' });
      } catch (_e) {
        /* Extension context invalidated: overlay stays, tab stays open. */
      }
    }
  }

  content.block = { extractCurrentVideoInfo, showBlockedOverlay, enforceBlockOnWatchPage };
})(globalThis);
