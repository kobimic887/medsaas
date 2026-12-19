// Production and staging share an origin. Staging must never import an
// unprefixed session, even when the user has no staging token yet.
export const STORAGE_NAMESPACE_PREFIX = "pxstg__";

const installed = new WeakSet();

export function scopedStorageKey(name, isStaging = false) {
  return isStaging ? STORAGE_NAMESPACE_PREFIX + String(name) : String(name);
}

/**
 * Match a browser `StorageEvent.key` (which is always raw/unwrapped) against
 * bare logical keys while respecting the production vs staging namespace split.
 * `eventKey === null` indicates `localStorage.clear()` and always returns true
 * so callers can re-read their scoped snapshot and verify whether anything changed.
 */
export function matchStorageEventKey(eventKey, targetKeys, { isStaging = false } = {}) {
  if (eventKey === null) return true;
  if (typeof eventKey !== "string") return false;
  let bareKey = eventKey;
  if (isStaging) {
    if (!eventKey.startsWith(STORAGE_NAMESPACE_PREFIX)) return false;
    bareKey = eventKey.slice(STORAGE_NAMESPACE_PREFIX.length);
  } else if (eventKey.startsWith(STORAGE_NAMESPACE_PREFIX)) {
    return false;
  }
  return Array.isArray(targetKeys) ? targetKeys.includes(bareKey) : targetKeys.has(bareKey);
}

export function installStorageNamespace(StorageClass) {
  // Chromium treats defineProperty on a Storage instance as a string write
  // under e.g. "getItem", leaving the native method active. Both stores use
  // this document's Storage prototype. Other tabs keep their own prototype.
  const prototype = StorageClass.prototype;
  if (installed.has(prototype)) return;
  const { getItem, setItem, removeItem, key } = prototype;
  const scoped = (name) => STORAGE_NAMESPACE_PREFIX + String(name);

  // Keep native storage errors visible to callers (e.g. quota failures).
  // If method installation is denied, stop before auth can read root keys.
  Object.assign(prototype, {
    getItem(name) {
      return getItem.call(this, scoped(name));
    },
    setItem(name, value) {
      return setItem.call(this, scoped(name), value);
    },
    removeItem(name) {
      return removeItem.call(this, scoped(name));
    },
    clear() {
      // Removal can reorder the remaining keys. Snapshot before deleting.
      const owned = [];
      for (let i = 0; i < this.length; i += 1) {
        const name = key.call(this, i);
        if (name?.startsWith(STORAGE_NAMESPACE_PREFIX)) owned.push(name);
      }
      for (const name of owned) removeItem.call(this, name);
    },
  });
  installed.add(prototype);
}
