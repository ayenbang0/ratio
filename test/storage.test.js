'use strict';

// -----------------------------------------------------------------------------
// storage.test.js
//
// This file tests core/storage.js: a thin wrapper around chrome.storage.sync
// that adds automatic chunking (chrome.storage.sync rejects any single item
// larger than 8192 bytes, but user profiles with many rules/categories can
// easily exceed that) and a total-size quota check that fails fast with a
// clear QuotaExceededError instead of letting a partial, corrupt write reach
// chrome.storage. Getting this wrong would mean either silently losing data
// (profile writes that get rejected by the real API without the app
// noticing) or leaving storage in a half-written state. These tests prove
// the round-trip (large object out, same object back) and the quota-guard
// behavior (reject cleanly, write nothing) both work correctly.
// -----------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');

require('../src/core/storage.js');

// See composer.test.js for why `core` is read off globalThis.__Ratio:
// these files are loaded as plain <script> tags with no module system, so
// each core/*.js file attaches its exports to this shared global namespace
// instead of using module.exports.
const { core } = globalThis.__Ratio;

// Builds a fake in-memory implementation of the chrome.storage.sync backend
// (get/set/remove/getBytesInUse) backed by a plain Map. A fake is necessary
// here rather than testing against the real chrome.storage API because:
//   1) these tests run under plain Node (via `node:test`), not inside a
//      Chrome extension context, so the real chrome.* APIs don't exist at
//      all in this process;
//   2) even if they did, the real API is asynchronous, rate-limited, and
//      persists to disk/sync across the network, which would make tests
//      slow, flaky, and stateful between runs;
//   3) `byteCapOverride` lets a test force getBytesInUse() to report an
//      artificially high value, deterministically simulating "storage is
//      almost full" without actually writing hundreds of KB of data.
function makeFakeBackend(byteCapOverride) {
  const map = new Map();
  return {
    // Exposed so tests could inspect the raw backing store directly if
    // needed (e.g. to assert chunk keys were written), mirroring how the
    // real chrome.storage.sync.get supports both a single string key and an
    // array of keys.
    _map: map,
    async get(keys) {
      if (typeof keys === 'string') return map.has(keys) ? { [keys]: map.get(keys) } : {};
      const out = {};
      for (const k of keys) if (map.has(k)) out[k] = map.get(k);
      return out;
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) map.set(k, v);
    },
    async remove(keys) {
      const arr = Array.isArray(keys) ? keys : [keys];
      for (const k of arr) map.delete(k);
    },
    // Real chrome.storage.sync.getBytesInUse() reports how much of the
    // quota is currently used; here it's stubbed to return a fixed,
    // test-controlled number so storage.js's quota-guard logic can be
    // exercised deterministically (0 = "plenty of room", a large number =
    // "storage is essentially full").
    async getBytesInUse() {
      return byteCapOverride !== undefined ? byteCapOverride : 0;
    },
  };
}

// Simulates saving a profile with hundreds of rules — realistic for a power
// user with many categories/keywords — whose JSON serialization exceeds the
// 8192 byte limit chrome.storage.sync enforces per individual item. Proves
// storage.js transparently splits the object into multiple chunked storage
// entries on write and reassembles the exact original object on read, so
// callers never need to know chunking happens at all.

test('storageSet/storageGet: round-trips an object larger than the 8192 byte single-item limit via chunking', async () => {
  const storage = core.storage.createStorage(makeFakeBackend(0));
  const obj = {
    rules: Array.from({ length: 500 }, (_, i) => ({ type: 'keyword', value: 'keyword-number-' + i })),
  };
  assert.ok(JSON.stringify(obj).length > 8192);

  await storage.storageSet('big', obj);
  const got = await storage.storageGet('big');

  assert.deepStrictEqual(got, obj);
});

