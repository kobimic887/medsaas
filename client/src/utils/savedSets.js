// Saved result sets: what Home stores, and how a saved set is reopened.
//
// A set is a snapshot of the search that produced the visible rows plus the
// identities of the checked rows ({ id, collection }, in result order). Prices,
// offers, scores and result structures are never stored: reopening runs the
// search again and shows whatever the collection returns now.
//
// Index row ids are reassigned when an index is rebuilt, so every saved row also
// carries a short check of its code and structure (query.rowChecks). A row is
// reselected only when its check still matches. Codes (query.rowLabels) are for
// display and may be omitted; checks never are.
// The server contract is server/utils/workspace.js.
import { OWNED_SEARCH_MODES, collectionLabel, collectionsForSource, isMultiSource } from './ownedSearch.js';

export const SET_ROWS_MAX = 500;
export const SET_NAME_MAX = 80;
export const SET_NOTE_MAX = 2000;
// Server bounds: 20,000 bytes per query, 200 entries per array, 2,000 characters per text.
const QUERY_BYTES_MAX = 20_000;
const QUERY_TEXT_MAX = 2_000;
const LABEL_CHUNK = 200;
const CHECK_LENGTH = 7;
const CHECKS_PER_TEXT = 250;
// Largest "Per page" choice; pages stay inside the API's offset 0–900 window.
export const REOPEN_PAGE_SIZE = 50;
export const REOPEN_MAX_PAGES = 19;

const usable = (value) => value !== undefined && value !== null && String(value).trim() !== '' && value !== 'N/A';

/** Stable identity of a result row: the index row id, because display codes can repeat. */
export function savedRowIdentity(row) {
  if (row?.isStockRow) return usable(row.stockRowId) ? { id: String(row.stockRowId), collection: 'stock' } : null;
  if (row?.isMacrocycleRow) {
    return usable(row.macrocycleRowId) && row.macrocycleSource ? { id: String(row.macrocycleRowId), collection: row.macrocycleSource } : null;
  }
  if (row?.isOpenRow) return usable(row.chemblId) ? { id: String(row.chemblId), collection: 'open' } : null;
  return null;
}

const rowCode = (row) => {
  const code = row?.isStockRow ? row.stockCode : row?.isMacrocycleRow ? row.macrocycleCode : row?.chemblId;
  return usable(code) ? String(code) : '';
};

/** 36-bit check of a row's code and exact structure (cyrb53, not a secret). */
export function savedRowCheck(row) {
  // A ChEMBL id is already durable; its structure text may be restyled upstream.
  const text = row?.isOpenRow ? rowCode(row) : `${rowCode(row)}\n${row?.SMILES_STRING || ''}`;
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36).padStart(11, '0').slice(-CHECK_LENGTH);
}
const rowKey = ({ collection, id }) => `${collection}:${id}`;

/**
 * Freeze what "Save" will store. `resultQuery` is the search that returned the
 * rows, not the form, which may have been edited since.
 */
export function buildSetDraft(resultQuery, loadedRows, isSelected) {
  const rows = [];
  const labels = [];
  const checks = [];
  const seen = new Set();
  let skipped = 0;
  loadedRows.forEach((row, index) => {
    if (!isSelected(row, index)) return;
    const identity = savedRowIdentity(row);
    if (!identity) { skipped += 1; return; }
    if (seen.has(rowKey(identity))) return;
    seen.add(rowKey(identity));
    rows.push(identity);
    labels.push(rowCode(row));
    checks.push(savedRowCheck(row));
  });
  return { query: { ...resultQuery, loaded: loadedRows.length }, rows, labels, checks, skipped };
}

const chunk = (items, size) => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
const fits = (query) => new TextEncoder().encode(JSON.stringify(query)).length <= QUERY_BYTES_MAX;

/**
 * What saving a draft would store, checked against the server bounds first.
 * `error` means it cannot be saved as chosen; nothing is ever cut to fit.
 * `labelsOmitted` means only the display codes were left out.
 */
export function planSet(draft, includeRows = true) {
  const rows = includeRows ? draft.rows : [];
  const query = { ...draft.query };
  const plan = { query, rows, labelsOmitted: false, error: '' };
  if (rows.length > SET_ROWS_MAX) return { ...plan, error: `A set holds at most ${SET_ROWS_MAX} compounds. Uncheck some, or save only the search.` };
  if (query.queries?.some((text) => text.length > QUERY_TEXT_MAX)) return { ...plan, error: `A query is longer than ${QUERY_TEXT_MAX} characters, so this search cannot be saved.` };
  if (!fits(query)) return { ...plan, error: 'These queries are too long to save together. Search with fewer or shorter queries, then save again.' };
  if (!rows.length) return plan;
  query.rowChecks = chunk(draft.checks, CHECKS_PER_TEXT).map((part) => part.join(''));
  if (!fits(query)) return { ...plan, error: 'These queries and compounds are too large to save together. Uncheck some compounds, or save only the search.' };
  const labelled = { ...query, rowLabels: chunk(draft.labels, LABEL_CHUNK) };
  return fits(labelled) ? { ...plan, query: labelled } : { ...plan, labelsOmitted: true };
}

