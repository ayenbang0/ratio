// Per-surface YouTube selectors and card handling. ONE job: translate
// between YouTube DOM nodes and plain Candidate objects.
// Contract: every getter returns null (never throws) when the surface or
// node is unknown/hostile; extractCandidate returns a Candidate or null.

(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  /**
   * @typedef {Object} Candidate
   * @property {string} videoId
   * @property {string} title
   * @property {string} description
   * @property {string} channelName
   * @property {string|null} channelId
   * @property {string} url
   * @property {number|null} durationSeconds
   * @property {boolean} [synthetic]
   */

  /**
   * @typedef {Object} SurfaceConfig
   * @property {string} container CSS selector for the card list.
   * @property {string} cards CSS selector for individual cards.
   * @property {"grid"|"list"} layout How an injected card is drawn: "grid"
   *   = vertical card sized like a native grid sibling; "list" = horizontal
   *   row with a native-width thumbnail.
   * @property {number} thumbWidth Fallback thumbnail width (px) for "list"
   *   layouts when no native sibling is rendered to measure.
   */

  const SHORTS_SHELF_SELECTOR = 'ytd-reel-shelf-renderer ytd-reel-item-renderer';
  const AD_SELECTORS = 'ytd-ad-slot-renderer,ytd-display-ad-renderer,ytd-promoted-sparkles-web-renderer';
  const REORDER_SELECTOR =
    'ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-playlist-video-renderer';
  const VIDEO_ANCHOR_SELECTOR = 'a#thumbnail, a#video-title-link, a[href^="/watch"], a[href^="/shorts/"]';
  const MENU_BUTTON_SELECTORS = [
    'ytd-menu-renderer yt-icon-button button',
    'ytd-menu-renderer #button',
    '#menu ytd-menu-renderer button',
    'ytd-menu-renderer button[aria-label]',
    '#menu-button button',
    'yt-icon-button#button button',
  ];
  const MENU_ITEM_SELECTOR =
    'ytd-menu-service-item-renderer, ytd-menu-navigation-item-renderer, tp-yt-paper-listbox [role="menuitem"], ytd-menu-popup-renderer [role="menuitem"]';
  const HISTORY_CONTAINER_SELECTOR = 'ytd-browse[page-subtype="history"]';
  const MENU_SLEEP_MS = 350;
  const MENU_CLOSE_SLEEP_MS = 450;

  /** @type {Object<string, SurfaceConfig>} */
  const SURFACES = {
    home: {
      container: 'ytd-rich-grid-renderer #contents, ytd-browse[page-subtype="home"] #contents',
      cards: 'ytd-rich-item-renderer',
      layout: 'grid',
      thumbWidth: 0,
    },
    search: {
      container: 'ytd-search #contents, ytd-search-results-renderer #contents',
      cards: 'ytd-video-renderer',
      layout: 'list',
      thumbWidth: 360,
    },
    watchSidebar: {
      container: '#related, ytd-watch-next-secondary-results-renderer #items',
      cards: 'ytd-compact-video-renderer',
      layout: 'list',
      thumbWidth: 168,
    },
    shorts: {
      // Dedicated Shorts feed uses a reel player stack; shelf items are
      // handled inside home/search via SHORTS_SHELF_SELECTOR.
      container: 'ytd-shorts #contents, ytd-reel-video-renderer-renderer, #shorts-container',
      cards: 'ytd-reel-video-renderer, ytd-reel-item-renderer, ytd-shorts',
      layout: 'list',
      thumbWidth: 168,
    },
    history: {
      container: 'ytd-browse[page-subtype="history"] #contents, ytd-search #contents',
      cards: 'ytd-video-renderer',
      layout: 'list',
      thumbWidth: 246,
    },
    subscriptions: {
      container: 'ytd-browse[page-subtype="subscriptions"] #contents, ytd-rich-grid-renderer #contents',
      cards: 'ytd-rich-item-renderer',
      layout: 'grid',
      thumbWidth: 0,
    },
  };
  // Shelf shorts are matched alongside grid/video cards on browsing surfaces.
  const SHELF_SURFACES = { home: true, search: true, history: true, subscriptions: true };

  // Null-returning query helpers: exactly one narrow guard each, so callers
  // stay straight-line on YouTube's ever-mutating DOM.
  function qs(root, selector) {
    if (!root || typeof root.querySelector !== 'function') return null;
    try {
      return root.querySelector(selector);
    } catch (e) {
      // Detached node or selector rejected by YouTube's polyfills.
      return null;
    }
  }

  function qsa(root, selector) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    try {
      return Array.from(root.querySelectorAll(selector));
    } catch (e) {
      return [];
    }
  }

  function ownText(el) {
    if (!el || typeof el.textContent !== 'string') return '';
    return el.textContent.trim();
  }

  function getAttr(el, name) {
    if (!el || typeof el.getAttribute !== 'function') return '';
    return el.getAttribute(name) || '';
  }

  function detectSurface(location) {
    const path = (location && location.pathname) || '/';
    if (path === '/' || path === '/feed/trending' || path === '/feed/explore') return 'home';
    if (path === '/results') return 'search';
    if (path === '/watch') return 'watchSidebar';
    if (path === '/shorts' || path.startsWith('/shorts/')) return 'shorts';
    if (path === '/feed/history' || path.startsWith('/feed/history/')) return 'history';
    if (path === '/feed/subscriptions' || path.startsWith('/feed/subscriptions/')) return 'subscriptions';
    return null;
  }

  function getContainerSelector(surface) {
    const cfg = SURFACES[surface];
    return cfg ? cfg.container : null;
  }

  function getCardSelector(surface) {
    const cfg = SURFACES[surface];
    if (!cfg) return null;
    return SHELF_SURFACES[surface] ? `${cfg.cards}, ${SHORTS_SHELF_SELECTOR}` : cfg.cards;
  }

  function parseDurationToSeconds(text) {
    if (!text || typeof text !== 'string') return null;
    const parts = text.trim().split(':');
    if (parts.length < 1 || parts.length > 3) return null;
    if (parts.some((p) => !/^\d+$/.test(p))) return null;
    const nums = parts.map(Number);
    if (parts.length === 3) return nums[0] * 3600 + nums[1] * 60 + nums[2];
    if (parts.length === 2) return nums[0] * 60 + nums[1];
    return nums[0];
  }

  function isAdOrPromo(cardEl) {
    if (!cardEl || typeof cardEl.matches !== 'function') return false;
    let self = false;
    let nested = false;
    try {
      self = cardEl.matches(AD_SELECTORS);
      nested = !!cardEl.querySelector(AD_SELECTORS);
    } catch (e) {
      return false;
    }
    if (self) return true;
    if (!nested) return false;
    // A rich-item wrapping only an ad has no usable video anchor.
    return !qs(cardEl, VIDEO_ANCHOR_SELECTOR);
  }

  function syntheticCandidate(cardEl) {
    if (!cardEl || typeof cardEl.hasAttribute !== 'function' || !cardEl.hasAttribute('data-ratio-synthetic')) {
      return null;
    }
    const videoId = getAttr(cardEl, 'data-ratio-video-id');
    if (!videoId) return null;
    return {
      videoId,
      title: getAttr(cardEl, 'data-ratio-title'),
      description: getAttr(cardEl, 'data-ratio-description'),
      channelName: getAttr(cardEl, 'data-ratio-channel'),
      channelId: null,
      url: 'https://www.youtube.com/watch?v=' + videoId,
      durationSeconds: null,
      synthetic: true,
    };
  }

  function channelIdOf(cardEl) {
    const anchor = qs(cardEl, 'a[href^="/channel/"], a[href^="/@"]');
    const href = anchor ? getAttr(anchor, 'href') : '';
    if (href.startsWith('/channel/')) {
      return href.split('/channel/')[1].split(/[/?]/)[0] || null;
    }
    // "@handle" links carry no stable UC id; callers match on channelName.
    return null;
  }

  function extractCandidate(cardEl) {
    if (!cardEl || typeof cardEl.querySelector !== 'function') return null;
    const synthetic = syntheticCandidate(cardEl);
    if (synthetic) return synthetic;
    if (isAdOrPromo(cardEl)) return null;

    const titleEl =
      qs(cardEl, '#video-title, #video-title-link, [id="video-title"]') ||
      qs(cardEl, 'a[href^="/watch"], a[href^="/shorts/"]');
    const title = ownText(titleEl);
    const channelName = ownText(qs(cardEl, 'ytd-channel-name #text, #channel-name, ytd-channel-name'));
    const channelId = channelIdOf(cardEl);
    const videoAnchor = qs(cardEl, VIDEO_ANCHOR_SELECTOR);
    const url = videoAnchor && typeof videoAnchor.href === 'string' ? videoAnchor.href : '';
    const videoId = url ? core.ruleEngine.parseVideoIdFromUrl(url) : null;
    if (!videoId) return null;

    const durationSeconds = parseDurationToSeconds(
      ownText(qs(cardEl, 'ytd-thumbnail-overlay-time-status-renderer #text')) || null
    );
    const description = ownText(qs(cardEl, '#description-text, .metadata-snippet-text'));

    return { videoId, title, description, channelName, channelId, url, durationSeconds };
  }

  function hideCard(cardEl) {
    if (!cardEl || !cardEl.style) return;
    cardEl.style.display = 'none';
  }

  function showCard(cardEl) {
    if (!cardEl || !cardEl.style) return;
    // Never reveal Ratio synthetic placeholders via generic show-all;
    // they are managed explicitly by the fill pipeline.
    if (typeof cardEl.hasAttribute === 'function' && cardEl.hasAttribute('data-ratio-synthetic')) return;
    cardEl.style.display = '';
  }

  // Moves el to the end of its parent, but before YouTube's trailing
  // ytd-continuation-item-renderer (the infinite-scroll sentinel): cards
  // placed after it are skipped by the loader and render in the wrong spot.
  function placeAtEnd(parent, el) {
    const continuation = qs(parent, ':scope > ytd-continuation-item-renderer');
    if (continuation && continuation !== el) parent.insertBefore(el, continuation);
    else parent.appendChild(el);
  }

  // Appends an injected card to a surface container, before the
  // continuation sentinel when there is one.
  function insertCard(containerEl, node) {
    if (!containerEl || !node) return;
    placeAtEnd(containerEl, node);
  }

  function reorderCards(containerEl, orderedVideoIds) {
    if (!containerEl || typeof containerEl.querySelectorAll !== 'function') return;
    if (!Array.isArray(orderedVideoIds) || orderedVideoIds.length === 0) return;
    const byVideoId = new Map();
    for (const card of qsa(containerEl, `${REORDER_SELECTOR}, [data-ratio-synthetic]`)) {
      // Never pull Shorts shelf items out of their shelf: moving a
      // ytd-reel-item-renderer to the container root destroys shelf layout.
      if (typeof card.matches === 'function' && safeMatches(card, 'ytd-reel-item-renderer')) continue;
      // Synthetic cards follow the composed order like native ones.
      const candidate = extractCandidate(card);
      if (candidate && !byVideoId.has(candidate.videoId)) byVideoId.set(candidate.videoId, card);
    }
    for (const videoId of orderedVideoIds) {
      const el = byVideoId.get(videoId);
      if (el && el.parentElement) placeAtEnd(el.parentElement, el);
    }
  }

  function safeMatches(el, selector) {
    try {
      return el.matches(selector);
    } catch (e) {
      return false;
    }
  }

  // --- Real training signals (opt-in only) ---

  function findMenuButton(cardEl) {
    if (!cardEl || typeof cardEl.querySelector !== 'function') return null;
    for (const sel of MENU_BUTTON_SELECTORS) {
      if (qs(cardEl, sel)) return qs(cardEl, sel);
    }
    return null;
  }

  function getFeedbackCapabilities(cardEl) {
    const none = { notInterested: false, dontRecommendChannel: false, removeFromHistory: false };
    if (!findMenuButton(cardEl)) return none;
    // History rows support removal; feed cards support not-interested.
    const inHistory =
      !!cardEl && typeof cardEl.closest === 'function' && !!safeClosest(cardEl, HISTORY_CONTAINER_SELECTOR);
    if (inHistory) return { notInterested: false, dontRecommendChannel: false, removeFromHistory: true };
    return { notInterested: true, dontRecommendChannel: true, removeFromHistory: false };
  }

  function safeClosest(el, selector) {
    try {
      return el.closest(selector);
    } catch (e) {
      return null;
    }
  }

  function normalizeMenuText(text) {
    return (text || '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function matchMenuItem(el, action) {
    const text = normalizeMenuText(el && el.textContent);
    if (action === 'not-interested') {
      return text.includes('not interested') || text.includes('not interest') || text.includes('show less');
    }
    if (action === 'dont-recommend-channel') {
      return (
        text.includes("don't recommend") ||
        text.includes('dont recommend') ||
        text.includes('not interested in this channel') ||
        text.includes("i don't like this channel")
      );
    }
    if (action === 'remove-from-history') {
      return (
        text.includes('remove from watch history') ||
        text.includes('remove from history') ||
        text === 'remove'
      );
    }
    return false;
  }

  function queryMenuItems() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return [];
    return qsa(document, MENU_ITEM_SELECTOR);
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function isVisible(el) {
    if (!el) return false;
    if (el.offsetParent !== null) return true;
    let rect = null;
    try {
      rect = el.getBoundingClientRect();
    } catch (e) {
      // Detached mid-dismissal: treat as not visible.
      return false;
    }
    return !!rect && rect.width > 0 && rect.height > 0;
  }

  function safeClick(el) {
    if (!el || typeof el.click !== 'function') return false;
    try {
      el.click();
      return true;
    } catch (e) {
      return false;
    }
  }

  function safeScrollIntoView(el) {
    if (!el || typeof el.scrollIntoView !== 'function') return;
    try {
      el.scrollIntoView({ block: 'nearest' });
    } catch (e) {
      // Non-critical: the menu click below still works off-screen.
    }
  }

  function dismissMenus() {
    if (typeof document === 'undefined' || !document.body) return;
    safeClick(document.body);
  }

  async function dismissCard(cardEl, action) {
    const caps = getFeedbackCapabilities(cardEl);
    if (action === 'not-interested' && !caps.notInterested) return { ok: false, reason: 'menu-not-found' };
    if (action === 'dont-recommend-channel' && !caps.dontRecommendChannel) {
      return { ok: false, reason: 'menu-not-found' };
    }
    if (action === 'remove-from-history' && !caps.removeFromHistory) {
      if (!findMenuButton(cardEl)) return { ok: false, reason: 'menu-not-found' };
    }
    const menuBtn = findMenuButton(cardEl);
    if (!menuBtn) return { ok: false, reason: 'menu-not-found' };
    safeScrollIntoView(menuBtn);
    if (!safeClick(menuBtn)) return { ok: false, reason: 'menu-not-found' };
    await sleep(MENU_SLEEP_MS);
    let items = queryMenuItems().filter(isVisible);
    if (!items.length) items = queryMenuItems();
    let target = items.find((el) => matchMenuItem(el, action)) || null;

    // Two-step UI: newer YouTube hides "Don't recommend channel" behind
    // "Not interested -> Tell us why". If direct match fails, walk it.
    if (!target && action === 'dont-recommend-channel') {
      const notInterested = items.find((el) => matchMenuItem(el, 'not-interested'));
      if (notInterested) {
        if (!safeClick(notInterested)) return { ok: false, reason: 'click-failed' };
        await sleep(MENU_CLOSE_SLEEP_MS);
        target = queryMenuItems().filter(isVisible).find((el) => matchMenuItem(el, 'dont-recommend-channel')) || null;
        if (!target) {
          dismissMenus();
          return { ok: false, reason: 'item-not-found' };
        }
        if (!safeClick(target)) return { ok: false, reason: 'click-failed' };
        await sleep(MENU_CLOSE_SLEEP_MS);
        dismissMenus();
        return { ok: true, reason: 'ok' };
      }
    }

    if (!target) {
      dismissMenus();
      // Distinguish logged-out (menu opens but items missing) from locale drift.
      return { ok: false, reason: 'item-not-found' };
    }
    if (!safeClick(target)) return { ok: false, reason: 'click-failed' };
    await sleep(MENU_CLOSE_SLEEP_MS);
    dismissMenus();
    return { ok: true, reason: 'ok' };
  }

  const GRID_FALLBACK_WIDTH_PX = 320;
  const GRID_FALLBACK_MARGIN = '0 8px 24px';
  const LIST_FALLBACK_MARGIN = '16px 0 0';

  // First native (non-synthetic) card of the surface that is actually laid
  // out; hidden cards measure 0 and would give a bogus size.
  function findRenderedNativeCard(surface, containerEl) {
    const cfg = SURFACES[surface];
    if (!cfg || !containerEl) return null;
    for (const el of qsa(containerEl, cfg.cards)) {
      if (typeof el.hasAttribute === 'function' && el.hasAttribute('data-ratio-synthetic')) continue;
      if (typeof el.getBoundingClientRect === 'function' && el.getBoundingClientRect().width > 0) return el;
    }
    return null;
  }

  // Preconditions: native is a rendered element or null. Returns the native
  // card's box width, computed margin and thumbnail width, falling back to
  // the surface constants when there is nothing to measure.
  function measureNative(native, cfg) {
    const isGrid = cfg.layout === 'grid';
    const fallbackMargin = isGrid ? GRID_FALLBACK_MARGIN : LIST_FALLBACK_MARGIN;
    if (!native) {
      return { width: GRID_FALLBACK_WIDTH_PX, margin: fallbackMargin, thumbWidth: cfg.thumbWidth };
    }
    const style = getComputedStyle(native);
    const thumb = qs(native, 'ytd-thumbnail, a#thumbnail');
    const thumbWidth = thumb ? thumb.getBoundingClientRect().width : 0;
    return {
      width: native.getBoundingClientRect().width,
      margin: style.margin || fallbackMargin,
      thumbWidth: thumbWidth > 0 ? thumbWidth : cfg.thumbWidth,
    };
  }

  function buildThumb(candidate, videoUrl, widthCss) {
    const thumb = document.createElement('a');
    thumb.href = videoUrl;
    thumb.setAttribute('aria-label', candidate.title || candidate.videoId);
    thumb.style.cssText =
      `display:block;width:${widthCss};flex:none;aspect-ratio:16/9;border-radius:12px;overflow:hidden;` +
      'background:#000;color:#fff;text-decoration:none;';
    const img = document.createElement('img');
    img.src = 'https://i.ytimg.com/vi/' + encodeURIComponent(candidate.videoId) + '/hqdefault.jpg';
    img.alt = '';
    img.loading = 'lazy';
    img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;';
    thumb.appendChild(img);
    return thumb;
  }

  function buildMeta(candidate, videoUrl) {
    const meta = document.createElement('div');
    meta.style.cssText = 'display:flex;flex-direction:column;gap:4px;min-width:0;';
    const titleLink = document.createElement('a');
    titleLink.href = videoUrl;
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
    return meta;
  }

  // Layout strategies keyed by SurfaceConfig.layout. Each returns the
  // wrapper style and the thumbnail width CSS for the measured native card.
  const CARD_LAYOUTS = {
    // Vertical card: same width and margin as a native grid sibling,
    // 16:9 thumbnail above title and channel.
    grid: (m) => ({
      wrapperCss:
        `display:inline-flex;flex-direction:column;vertical-align:top;box-sizing:border-box;gap:12px;` +
        `width:${m.width}px;margin:${m.margin};`,
      thumbWidth: '100%',
    }),
    // Horizontal row: thumbnail at the native surface thumbnail width.
    list: (m) => ({
      wrapperCss: `display:flex;gap:16px;box-sizing:border-box;margin:${m.margin};`,
      thumbWidth: `${m.thumbWidth}px`,
    }),
  };

  // Builds a clearly-labeled Ratio placeholder card for a targeted-supply
  // candidate. Parseable by extractCandidate via data attributes; navigates
  // to the real video on click. Styled inline to avoid YouTube Polymer CSS.
  // Preconditions: surface is a SURFACES key (else null); containerEl is the
  // surface's card container, used to measure a native sibling.
  function createCard(candidate, surface, containerEl) {
    if (!candidate || !candidate.videoId) return null;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    const cfg = SURFACES[surface];
    if (!cfg) return null;
    const layout = CARD_LAYOUTS[cfg.layout](measureNative(findRenderedNativeCard(surface, containerEl), cfg));
    const videoUrl = 'https://www.youtube.com/watch?v=' + encodeURIComponent(candidate.videoId);
    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-ratio-synthetic', 'true');
    wrapper.setAttribute('data-ratio-video-id', candidate.videoId);
    wrapper.setAttribute('data-ratio-title', candidate.title || '');
    wrapper.setAttribute('data-ratio-channel', candidate.channelName || '');
    wrapper.setAttribute('data-ratio-description', candidate.description || '');
    wrapper.style.cssText = layout.wrapperCss;
    wrapper.appendChild(buildThumb(candidate, videoUrl, layout.thumbWidth));
    wrapper.appendChild(buildMeta(candidate, videoUrl));
    return wrapper;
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
    insertCard,
  });
})(globalThis);