// Simulates a user whose profile is so large it would exceed chrome.sync's
// total storage cap (simulated here via a getBytesInUse() stub reporting
// the storage as already full). Proves storage.js checks the estimated
// total size up front and rejects with a specific, catchable
// QuotaExceededError *before* attempting any writes — critically, nothing
// gets written at all, so a rejected save can't leave storage in a
// half-updated, corrupted state that silently loses part of a profile.
test('storageSet: rejects with QuotaExceededError and writes nothing when the estimated size exceeds the total storage cap', async () => {
  const storage2 = core.storage.createStorage(makeFakeBackend(102400));

  await assert.rejects(() => storage2.storageSet('x', { a: 1 }), core.storage.QuotaExceededError);

  const got2 = await storage2.storageGet('x');
  assert.strictEqual(got2, null);
});

// If this fails: storageRemove trusts a corrupt chunk count and tries to
// build/remove billions of keys (hang/OOM on profile delete after a torn
// write); it must do bounded work and just clear the count key.
test('storageRemove: corrupt oversized chunk count removes only the count key without hanging', async () => {
  const backend = makeFakeBackend(0);
  backend._map.set('x:count', 1000000000);
  backend._map.set('x:0', 'junk');
  const storage = core.storage.createStorage(backend);
  await storage.storageRemove('x');
  assert.equal(backend._map.has('x:count'), false);
});

// If this fails: shrinking a stored value leaves orphan chunks behind,
// permanently wasting sync quota until the bucket falsely reports full.
test('storageSet: shrinking a value garbage-collects orphan chunks', async () => {
  const backend = makeFakeBackend(0);
  const storage = core.storage.createStorage(backend);
  await storage.storageSet('k', { v: 'x'.repeat(30000) });
  assert.ok([...backend._map.keys()].some((k) => k === 'k:2'));
  await storage.storageSet('k', { v: 'y' });
  assert.deepStrictEqual(await storage.storageGet('k'), { v: 'y' });
  assert.ok([...backend._map.keys()].every((k) => k === 'k:0' || k === 'k:count'));
});

// If this fails: transient write throttles get misreported as "storage
// full", so the UI shows a quota banner instead of retrying.
test('storageSet: non-quota backend errors propagate as-is, not as QuotaExceededError', async () => {
  const backend = makeFakeBackend(0);
  backend.set = async () => { throw new Error('MAX_WRITE_OPERATIONS throttled'); };
  const storage = core.storage.createStorage(backend);
  await assert.rejects(() => storage.storageSet('k', { a: 1 }), /throttled/);
});

// Builds a stub global.chrome whose sync area is a plain object, so the
// profile-index helpers (which talk to chrome.storage directly) run under
// Node. Restores globals via the returned function.
function stubChromeSync() {
  const mem = {};
  const prev = globalThis.chrome;
  globalThis.chrome = {
    runtime: {},
    storage: {
      sync: {
        get: (keys, cb) => {
          const out = {};
          for (const k of Array.isArray(keys) ? keys : [keys]) if (k in mem) out[k] = mem[k];
          cb(out);
        },
        set: (obj, cb) => { Object.assign(mem, obj); cb(); },
        remove: (keys, cb) => {
          for (const k of Array.isArray(keys) ? keys : [keys]) delete mem[k];
          cb();
        },
      },
    },
  };
  return () => {
    if (prev === undefined) delete globalThis.chrome;
    else globalThis.chrome = prev;
  };
}

// If this fails: the popup's profile picker loses entries (save reads a
// stale direct copy while the live index overflowed to chunked storage).
test('profile index: save/list/remove round-trips entries and renames in place', async () => {
  const restore = stubChromeSync();
  try {
    await core.storage.saveProfileIndexEntry('id1', 'One');
    await core.storage.saveProfileIndexEntry('id2', 'Two');
    await core.storage.saveProfileIndexEntry('id1', 'One Renamed');
    assert.deepStrictEqual(await core.storage.listProfileIds(), [
      { id: 'id1', name: 'One Renamed' },
      { id: 'id2', name: 'Two' },
    ]);
    await core.storage.removeProfileIndexEntry('id2');
    assert.deepStrictEqual(await core.storage.listProfileIds(), [{ id: 'id1', name: 'One Renamed' }]);
  } finally {
    restore();
  }
});
