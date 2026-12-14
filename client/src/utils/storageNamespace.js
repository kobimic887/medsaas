// Production and staging share an origin. Staging must never import an
// unprefixed session, even when the user has no staging token yet.
export const STORAGE_NAMESPACE_PREFIX = "pxstg__";

const installed = new WeakSet();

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
