// SELECTOR NOTE: verify against a live logged-in YouTube session via DevTools
// after any YouTube redesign. All selectors below are isolated here so only
// this file needs updating.

(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  const SHORTS_SHELF_SELECTOR = 'ytd-reel-shelf-renderer ytd-reel-item-renderer';
  const AD_SELECTORS = 'ytd-ad-slot-renderer,ytd-display-ad-renderer,ytd-promoted-sparkles-web-renderer';

  function detectSurface(location) {
    const path = (location && location.pathname) || '/';
    if (path === '/' || path === '/feed/trending' || path === '/feed/explore') return 'home';
    if (path === '/results') return 'search';
    if (path === '/watch') return 'watchSidebar';
    if (path.startsWith('/shorts')) return 'shorts';
    if (path.startsWith('/feed/history')) return 'history';
    if (path.startsWith('/feed/subscriptions')) return 'subscriptions';
    return null;
  }

  function getContainerSelector(surface) {
    switch (surface) {
      case 'home':
        return 'ytd-rich-grid-renderer #contents, ytd-browse[page-subtype="home"] #contents';
      case 'search':
        return 'ytd-search #contents, ytd-search-results-renderer #contents';
      case 'watchSidebar':
        return '#related, ytd-watch-next-secondary-results-renderer #items';
      case 'shorts':
        // Dedicated Shorts feed uses a reel player stack; shelf items are
        // handled inside home/search via SHORTS_SHELF_SELECTOR.
        return 'ytd-shorts #contents, ytd-reel-video-renderer-renderer, #shorts-container';
      case 'history':
        return 'ytd-browse[page-subtype="history"] #contents, ytd-search #contents';
      case 'subscriptions':
        return 'ytd-browse[page-subtype="subscriptions"] #contents, ytd-rich-grid-renderer #contents';
      default:
        return null;
    }
  }

  function getCardSelector(surface) {
    switch (surface) {
      case 'home':
      case 'subscriptions':
        return `ytd-rich-item-renderer, ${SHORTS_SHELF_SELECTOR}`;
      case 'search':
      case 'history':
        return `ytd-video-renderer, ${SHORTS_SHELF_SELECTOR}`;
      case 'watchSidebar':
        return 'ytd-compact-video-renderer';
      case 'shorts':
        return 'ytd-reel-video-renderer, ytd-reel-item-renderer, ytd-shorts';
      default:
        return null;
    }
  }

  function parseDurationToSeconds(text) {
    if (!text) return null;
    const parts = text.trim().split(':').map((p) => parseInt(p, 10));
    if (parts.some((p) => Number.isNaN(p))) return null;
    let seconds = 0;
    if (parts.length === 3) {
      seconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
    } else if (parts.length === 2) {
      seconds = parts[0] * 60 + parts[1];
    } else if (parts.length === 1) {
      seconds = parts[0];
    } else {
      return null;
    }
    return seconds;
  }

  function isAdOrPromo(cardEl) {
    try {
      if (cardEl.matches && cardEl.matches(AD_SELECTORS)) return true;
      if (cardEl.querySelector && cardEl.querySelector(AD_SELECTORS)) {
        // A rich-item wrapping only an ad has no usable video anchor.
        const anchor = cardEl.querySelector(
          'a#thumbnail, a#video-title-link, a[href^="/watch"], a[href^="/shorts/"]'
        );
        if (!anchor) return true;
      }
    } catch (e) {}
    return false;
  }

  function extractCandidate(cardEl) {
    if (!cardEl || !cardEl.querySelector) return null;
    // Synthetic cards injected by Ratio carry their identity directly.
    try {
      if (cardEl.hasAttribute && cardEl.hasAttribute('data-ratio-synthetic')) {
        const videoId = cardEl.getAttribute('data-ratio-video-id');
        if (!videoId) return null;
        return {
          videoId,
          title: cardEl.getAttribute('data-ratio-title') || '',
          description: cardEl.getAttribute('data-ratio-description') || '',
          channelName: cardEl.getAttribute('data-ratio-channel') || '',
          channelId: null,
          url: 'https://www.youtube.com/watch?v=' + videoId,
          durationSeconds: null,
          synthetic: true,
        };
      }
    } catch (e) {}
    if (isAdOrPromo(cardEl)) return null;

    const titleEl =
      cardEl.querySelector('#video-title, #video-title-link, [id="video-title"]') ||
      cardEl.querySelector('a[href^="/watch"], a[href^="/shorts/"]');
    const title = (titleEl && titleEl.textContent ? titleEl.textContent : '').trim() || '';
    const channelName =
      cardEl.querySelector('ytd-channel-name #text, #channel-name, ytd-channel-name')?.textContent?.trim() || '';

    let channelId = null;
    const channelAnchor = cardEl.querySelector('a[href^="/channel/"], a[href^="/@"]');
    if (channelAnchor) {
      const href = channelAnchor.getAttribute('href') || '';
      if (href.startsWith('/channel/')) {
        channelId = href.split('/channel/')[1]?.split(/[/?]/)[0] || null;
      } else {
        channelId = null;
      }
    }

    const videoAnchor = cardEl.querySelector(
      'a#thumbnail, a#video-title-link, a[href^="/watch"], a[href^="/shorts/"]'
    );
    const url = videoAnchor ? videoAnchor.href : '';
    let videoId = null;
    try {
      videoId = url ? global.__Ratio.core.ruleEngine.parseVideoIdFromUrl(url) : null;
    } catch (e) {
      videoId = null;
    }

    if (!videoId) return null;

    const durationText = cardEl
      .querySelector('ytd-thumbnail-overlay-time-status-renderer #text')
      ?.textContent?.trim();
    const durationSeconds = parseDurationToSeconds(durationText);

    const description =
      cardEl.querySelector('#description-text, .metadata-snippet-text')?.textContent?.trim() ||
      '';

    return {
      videoId,
      title,
      description,
      channelName,
      channelId,
      url,
      durationSeconds,
    };
  }

  function hideCard(cardEl) {
    cardEl.style.display = 'none';
  }

  function showCard(cardEl) {
    // Never reveal Ratio synthetic placeholders via generic show-all;
    // they are managed explicitly by the fill pipeline.
    try {
      if (cardEl.hasAttribute && cardEl.hasAttribute('data-ratio-synthetic')) return;
    } catch (e) {}
    cardEl.style.display = '';
  }

  function reorderCards(containerEl, orderedVideoIds) {
    const cardSelector =
      'ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-playlist-video-renderer';
    const cards = Array.from(containerEl.querySelectorAll(cardSelector));
    const byVideoId = new Map();
    for (const card of cards) {
      // Never pull Shorts shelf items out of their shelf: moving a
      // ytd-reel-item-renderer to the container root destroys shelf layout.
      try {
        if (card.matches && card.matches('ytd-reel-item-renderer')) continue;
      } catch (e) {}
      const candidate = extractCandidate(card);
      if (candidate && !candidate.synthetic) {
        if (!byVideoId.has(candidate.videoId)) byVideoId.set(candidate.videoId, card);
      }
    }
    for (const videoId of orderedVideoIds) {
      const el = byVideoId.get(videoId);
      if (el && el.parentElement === containerEl) {
        try {
          containerEl.insertBefore(el, null);
        } catch (e) {}
      } else if (el) {
        try {
          el.parentElement.insertBefore(el, null);
        } catch (e) {}
      }
    }
  }

  // --- Real training signals (opt-in only) ---

  function findMenuButton(cardEl) {
    if (!cardEl.querySelector) return null;
    const selectors = [
      'ytd-menu-renderer yt-icon-button button',
      'ytd-menu-renderer #button',
      '#menu ytd-menu-renderer button',
      'ytd-menu-renderer button[aria-label]',
      '#menu-button button',
      'yt-icon-button#button button',
    ];
    for (const sel of selectors) {
      try {
        const btn = cardEl.querySelector(sel);
        if (btn && btn.offsetParent !== null) return btn;
        if (btn) return btn;
      } catch (e) {}
    }
    return null;
  }

  function getFeedbackCapabilities(cardEl) {
    const btn = findMenuButton(cardEl);
    const hasMenu = !!btn;
    // History rows support removal; feed cards support not-interested.
    let isHistory = false;
    try {
      isHistory = !!(cardEl.closest && cardEl.closest('ytd-browse[page-subtype="history"]'));
    } catch (e) {}
    if (!hasMenu) {
      return { notInterested: false, dontRecommendChannel: false, removeFromHistory: false };
    }
    if (isHistory) {
      return { notInterested: false, dontRecommendChannel: false, removeFromHistory: true };
    }
    return { notInterested: true, dontRecommendChannel: true, removeFromHistory: false };
  }

  function normalizeMenuText(text) {
    return (text || '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function matchMenuItem(el, action) {
    const text = normalizeMenuText(el.textContent);
    if (action === 'not-interested') {
      return text.includes('not interested') || text.includes('not interest') || text.includes('show less');
    }
    if (action === 'dont-recommend-channel') {
      return text.includes("don't recommend") || text.includes('dont recommend') || text.includes('not interested in this channel') || text.includes("i don't like this channel");
    }
    if (action === 'remove-from-history') {
      return text.includes('remove from watch history') || text.includes('remove from history') || (text === 'remove');
    }
    return false;
  }

  function queryMenuItems() {
    return Array.from(
      document.querySelectorAll(
        'ytd-menu-service-item-renderer, ytd-menu-navigation-item-renderer, tp-yt-paper-listbox [role="menuitem"], ytd-menu-popup-renderer [role="menuitem"]'
      )
    );
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function isVisible(el) {
    try {
      if (!el) return false;
      if (el.offsetParent !== null) return true;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    } catch (e) {
      return false;
    }
  }

  async function dismissCard(cardEl, action) {
    const caps = getFeedbackCapabilities(cardEl);
    if (action === 'not-interested' && !caps.notInterested) {
      return { ok: false, reason: 'menu-not-found' };
    }
    if (action === 'dont-recommend-channel' && !caps.dontRecommendChannel) {
      return { ok: false, reason: 'menu-not-found' };
    }
    if (action === 'remove-from-history' && !caps.removeFromHistory) {
      // History rows share the generic menu; still attempt if a button exists.
      const btn = findMenuButton(cardEl);
      if (!btn) return { ok: false, reason: 'menu-not-found' };
    }
    const menuBtn = findMenuButton(cardEl);
    if (!menuBtn) return { ok: false, reason: 'menu-not-found' };
    try {
      menuBtn.scrollIntoView({ block: 'nearest' });
    } catch (e) {}
    try {
      menuBtn.click();
    } catch (e) {
      return { ok: false, reason: 'menu-not-found' };
    }
    await sleep(350);
    let items = queryMenuItems().filter(isVisible);
    if (!items.length) items = queryMenuItems();
    let target = items.find((el) => matchMenuItem(el, action)) || null;

    // Two-step UI: newer YouTube hides "Don't recommend channel" behind
    // "Not interested -> Tell us why". If direct match fails, walk it.
    if (!target && action === 'dont-recommend-channel') {
      const notInterested = items.find((el) => matchMenuItem(el, 'not-interested'));
      if (notInterested) {
        try {
          notInterested.click();
        } catch (e) {}
        await sleep(450);
        const step2 = queryMenuItems().filter(isVisible);
        target = step2.find((el) => matchMenuItem(el, 'dont-recommend-channel')) || null;
        if (target) {
          try {
            target.click();
          } catch (e) {
            return { ok: false, reason: 'click-failed' };
          }
          await sleep(450);
          try {
            document.body.click();
          } catch (e) {}
          return { ok: true, reason: 'ok' };
        }
      }
    }

    if (!target) {
      try {
        document.body.click();
      } catch (e) {}
      // Distinguish logged-out (menu opens but items missing) from locale drift.
      return { ok: false, reason: 'item-not-found' };
    }
    try {
      target.click();
    } catch (e) {
      return { ok: false, reason: 'click-failed' };
    }
    await sleep(450);
    try {
      document.body.click();
    } catch (e) {}
    return { ok: true, reason: 'ok' };
  }

  // Builds a clearly-labeled Ratio placeholder card for a targeted-supply
  // candidate. It is parseable by extractCandidate via data attributes and
  // navigates to the real video on click. Styled inline to avoid depending
  // on YouTube's Polymer CSS.
  function createCard(candidate) {
    if (!candidate || !candidate.videoId) return null;
    try {
      const wrapper = document.createElement('div');
      wrapper.setAttribute('data-ratio-synthetic', 'true');
      wrapper.setAttribute('data-ratio-video-id', candidate.videoId);
      wrapper.setAttribute('data-ratio-title', candidate.title || '');
      wrapper.setAttribute('data-ratio-channel', candidate.channelName || '');
      wrapper.setAttribute('data-ratio-description', candidate.description || '');
      wrapper.style.cssText =
        'display:flex;gap:12px;padding:12px;border:1px dashed var(--yt-spec-10-percent-layer, #ccc);' +
        'border-radius:12px;margin:8px 0;background:var(--yt-spec-base-background, #fff);';
      const thumb = document.createElement('a');
      thumb.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(candidate.videoId);
      thumb.setAttribute('aria-label', candidate.title || candidate.videoId);
      thumb.style.cssText =
        'display:block;width:168px;min-width:168px;aspect-ratio:16/9;border-radius:8px;overflow:hidden;' +
        'background:#000;color:#fff;text-decoration:none;';
      const img = document.createElement('img');
      img.src = 'https://i.ytimg.com/vi/' + encodeURIComponent(candidate.videoId) + '/hqdefault.jpg';
      img.alt = '';
      img.loading = 'lazy';
      img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;';
      thumb.appendChild(img);
      const meta = document.createElement('div');
      meta.style.cssText = 'display:flex;flex-direction:column;gap:4px;min-width:0;';
      const titleLink = document.createElement('a');
      titleLink.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(candidate.videoId);
      titleLink.textContent = candidate.title || candidate.videoId;
      titleLink.style.cssText = 'font-weight:600;color:inherit;text-decoration:none;';
      const chan = document.createElement('div');
      chan.textContent = candidate.channelName || '';
      chan.style.cssText = 'font-size:12px;opacity:0.7;';
      const badge = document.createElement('div');
      badge.textContent = 'Suggested by Ratio to match your dial';
      badge.style.cssText = 'font-size:11px;opacity:0.6;';
      meta.appendChild(titleLink);
      meta.appendChild(chan);
      meta.appendChild(badge);
      wrapper.appendChild(thumb);
      wrapper.appendChild(meta);
      return wrapper;
    } catch (e) {
      return null;
    }
  }

  core.platformAdapter.register('youtube', {
    id: 'youtube',
    detectSurface,
    getContainerSelector,
    getCardSelector,
    extractCandidate,
    hideCard,
    showCard,
    reorderCards,
    getFeedbackCapabilities,
    dismissCard,
    createCard,
  });
})(globalThis);
