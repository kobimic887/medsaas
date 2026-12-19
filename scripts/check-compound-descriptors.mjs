import assert from 'node:assert/strict';
import {
  DESCRIPTOR_CACHE_LIMIT,
  DESCRIPTOR_ERROR_KINDS,
  calculateCompoundDescriptors,
  classifyDescriptorError,
  clearDescriptorRuntimeError,
  getDescriptorCacheVersion,
  getDescriptorRuntimeError,
  loadCompoundDescriptors,
  peekCompoundDescriptors,
  subscribeDescriptorRuntimeStatus,
} from '../client/src/utils/compoundDescriptors.js';

const json = JSON.stringify({ defaults: { atom: { z: 6, impHs: 0, chg: 0 } }, molecules: [{ atoms: [{ impHs: 4 }] }] });
let parsed = [];
let deleted = 0;
function fakeRdkit(costMs = 0) {
  return {
    get_mol: (smiles) => {
      parsed.push(smiles);
      const end = performance.now() + costMs;
      while (performance.now() < end) { /* simulate synchronous WASM work */ }
      return {
        is_valid: () => !smiles.startsWith('bad'),
        get_json: () => json,
        get_descriptors: () => JSON.stringify({ amw: 16.043, tpsa: 0 }),
        delete: () => { deleted++; },
      };
    },
  };
}
const counted = (rdkit) => {
  const loader = async () => { loader.calls++; return rdkit; };
  loader.calls = 0;
  return loader;
};
const loadAll = (keys, loader, options) => Promise.allSettled(keys.map((key) => loadCompoundDescriptors(key, loader, options)));
const keys = (prefix, length) => Array.from({ length }, (_, index) => `${prefix}-${index}`);

// A bulk load parses each structure once, yields to other tasks and isolates bad rows.
const rdkit = fakeRdkit(1);
const bulk = counted(rdkit);
const bulkKeys = [...keys('bulk', 100), 'bad-row', 'bulk-0'];
// Bun can drain MessageChannel tasks before setImmediate. Observe the scheduler
// handoff itself, rather than racing two unrelated task queues.
const originalScheduler = Object.getOwnPropertyDescriptor(globalThis, 'scheduler');
const checkpoints = [];
Object.defineProperty(globalThis, 'scheduler', {
  configurable: true,
  value: {
    yield: () => new Promise(resolve => setImmediate(() => {
      checkpoints.push(parsed.length);
      resolve();
    })),
  },
});
let results;
try {
  results = await loadAll(bulkKeys, bulk);
} finally {
  if (originalScheduler) Object.defineProperty(globalThis, 'scheduler', originalScheduler);
  else delete globalThis.scheduler;
}
assert.ok(checkpoints.some(count => count > 0 && count < parsed.length), 'bulk work must yield before finishing');
assert.equal(bulk.calls, 1);
assert.equal(parsed.length, 101);
assert.equal(deleted, 101);
assert.deepEqual(results.map((result) => result.status).filter((status) => status === 'rejected'), ['rejected']);
assert.equal(results[100].status, 'rejected');
assert.deepEqual(results[0].value, calculateCompoundDescriptors(rdkit, 'bulk-0'));
assert.equal(peekCompoundDescriptors('bulk-0'), results[0].value);
assert.equal(peekCompoundDescriptors('bad-row'), undefined);

// Failed rows and failed runtime loads are not cached.
parsed = [];
await loadAll(['bad-row'], bulk);
assert.deepEqual(parsed, ['bad-row']);
let attempts = 0;
const flaky = async () => { if (attempts++ === 0) throw new Error('offline'); return fakeRdkit(); };
assert.deepEqual((await loadAll(['retry-a', 'retry-b'], flaky)).map((result) => result.status), ['rejected', 'rejected']);
assert.deepEqual((await loadAll(['retry-a', 'retry-b'], flaky)).map((result) => result.status), ['fulfilled', 'fulfilled']);
const throwing = () => { throw new Error('no runtime'); };
assert.equal((await loadAll(['sync-throw'], throwing))[0].status, 'rejected');

// Rows that left the screen are dropped, but not when another caller still needs them.
parsed = [];
const gone = new AbortController();
const abandoned = loadAll(['gone-only', 'gone-shared'], counted(fakeRdkit()), { signal: gone.signal });
const exported = loadCompoundDescriptors('gone-shared');
gone.abort();
assert.deepEqual((await abandoned).map((result) => result.status), ['rejected', 'fulfilled']);
assert.equal((await exported).formula, 'CH4');
assert.deepEqual(parsed, ['gone-shared']);
assert.equal((await loadAll(['gone-only'], counted(fakeRdkit())))[0].status, 'fulfilled');