/** POST body for a draft. Throws instead of storing less than was asked for. */
export function setPayload(draft, { name, note = '', projectId = null, includeRows = true }) {
  const { query, rows, error } = planSet(draft, includeRows);
  if (error) throw new Error(error);
  return { name: name.trim(), note, projectId: projectId || null, query, rows };
}

/** Display code of each saved row, or '' when only its identity was stored. */
export function savedRowLabels(set) {
  const labels = Array.isArray(set?.query?.rowLabels) ? set.query.rowLabels.flat() : [];
  return (set?.rows || []).map((_row, index) => (typeof labels[index] === 'string' ? labels[index] : ''));
}

/** Stored check of each saved row, or '' when there is none. */
function savedRowChecks(set) {
  const stored = set?.query?.rowChecks;
  const text = Array.isArray(stored) ? stored.join('') : '';
  const complete = text.length === (set?.rows || []).length * CHECK_LENGTH;
  return (set?.rows || []).map((_row, index) => (complete ? text.slice(index * CHECK_LENGTH, (index + 1) * CHECK_LENGTH) : ''));
}

export const describeSavedRow = ({ id, collection, label }) => `${label || `Row ${id}`} (${collection === 'open' ? 'ChEMBL' : collectionLabel(collection)})`;

/** True when the stored query is one Home can fill in and run. */
export function isRunnableQuery(query) {
  if (!query || typeof query !== 'object') return false;
  const sourceKnown = ['stock', 'both', 'real', 'virtual', 'open'].includes(query.source)
    || (isMultiSource(query.source) && collectionsForSource(query.source).length > 0);
  return sourceKnown && OWNED_SEARCH_MODES.some(({ value }) => value === query.mode)
    && Array.isArray(query.queries) && query.queries.length > 0
    && query.queries.every((entry) => typeof entry === 'string' && entry.trim() !== '');
}

/**
 * Find saved rows among loaded results. A returned row whose check differs (or
 * was never stored) may be another compound after an index rebuild: it is
 * reported as missing with `changed: true`, never selected.
 */
export function matchSavedRows(set, loadedRows) {
  const indexByKey = new Map();
  loadedRows.forEach((row, index) => {
    const identity = savedRowIdentity(row);
    if (identity && !indexByKey.has(rowKey(identity))) indexByKey.set(rowKey(identity), index);
  });
  const labels = savedRowLabels(set);
  const checks = savedRowChecks(set);
  const foundIndices = [];
  const missing = [];
  (set.rows || []).forEach((saved, position) => {
    const label = labels[position];
    const index = indexByKey.get(rowKey(saved));
    if (index === undefined) missing.push({ ...saved, label });
    else if (checks[position] !== savedRowCheck(loadedRows[index])) missing.push({ ...saved, label, changed: true });
    else foundIndices.push(index);
  });
  return { foundIndices, missing };
}

// One set chosen in History, handed to Home (which may not be mounted yet).
let queuedReopen = null;
export function queueSetReopen(set) { queuedReopen = set; }
export function takeQueuedSetReopen() {
  const set = queuedReopen;
  queuedReopen = null;
  return set;
}

/**
 * Decide the next step of "Run and reopen". Home executes the step; this stays
 * pure so every transition is testable.
 *
 * `reopen`: { set, phase, requestId, pageSize, pages }
 * `home`: the current render's search state. `requestId` changes whenever a
 * search is started or invalidated, so any user action supersedes the reopen.
 */
export function nextReopenStep(reopen, home) {
  if (reopen.requestId !== home.requestId) return { action: 'cancel' };
  if (reopen.phase === 'done' || reopen.phase === 'failed') return { action: 'idle' };
  if (reopen.pageSize !== home.pageSize) return { action: 'cancel' };
  // Let the restored form commit, so availability checks it started are visible.
  if (reopen.phase === 'preparing') return { action: 'prepare' };
  if (reopen.phase === 'waiting') {
    if (home.availability === 'loading') return { action: 'wait' };
    if (home.availability !== 'available') return { action: 'fail', reason: home.unavailableReason || 'This collection is not available right now.' };
    if (!home.formMatches) return { action: 'fail', reason: 'The search form no longer matches the saved search, or its saved method is not available now.' };
    return { action: 'run' };
  }
  if (home.searchLoading || home.topLoading) return { action: 'wait' };
  if (!home.searchActive) return { action: 'fail', reason: home.searchError || 'The search did not finish.' };
  const { foundIndices, missing } = matchSavedRows(reopen.set, home.rows);
  const depth = Number(reopen.set.query?.loaded) || 0;
  // Saved rows can sit below the first page. Read down to the depth that was
  // loaded when the set was saved before calling anything missing.
  if (missing.some(({ changed }) => !changed) && home.hasMore && !home.searchError && home.rows.length < depth && reopen.pages < REOPEN_MAX_PAGES) return { action: 'more' };
  return { action: 'finish', foundIndices, missing, loaded: home.rows.length, hasMore: home.hasMore, pageError: home.searchError || '' };
}
