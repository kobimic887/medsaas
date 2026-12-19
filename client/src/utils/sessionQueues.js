// Zero-dependency in-memory handoff queues shared across SearchHistory, savedSets,
// CommandPalette, and auth lifecycle cleanup. Keeping these separate from
// chemistry/search modules ensures the startup bundle never pulls in savedSets or
// ownedSearch just to clear queues on logout or cross-tab account switches.

export const RECORDED_EVENT = 'pyxis:compound-search-recorded';
export const SAVED_SEARCH_QUEUED_EVENT = 'pyxis:saved-search-queued';

let queuedSavedSearch = null;
let queuedSetReopen = null;

export function queueSavedSearchRestore(entry) {
  queuedSavedSearch = entry;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SAVED_SEARCH_QUEUED_EVENT));
}

export function takeQueuedSavedSearch() {
  const entry = queuedSavedSearch;
  queuedSavedSearch = null;
  return entry;
}

export function clearQueuedSavedSearch() {
  queuedSavedSearch = null;
}

export function queueSetReopen(set) {
  queuedSetReopen = set;
}

export function takeQueuedSetReopen() {
  const set = queuedSetReopen;
  queuedSetReopen = null;
  return set;
}

export function clearSessionHandoffQueues() {
  queuedSavedSearch = null;
  queuedSetReopen = null;
}
