// Lightweight non-React helpers for Home search history events, restore queue,
// and source display labels. Split out of SearchHistory.jsx so CommandPalette,
// WorkspacePanel, History, and auth cleanup never eagerly pull in the React UI
// component or Heroicons.

import { collectionsForSource } from './ownedSearch.js';

export {
  RECORDED_EVENT,
  SAVED_SEARCH_QUEUED_EVENT,
  clearQueuedSavedSearch,
  queueSavedSearchRestore,
  takeQueuedSavedSearch,
} from './sessionQueues.js';

const SOURCE_LABELS = Object.freeze({ both: 'RPX + VPX', open: 'ChEMBL' });
const COLLECTION_SHORT = Object.freeze({ stock: 'Stock', smallvirtual: 'Virtual', real: 'RPX', virtual: 'VPX' });

export function searchSourceLabel(source) {
  if (!source) return '';
  if (SOURCE_LABELS[source]) return SOURCE_LABELS[source];
  const collections = collectionsForSource(source);
  return collections.length ? collections.map((value) => COLLECTION_SHORT[value] || value).join(' + ') : String(source);
}