// The cache is bounded, keeps a full loaded list and evicts the least recently used row.
const small = counted(fakeRdkit());
await loadAll(keys('full', DESCRIPTOR_CACHE_LIMIT), small);
assert.ok(peekCompoundDescriptors('full-0'));
await loadAll(['full-0', 'one-more'], small);
assert.ok(peekCompoundDescriptors('full-0'));
assert.equal(peekCompoundDescriptors('full-1'), undefined);

// Error classification distinguishes permanent invalid structures from transient RDKit runtime failures.
const versionBefore = getDescriptorCacheVersion();
const mixedLoader = counted(fakeRdkit());
const [badRes, validRes] = await loadAll(['bad-classified', 'good-classified'], mixedLoader);
assert.equal(badRes.status, 'rejected');
assert.equal(classifyDescriptorError(badRes.reason), DESCRIPTOR_ERROR_KINDS.INVALID_STRUCTURE);
assert.equal(validRes.status, 'fulfilled');
assert.equal(getDescriptorCacheVersion(), versionBefore + 1, 'cache version advances only on cached successes');
// Cache hit must not advance cache version.
await loadCompoundDescriptors('good-classified', mixedLoader);
assert.equal(getDescriptorCacheVersion(), versionBefore + 1);

// Runtime failures publish to subscribers per loader, clear on recovery, and ignore all-aborted batches.
const observed = [];
let runtimeAttempts = 0;
const flakyTracked = async () => {
  runtimeAttempts += 1;
  if (runtimeAttempts === 1) throw new Error('WASM fetch failed');
  return fakeRdkit();
};
const unsub = subscribeDescriptorRuntimeStatus((msg) => observed.push(msg), flakyTracked);
try {
  const [failedRuntime] = await loadAll(['rt-a'], flakyTracked);
  assert.equal(failedRuntime.status, 'rejected');
  assert.equal(classifyDescriptorError(failedRuntime.reason), DESCRIPTOR_ERROR_KINDS.RUNTIME_UNAVAILABLE);
  assert.equal(getDescriptorRuntimeError(flakyTracked), 'WASM fetch failed');
  assert.deepEqual(observed, ['WASM fetch failed']);

  // Explicit clear + recovery clears runtime error and notifies subscribers.
  clearDescriptorRuntimeError(flakyTracked);
  assert.equal(getDescriptorRuntimeError(flakyTracked), '');
  const [recoveredRuntime] = await loadAll(['rt-a'], flakyTracked);
  assert.equal(recoveredRuntime.status, 'fulfilled');
  assert.equal(getDescriptorRuntimeError(flakyTracked), '');
} finally {
  unsub();
}

// An aborted batch whose loader rejects must not publish a spurious runtime error.
const abortedLoader = async () => {
  await new Promise((resolve) => setTimeout(resolve, 10));
  throw new Error('aborted batch network error');
};
const abortCtrl = new AbortController();
const abortedLoad = loadCompoundDescriptors('aborted-only-row', abortedLoader, { signal: abortCtrl.signal });
abortCtrl.abort();
const [abortedOutcome] = await Promise.allSettled([abortedLoad]);
assert.equal(abortedOutcome.status, 'rejected');
assert.equal(classifyDescriptorError(abortedOutcome.reason), 'abort');
assert.equal(getDescriptorRuntimeError(abortedLoader), '');

// Aborting cell/hook callers must never cancel a concurrent pinned CSV export sharing the same SMILES.
const csvLoader = counted(fakeRdkit(1));
const hookCtrl = new AbortController();
const csvKeys = keys('csv-shared', 25);
const hookPromise = loadAll(csvKeys, csvLoader, { signal: hookCtrl.signal });
const csvPromise = loadAll(csvKeys, csvLoader); // no signal => pinned
hookCtrl.abort();
const [hookOutcomes, csvOutcomes] = await Promise.all([hookPromise, csvPromise]);
assert.equal(hookOutcomes.length, 25);
assert.ok(csvOutcomes.every((entry) => entry.status === 'fulfilled' && entry.value.formula === 'CH4'), 'pinned CSV export must survive hook abort');

console.log('compound descriptor batching checks passed');
