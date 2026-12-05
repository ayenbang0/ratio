/**
 * platformAdapter.js — registry decoupling core logic from any one video
 * platform. One job: `register(id, adapter)` stores an adapter,
 * `get(id)` returns it. Core files never reference YouTube directly.
 *
 * Preconditions: register takes a non-empty string id and an adapter
 * object; get takes a string id. Postconditions: get returns the last
 * adapter registered under that id, or undefined when none was.
 * Throws: register throws TypeError on an empty id or non-object adapter
 * (fail fast — a bad registration would silently break every surface).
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
   * @property {function(Object, string, Element): Element|null} [createCard] (candidate, surface, containerEl)
   * @property {function(Element, Element): void} [insertCard] (containerEl, node) places an injected card before any continuation sentinel
   */

  function register(id, adapterObj) {
    if (!id || typeof adapterObj !== "object" || adapterObj === null) {
      throw new TypeError("platformAdapter.register needs (id, adapterObj)");
    }
    ns.adapters[id] = adapterObj;
  }

  function get(id) {
    return ns.adapters[id];
  }

  core.platformAdapter = { register, get };
})(globalThis);

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.__Ratio;
}
