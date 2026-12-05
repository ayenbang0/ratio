// One job: offer one-click removal of queued blocked videos on history pages.
// Contract: `maybeOfferHistorySweep()` shows the `#ratio-history-sweep`
// banner only when the remove-from-history opt-in is on and the
// `ratio-pending-history-removals` queue is non-empty; clicking removes
// matching cards via the adapter and persists the remainder. No-ops
// otherwise. Banner id, text, and button behavior are user-visible.
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const content = (ns.content = ns.content || {});

  // Preconditions: settings loaded in content.state. Postconditions: the
  // banner exists at most once and only while its preconditions hold.
  function maybeOfferHistorySweep() {
    const state = content.state;
    const dom = content.dom;
    const settings = state.settings;
    const adapter = state.adapter;
    const train = (settings && settings.trainSignals) || {};
    if (!train.enabled || !train.removeFromHistory) return;
    let pending = [];
    try {
      pending = JSON.parse(dom.safeSessionGet('ratio-pending-history-removals', '[]') || '[]');
    } catch (_e) {
      pending = []; // Corrupt queue: offer nothing rather than misfire.
    }
    if (!pending.length) return;
    if (document.getElementById('ratio-history-sweep')) return;
    const banner = document.createElement('div');
    banner.id = 'ratio-history-sweep';
    banner.style.cssText =
      'position:fixed;bottom:16px;right:16px;z-index:2147483646;background:#0f0f0f;color:#fff;' +
      'padding:12px 16px;border-radius:12px;font-size:13px;display:flex;gap:8px;align-items:center;' +
      'box-shadow:0 8px 24px rgba(0,0,0,0.4);max-width:360px;';
    banner.textContent = `${pending.length} blocked video(s) can be removed from history. `;
    const btn = document.createElement('button');
    btn.textContent = 'Remove now';
    btn.style.cssText =
      'padding:8px 12px;border-radius:8px;border:1px solid #555;background:#222;color:#fff;cursor:pointer;';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      let remaining = [];
      try {
        const cards = Array.from(document.querySelectorAll(adapter.getCardSelector('history') || 'ytd-video-renderer'));
        for (const card of cards) {
          let cand = null;
          try {
            cand = adapter.extractCandidate(card);
          } catch (_e) {
            cand = null;
          }
          if (cand && pending.includes(cand.videoId)) {
            try {
              const res = await adapter.dismissCard(card, 'remove-from-history');
              if (!res.ok) remaining.push(cand.videoId);
            } catch (_e) {
              remaining.push(cand.videoId); // Dismiss refused: retry next visit.
            }
          }
        }
        const stillPending = pending.filter((id) => {
          try {
            return !document.querySelector(`[data-ratio-video-id="${id}"]`) && remaining.includes(id);
          } catch (_e) {
            return remaining.includes(id);
          }
        });
        dom.safeSessionSet('ratio-pending-history-removals', JSON.stringify(stillPending));
        banner.remove();
      } catch (_e) {
        btn.disabled = false; // Let the user retry: page may still settle.
      }
    });
    banner.appendChild(btn);
    document.documentElement.appendChild(banner);
  }

  content.historySweep = { maybeOfferHistorySweep };
})(globalThis);
