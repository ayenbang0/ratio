// ============================================================================
// CONTENT SCRIPT ENTRY POINT — Ratio v1 shippable
// Thin bootstrap: the session, feed, overlay, and sweep modules under
// `globalThis.__Ratio.content` (loaded before this file, see
// manifest.json) own every behavior. Surfaces gated by
// settings.surfaces; SPA re-detect on yt-navigate-finish; opt-in training
// signals via core.feedback; guaranteed fill via core.targetedSupply +
// adapter.createCard; scroll position preserved; the page is never
// reloaded; auto-close of blocked tabs strictly opt-in.
// ============================================================================
(function () {
  const content = (globalThis.__Ratio && globalThis.__Ratio.content) || {};
  if (content.session && typeof content.session.bootstrap === 'function') {
    content.session.bootstrap();
  }
})();
