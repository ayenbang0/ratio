/**
 * storage.js — the ONLY file in this extension that talks directly to
 * chrome.storage.sync. It exists because Chrome imposes hard caps on that
 * storage area: each individual stored item is limited to 8KB, and the
 * entire sync bucket (across all items, synced across the user's signed-in
 * Chrome installs) is capped at 100KB total. Data this extension needs to
 * save — like a user's full profile with many category rules — can easily
 * be bigger than a single 8KB item, so this file's job is to transparently
 * split ("chunk") a large JSON blob into several smaller storage keys when
 * writing, and to transparently reassemble those chunks back into the
 * original object when reading. Every other file in the extension that
 * needs to persist or load data goes through the functions exported here
 * (core.storage) instead of calling chrome.storage.sync directly, so this
 * chunking behavior stays in exactly one place.
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  // Thrown when a write would push the sync storage bucket over Chrome's
  // 100KB total quota, so callers can catch it and show the user a
  // "storage full" message instead of the write silently failing later.
  class QuotaExceededError extends Error {}

  // Builds a storage object bound to a specific backend (the real
  // chrome.storage.sync API, or a fake/mock one for tests). Returns an
  // object with storageSet/storageGet/storageRemove functions that all
  // operate through that backend. Keeping the backend swappable is what
  // lets this file be unit-tested without a real Chrome environment.
  function byteLength(str) {
    try {
      if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(str).length;
    } catch (e) {}
    // Rough UTF-8 estimate fallback.
    let bytes = 0;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        bytes += 4;
        i++;
      } else bytes += 3;
    }
    return bytes;
  }

  function createStorage(backend) {
    // Splits `obj` into 6KB text chunks and writes them as separate
    // storage keys (key:0, key:1, ...) plus a key:count marker, so that
    // objects larger than Chrome's 8KB per-item limit can still be saved.
    // Throws QuotaExceededError if the write would exceed the 100KB
    // total sync-storage budget. Returns nothing (resolves once saved).
    async function storageSetUnlocked(key, obj) {
      const serialized = JSON.stringify(obj);
      // Chunks are bounded in UTF-8 BYTES (as chrome.storage counts the
      // JSON-stringified value: `"` and `\` cost 2 bytes each once the
      // chunk string is itself JSON-encoded), never in characters, so
      // non-ASCII text and quote-heavy JSON stay under the 8KB per-item
      // limit. Splitting is by code point so a surrogate pair is never cut.
      const chunkBytes = 6000;
      const chunks = [];
      let cur = "";
      let curBytes = 0;
      for (const ch of serialized) {
        const cp = ch.codePointAt(0);
        let b = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
        if (ch === '"' || ch === "\\") b *= 2;
        if (curBytes + b > chunkBytes) {
          chunks.push(cur);
          cur = "";
          curBytes = 0;
        }
        cur += ch;
        curBytes += b;
      }
      if (cur || chunks.length === 0) chunks.push(cur);
      // Build the write payload: one entry per chunk, keyed as
      // "<key>:0", "<key>:1", etc. so storageGet can look them up in order.
      const payload = {};
      chunks.forEach((chunk, i) => {
        payload[`${key}:${i}`] = chunk;
      });
      // Record how many chunks were written so a later storageGet knows
      // exactly how many numbered keys to fetch and reassemble.
      payload[`${key}:count`] = chunks.length;

      // Ask Chrome how many bytes the whole sync bucket currently holds
      // (across every saved key, not just this one) before writing more.
      // Subtract the old value for this same key so overwrites don't
      // double-count, and measure real UTF-8 bytes (not JS chars).
      const currentUsage = await backend.getBytesInUse(null);
      let oldSize = 0;
      let oldCount = 0;
      try {
        const countObj = await backend.get(`${key}:count`);
        const oc = countObj ? countObj[`${key}:count`] : undefined;
        if (typeof oc === "number" && oc > 0) {
          oldCount = oc;
          const oldKeys = [];
          for (let i = 0; i < oldCount; i++) oldKeys.push(`${key}:${i}`);
          const oldObj = await backend.get(oldKeys);
          let oldSerialized = "";
          for (let i = 0; i < oldCount; i++) oldSerialized += oldObj[`${key}:${i}`] || "";
          oldSize = byteLength(oldSerialized);
        }
      } catch (e) {}
      const newSize = byteLength(serialized);
      // Include rough key/chunk overhead in the estimate.
      const overhead = Object.keys(payload).reduce((s, k) => s + byteLength(k) + 8, 0);
      // 102400 bytes = 100KB, the real ceiling Chrome enforces on the
      // entire sync storage area; fail early with a clear error instead
      // of letting the raw chrome.storage.sync.set call reject vaguely.
      if (currentUsage - oldSize + newSize + overhead > 102400) {
        throw new QuotaExceededError("Storage limit reached");
      }
      try {
        await backend.set(payload);
      } catch (e) {
        // Only byte quotas (QUOTA_BYTES, QUOTA_BYTES_PER_ITEM) mean "full";
        // MAX_WRITE_OPERATIONS_* are temporary throttles and pass through.
        if (e && /QUOTA_BYTES/.test(String(e.message || e))) {
          throw new QuotaExceededError("Storage limit reached");
        }
        throw e;
      }
      // GC orphan chunks left behind when the new value uses fewer chunks
      // than the old one (e.g. shrinking from 5 chunks to 2 leaves 3,4 stale).
      if (oldCount > chunks.length) {
        try {
          const staleKeys = [];
          for (let i = chunks.length; i < oldCount; i++) staleKeys.push(`${key}:${i}`);
          if (staleKeys.length) await backend.remove(staleKeys);
        } catch (e) {}
      }
    }

    // Reads back whatever storageSet wrote under `key`: finds how many
    // chunks exist, fetches them all, concatenates them in order, and
    // JSON-parses the result back into the original object. Returns
    // null if nothing was ever stored under this key.
    async function storageGet(key) {
      const countObj = await backend.get(`${key}:count`);
      // First find out how many chunks this key was split into.
      const count = countObj ? countObj[`${key}:count`] : undefined;
      if (count === undefined || count === null) return null;
      if (typeof count !== "number" || count <= 0 || count > 64) return null;
      const chunkKeys = [];
      // Build the full list of chunk key names up front so they can all
      // be fetched in a single batched backend.get call.
      for (let i = 0; i < count; i++) {
        chunkKeys.push(`${key}:${i}`);
      }
      const chunkObj = await backend.get(chunkKeys);
      let serialized = "";
      // Reassemble the original string by appending each chunk in
      // numeric order (chunk 0 first, then 1, then 2, ...).
      for (let i = 0; i < count; i++) {
        const part = chunkObj[`${key}:${i}`];
        if (typeof part !== "string") return null;
        serialized += part;
      }
      try {
        return JSON.parse(serialized);
      } catch (e) {
        return null;
      }
    }

    // Deletes everything storageSet wrote for `key`: every numbered
    // chunk plus the count marker, so no orphaned chunk data is left
    // behind in the sync bucket. Returns nothing.
    async function storageRemove(key) {
      const countObj = await backend.get(`${key}:count`);
      const count = countObj ? countObj[`${key}:count`] : undefined;
      if (count === undefined || count === null) return;
      const chunkKeys = [];
      // Same "figure out every chunk key name" logic as storageGet,
      // but here the keys are collected so they can all be removed.
      for (let i = 0; i < count; i++) {
        chunkKeys.push(`${key}:${i}`);
      }
      await backend.remove([...chunkKeys, `${key}:count`]);
    }

    // Writes to the same key are chained: two overlapping writes would
    // otherwise interleave chunk sets and orphan-GC removes and leave a
    // profile with missing chunks (which then reads back as null).
    const writeChains = new Map();
    function storageSet(key, obj) {
      const prev = writeChains.get(key) || Promise.resolve();
      const run = prev.catch(() => {}).then(() => storageSetUnlocked(key, obj));
      writeChains.set(key, run);
      const cleanup = () => {
        if (writeChains.get(key) === run) writeChains.delete(key);
      };
      run.then(cleanup, cleanup);
      return run;
    }

    return { storageSet, storageGet, storageRemove };
  }

  // Wraps the real chrome.storage.sync callback-based API in Promises so
  // the async/await code above can use it directly. This is the only
  // place chrome.storage.sync is referenced for chunked reads/writes.
  // Rejects on chrome.runtime.lastError instead of silently resolving.
  function promisifyChrome(fn) {
    return (arg) =>
      new Promise((resolve, reject) => {
        try {
          fn(arg, (result) => {
            try {
              const err =
                typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.lastError;
              if (err) reject(new Error(err.message || "chrome.storage error"));
              else resolve(result);
            } catch (e) {
              reject(e);
            }
          });
        } catch (e) {
          reject(e);
        }
      });
  }
  const defaultBackend =
    typeof chrome !== "undefined" && chrome.storage && chrome.storage.sync
      ? {
          get: promisifyChrome((keys, cb) => chrome.storage.sync.get(keys, cb)),
          set: promisifyChrome((obj, cb) => chrome.storage.sync.set(obj, cb)),
          remove: promisifyChrome((keys, cb) => chrome.storage.sync.remove(keys, cb)),
          getBytesInUse: promisifyChrome((keys, cb) =>
            chrome.storage.sync.getBytesInUse(keys, cb)
          ),
        }
      : null;
  // Create one shared storage instance bound to the real Chrome backend
  // as soon as this file loads. Stays null when chrome.storage isn't
  // available (e.g. this file loaded outside an extension context, such
  // as a Node test), so callers must use createStorage() with a mock
  // backend in that situation instead.
  const defaultInstance =
    typeof chrome !== "undefined" && chrome.storage && defaultBackend
      ? createStorage(defaultBackend)
      : null;

  function chromeOp(op, arg) {
    return new Promise((resolve, reject) => {
      try {
        chrome.storage.sync[op](arg, (result) => {
          const err = chrome.runtime && chrome.runtime.lastError;
          if (err) reject(new Error(err.message || ("chrome.storage.sync." + op + " failed")));
          else resolve(result);
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  // Returns the array of {id, name} entries for every profile the user
  // has saved, read from the small "profileIndex" list. Falls back to
  // chunked storage if the direct write ever exceeds the 8KB single-item
  // limit (large profile counts).
  async function listProfileIds() {
    try {
      const idx = await chromeOp("get", "profileIndex");
      if (idx && Array.isArray(idx.profileIndex)) return idx.profileIndex;
    } catch (e) {}
    try {
      if (defaultInstance) {
        const chunked = await defaultInstance.storageGet("profileIndexChunked");
        if (Array.isArray(chunked)) return chunked;
      }
    } catch (e) {}
    return [];
  }

  // Adds a new {id, name} entry to the profile index, or updates the
  // name in place if that id is already listed. Used so the popup/options
  // UI can show a picker of saved profiles without loading every full
  // profile just to read its name.
  async function saveProfileIndexEntry(id, name) {
    let current = [];
    try {
      const idx = await chromeOp("get", "profileIndex");
      current = (idx && idx.profileIndex) || [];
    } catch (e) {
      current = [];
    }
    const existingIndex = current.findIndex((entry) => entry.id === id);
    let updated;
    if (existingIndex >= 0) {
      updated = current.slice();
      updated[existingIndex] = { id, name };
    } else {
      updated = current.concat([{ id, name }]);
    }
    try {
      await chromeOp("set", { profileIndex: updated });
    } catch (e) {
      // Fall back to chunked storage when the index itself gets large.
      if (defaultInstance) await defaultInstance.storageSet("profileIndexChunked", updated);
      else throw e;
    }
  }

  // Removes the entry matching `id` from the profile index (used when a
  // profile is deleted, so it stops showing up in profile pickers).
  async function removeProfileIndexEntry(id) {
    let current = [];
    try {
      const idx = await chromeOp("get", "profileIndex");
      current = (idx && idx.profileIndex) || [];
    } catch (e) {
      current = [];
    }
    const updated = current.filter((entry) => entry.id !== id);
    try {
      await chromeOp("set", { profileIndex: updated });
    } catch (e) {}
    try {
      if (defaultInstance) await defaultInstance.storageSet("profileIndexChunked", updated);
    } catch (e) {}
  }

  // Public surface of this file: everything else in the extension reaches
  // chunked storage only through these members. storageSet/Get/Remove are
  // bound to the real chrome.storage.sync backend via defaultInstance; they
  // are undefined when no chrome.storage is available (see defaultInstance
  // above), so non-extension callers should use createStorage(mockBackend).
  core.storage = {
    QuotaExceededError,
    createStorage,
    storageSet: defaultInstance ? defaultInstance.storageSet : undefined,
    storageGet: defaultInstance ? defaultInstance.storageGet : undefined,
    storageRemove: defaultInstance ? defaultInstance.storageRemove : undefined,
    listProfileIds,
    saveProfileIndexEntry,
    removeProfileIndexEntry,
  };
})(globalThis);

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.__Ratio;
}
