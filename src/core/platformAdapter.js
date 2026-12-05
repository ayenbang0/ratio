/**
 * platformAdapter.js — a tiny registry that decouples the core logic
 * (composer.js, supply.js, storage.js) from any one video platform.
 * Today only a YouTube adapter is registered, but the core files never
 * reference YouTube directly — they only call the generic methods defined
 * by the PlatformAdapter shape below. That means a future adapter for a
 * different platform (Instagram, TikTok, etc.) could register itself here
 * and plug straight into the same composer/supply/storage logic, without
 * changing any of those other files at all.
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});
  ns.adapters = ns.adapters || {};

  /**
   * @typedef {Object} PlatformAdapter
   * @property {string} id
   * @property {function(Location): ("home"|"search"|"watchSidebar"|"shorts"|"history"|"subscriptions"|null)} detectSurface
   * @property {function(string): (string|null)} getContainerSelector
   * @property {function(string): (string|null)} getCardSelector
   * @property {function(Element): (Object|null)} extractCandidate
   * @property {function(Element): void} hideCard
   * @property {function(Element): void} showCard
   * @property {function(Element, string[]): void} reorderCards
   * @property {function(Element): ({notInterested:boolean,dontRecommendChannel:boolean,removeFromHistory:boolean}|null)} [getFeedbackCapabilities]
   * @property {function(Element, string): Promise<{ok:boolean,reason:string}>} [dismissCard]
   * @property {function(Object): Element|null} [createCard]
   */

  // Adds a platform's adapter implementation to the registry under a
  // unique id (e.g. "youtube"). Params: id - short string name for the
  // platform; adapterObj - an object implementing the PlatformAdapter
  // shape documented above (detectSurface, selectors, extractCandidate,
  // hide/showCard, reorderCards). Returns nothing; overwrites any
  // previous adapter already registered under the same id.
  function register(id, adapterObj) {
    ns.adapters[id] = adapterObj;
  }

  // Looks up a previously registered adapter by id. Param: id - the
  // string name it was registered under. Returns the adapter object, or
  // undefined if nothing was registered under that id.
  function get(id) {
    return ns.adapters[id];
  }

  // Public surface of this file: lets other files register a platform's
  // adapter and later fetch it back by id, without ever knowing which
  // concrete platforms exist.
  core.platformAdapter = {
    register,
    get,
  };
})(globalThis);
