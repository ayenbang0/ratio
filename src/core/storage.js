/**
 * storage.js — the ONLY file talking to chrome.storage.sync. Chrome caps
 * each item at 8KB and the whole sync bucket at 100KB, so large profiles
 * are split into ~6KB chunks (`key:0`, `key:1`, ... plus `key:count`) and
 * reassembled on read. Everything else persists via core.storage, never
 * chrome.storage directly, so chunking stays in exactly one place.
 *
 * Preconditions: createStorage takes `{get,set,remove,getBytesInUse}`
 * with chrome.storage.sync semantics. Postconditions: storageSet resolves
 * once fully written (writes to one key are chained, so overlapping
 * writes can't interleave chunks); storageGet resolves to the stored
 * object or null (missing/corrupt reads null, never throw); storageRemove
 * clears every key for the entry. Throws: storageSet throws
 * QuotaExceededError before writing anything when the write would exceed
 * the 100KB bucket (callers show a "storage full" banner); anything else
 * (circular objects, context-invalidated backends) propagates loudly.
 */
(function (global) {
  const ns = (global.__Ratio = global.__Ratio || {});
  const core = (ns.core = ns.core || {});

  class QuotaExceededError extends Error {}

  // Chrome quota constants: 8192 bytes per item, 102400 total.
  // Chunks stay at 6000 UTF-8 bytes (measured as chrome counts the stored
  // string) so non-ASCII/quote-heavy JSON never breaches the per-item cap.
  const CHUNK_BYTES = 6000;
  const MAX_CHUNKS = 64; // sanity cap: 64 * 6KB already exceeds the bucket
  const TOTAL_QUOTA = 102400;

  const textEncoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

  // Real UTF-8 length (what chrome counts), with a manual fallback for
  // runtimes without TextEncoder.
  function byteLength(str) {
    if (textEncoder) return textEncoder.encode(str).length;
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
    // Valid chunk count, or 0 when missing/corrupt (reads then miss).
    async function readCount(key) {
      const countObj = await backend.get(`${key}:count`);
      const count = countObj ? countObj[`${key}:count`] : undefined;
      if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > MAX_CHUNKS) {
        return 0;
      }
      return count;
    }

    // Raw concatenated chunk string, or null when anything is off
    // (missing chunks, non-string part, oversized count). Corrupt count
    // values (e.g. 1e9 from a torn write) return null WITHOUT allocating
    // that many keys — readCount caps them first.
    async function readRaw(key) {
      const count = await readCount(key);
      if (!count) return null;
      const chunkKeys = [];
      for (let i = 0; i < count; i++) chunkKeys.push(`${key}:${i}`);
      const chunkObj = await backend.get(chunkKeys);
      let serialized = "";
      for (let i = 0; i < count; i++) {
        const part = chunkObj[`${key}:${i}`];
        if (typeof part !== "string") return null;
        serialized += part;
      }
      return serialized;
    }

    async function storageSetUnlocked(key, obj) {
      const serialized = JSON.stringify(obj);
      // Split by code point (never cutting a surrogate pair), counting the
      // bytes chrome will actually store (`"` and `\` cost double once the
      // chunk string itself is JSON-encoded).
      const chunks = [];
      let cur = "";
      let curBytes = 0;
      for (const ch of serialized) {
        const cp = ch.codePointAt(0);
        let b = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
        if (ch === '"' || ch === "\\") b *= 2;
        if (curBytes + b > CHUNK_BYTES) {
          chunks.push(cur);
          cur = "";
          curBytes = 0;
        }
        cur += ch;
        curBytes += b;
      }
      if (cur || chunks.length === 0) chunks.push(cur);
      const payload = {};
      chunks.forEach((chunk, i) => {
        payload[`${key}:${i}`] = chunk;
      });
      payload[`${key}:count`] = chunks.length;

      // Fail BEFORE writing when the bucket can't hold it: subtract the old
      // value so overwrites don't double-count. Old-size reads can fail on
      // a torn/context-invalidated backend; warn and assume 0 (fail-safe
      // toward rejecting, never toward an over-quota write).
      const currentUsage = await backend.getBytesInUse(null);
      let oldSize = 0;
      let oldCount = 0;
      try {
        const oldSerialized = await readRaw(key);
        if (oldSerialized !== null) {
          oldSize = byteLength(oldSerialized);
          oldCount = await readCount(key);
        }
      } catch (e) {
        console.warn(`[Ratio] storage: old-size read for "${key}" failed, assuming 0`, e);
      }
      const newSize = byteLength(serialized);
      const overhead = Object.keys(payload).reduce((s, k) => s + byteLength(k) + 8, 0);
      if (currentUsage - oldSize + newSize + overhead > TOTAL_QUOTA) {
        throw new QuotaExceededError("Storage limit reached");
      }
      try {
        await backend.set(payload);
      } catch (e) {
        // Only byte quotas mean "full"; throttles (MAX_WRITE_OPERATIONS_*)
        // pass through so callers can retry.
        if (e && /QUOTA_BYTES/.test(String(e.message || e))) {
          throw new QuotaExceededError("Storage limit reached");
        }
        throw e;
      }
      // GC orphan chunks when the new value uses fewer chunks (shrink from
      // 5 to 2 leaves 3,4 stale). Best-effort: a failed cleanup only
      // wastes quota, so warn and leave storage consistent.
      if (oldCount > chunks.length) {
        try {
          const staleKeys = [];
          for (let i = chunks.length; i < oldCount; i++) staleKeys.push(`${key}:${i}`);
          if (staleKeys.length) await backend.remove(staleKeys);
        } catch (e) {
          console.warn(`[Ratio] storage: orphan-chunk cleanup for "${key}" failed`, e);
        }
      }
    }

    async function storageGet(key) {
      const serialized = await readRaw(key);
      if (serialized === null) return null;
      try {
        return JSON.parse(serialized);
      } catch (e) {
        console.warn(`[Ratio] storage: corrupt JSON under "${key}", returning null`);
        return null;
      }
    }

    // Removes every numbered chunk plus the count marker. A corrupt count
    // removes just the count key (bounded work) instead of allocating a
    // key array from garbage.
    async function storageRemove(key) {
      const count = await readCount(key);
      if (!count) {
        await backend.remove([`${key}:count`]);
        return;
      }
      const chunkKeys = [];
      for (let i = 0; i < count; i++) chunkKeys.push(`${key}:${i}`);
      await backend.remove([...chunkKeys, `${key}:count`]);
    }

    // Overlapping writes to one key are chained: concurrent chunk sets
    // would otherwise interleave and orphan-GC each other's chunks,
    // leaving missing chunks that read back as null.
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

  // chrome.storage.sync is callback-based; this promisifies it and rejects
  // on chrome.runtime.lastError instead of resolving undefined. The try
  // covers both a throwing chrome API and a callback that itself throws.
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
  // Shared instance bound to the real backend; null outside an extension
  // context (Node tests), where callers use createStorage(mockBackend).
  const defaultInstance =
    typeof chrome !== "undefined" && chrome.storage && defaultBackend
      ? createStorage(defaultBackend)
      : null;

  // Profile-index helpers below run through this (dynamic lookup so tests
  // can stub global chrome); rejects when chrome.storage is unavailable.
  function chromeOp(op, arg) {
    return promisifyChrome((a, cb) => chrome.storage.sync[op](a, cb))(arg);
  }

  // Reads the [{id, name}] profile index: the small direct key first, then
  // the chunked overflow large indexes fall back to. One shared reader so
  // save/remove can never act on a stale direct copy while the live index
  // sits in chunked storage (that wiped chunked entries on the next save).
  // Missing chrome/unreadable data yields [] (fresh-install equivalent).
  async function readProfileIndex() {
    try {
      const idx = await chromeOp("get", "profileIndex");
      if (idx && Array.isArray(idx.profileIndex)) return idx.profileIndex;
    } catch (e) {
      // No chrome.storage here (or context invalidated): try chunked below.
    }
    try {
      if (defaultInstance) {
        const chunked = await defaultInstance.storageGet("profileIndexChunked");
        if (Array.isArray(chunked)) return chunked;
      }
    } catch (e) {
      console.warn("[Ratio] storage: profile index read failed, using []", e);
    }
    return [];
  }

  async function listProfileIds() {
    return readProfileIndex();
  }

  async function saveProfileIndexEntry(id, name) {
    const current = await readProfileIndex();
    const existingIndex = current.findIndex((entry) => entry && entry.id === id);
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
      // Direct write over the 8KB item cap (huge index): overflow to chunks.
      if (defaultInstance) await defaultInstance.storageSet("profileIndexChunked", updated);
      else throw e;
    }
  }

  async function removeProfileIndexEntry(id) {
    const current = await readProfileIndex();
    const updated = current.filter((entry) => entry && entry.id !== id);
    try {
      await chromeOp("set", { profileIndex: updated });
    } catch (e) {
      console.warn(`[Ratio] storage: direct profile-index write failed during remove of "${id}"`, e);
    }
    try {
      if (defaultInstance) await defaultInstance.storageSet("profileIndexChunked", updated);
    } catch (e) {
      console.warn(`[Ratio] storage: chunked profile-index write failed during remove of "${id}"`, e);
    }
  }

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
