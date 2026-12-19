// Workspace projects + saved result sets ("sets").
//
// A project is a research container (name, note, file/result links); a set is a
// saved search: an optional project assignment, a bounded JSON query and an
// ordered, de-duplicated list of result rows ({id, collection}).
//
// Rules encoded here (and enforced by both the Atlas and demo stores):
//   - every record is owned by BOTH user and company (conjunctive, like folding
//     history and Home search history),
//   - names are 1–80 chars, notes up to 2000, links are https or /dashboard/
//     paths only, rows are capped at 500 and de-duplicated by (collection, id),
//   - the saved query is plain JSON only: no $-prefixed/dotted keys, bounded
//     depth/keys/array lengths/size, and price/offer fields are never stored,
//   - a set needs either rows or a non-empty query (an empty rows array is a
//     valid saved search when a query is present),
//   - a project cannot be deleted while sets still reference it.
//
// Validation failures are 400 with a stable code; conflicts (limits, non-empty
// project) are 409. Neither is ever 401 — the client logs out on any same-origin
// 401.

import { buildOwnerFilter } from './foldHistory.js';

export const WORKSPACE_NAME_MAX = 80;
export const WORKSPACE_NOTE_MAX = 2000;
export const WORKSPACE_LINKS_MAX = 50;
export const WORKSPACE_LINK_LABEL_MAX = 120;
export const WORKSPACE_LINK_URL_MAX = 2000;
export const WORKSPACE_ROWS_MAX = 500;
export const WORKSPACE_ROW_ID_MAX = 512;
// Compact list preview: at most this many stored display codes per set.
export const WORKSPACE_SUMMARY_ROW_LABELS = 20;
export const WORKSPACE_QUERY_MAX_DEPTH = 6;
export const WORKSPACE_QUERY_MAX_KEYS = 100;
export const WORKSPACE_QUERY_MAX_ARRAY = 200;
export const WORKSPACE_QUERY_STRING_MAX = 2000;
export const WORKSPACE_QUERY_MAX_BYTES = 20000;
// Bounded per owner; creating beyond the cap is refused instead of silently
// deleting a researcher's saved work.
export const WORKSPACE_MAX_PROJECTS = 200;
export const WORKSPACE_MAX_SETS = 500;
export const WORKSPACE_COLLECTION = /^[a-z][a-z0-9_-]{0,39}$/;
const WORKSPACE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const UNSAFE_QUERY_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const INVALID_LINK_MESSAGE = 'Links must be https URLs or /dashboard/ paths.';

// Price/offer fields are product data, never saved-search state. Key
// normalisation ignores case and separators so "unitPrice", "min_price",
// "PRICE" and "offerAmount" are all dropped.
const PRICE_KEYS = [
  'price', 'pricing', 'offer', 'cost', 'amount', 'currenc', 'subtotal',
  'total', 'discount', 'quote', 'checkout', 'fee',
];
const normalizeKey = (key) => key.toLowerCase().replace(/[^a-z]/g, '');
const isPriceKey = (key) => {
  const k = normalizeKey(key);
  if (!k) return false;
  return PRICE_KEYS.some((banned) => k === banned || k.startsWith(banned) || k.endsWith(banned));
};

const invalid = (message, code = 'WORKSPACE_INVALID') =>
  Object.assign(new Error(message), { status: 400, code });
const conflict = (message, code) =>
  Object.assign(new Error(message), { status: 409, code });

/** Conjunctive user AND company filter; throws 401 only for a missing session. */
export function workspaceOwner(user) {
  const filter = buildOwnerFilter(user);
  if (!filter) throw Object.assign(new Error('Authentication required.'), { status: 401 });
  return filter;
}

export function normalizeWorkspaceId(value) {
  if (typeof value !== 'string' || !WORKSPACE_ID.test(value)) {
    throw invalid('Unknown record id.', 'WORKSPACE_ID_INVALID');
  }
  return value;
}

export function normalizeName(value) {
  if (typeof value !== 'string') throw invalid('A name is required.', 'WORKSPACE_NAME_REQUIRED');
  const name = value.trim();
  if (!name) throw invalid('A name is required.', 'WORKSPACE_NAME_REQUIRED');
  if (name.length > WORKSPACE_NAME_MAX) {
    throw invalid(`Name must be ${WORKSPACE_NAME_MAX} characters or fewer.`, 'WORKSPACE_NAME_TOO_LONG');
  }
  return name;
}

export function normalizeNote(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw invalid('A note must be text.', 'WORKSPACE_NOTE_INVALID');
  if (value.length > WORKSPACE_NOTE_MAX) {
    throw invalid(`A note must be ${WORKSPACE_NOTE_MAX} characters or fewer.`, 'WORKSPACE_NOTE_TOO_LONG');
  }
  return value;
}

const hasControlOrSpace = (value) => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
};

function normalizeLinkUrl(value) {
  if (typeof value !== 'string') throw invalid('A link needs a URL.', 'WORKSPACE_LINK_INVALID');
  const url = value.trim();
  if (!url || url.length > WORKSPACE_LINK_URL_MAX) {
    throw invalid('A link URL must be 1–2000 characters.', 'WORKSPACE_LINK_INVALID');
  }
  // Browsers strip tabs/newlines and treat "\" as "/" in URLs, so stored text
  // with them would not describe the destination it navigates to.
  if (hasControlOrSpace(url) || url.includes('\\')) {
    throw invalid('A link URL contains invalid characters.', 'WORKSPACE_LINK_INVALID');
  }
  // Internal result links only: /dashboard/... (never //host or other paths).
  if (url.startsWith('/dashboard/')) return url;
  if (!/^https:\/\/[^/]/i.test(url)) throw invalid(INVALID_LINK_MESSAGE, 'WORKSPACE_LINK_INVALID');
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw invalid(INVALID_LINK_MESSAGE, 'WORKSPACE_LINK_INVALID');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    !/[a-z0-9]/i.test(parsed.hostname || '')
  ) {
    throw invalid(INVALID_LINK_MESSAGE, 'WORKSPACE_LINK_INVALID');
  }
  return url;
}

export function normalizeLinks(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalid('Links must be an array.', 'WORKSPACE_LINKS_INVALID');
  if (value.length > WORKSPACE_LINKS_MAX) {
    throw invalid(`At most ${WORKSPACE_LINKS_MAX} links are allowed.`, 'WORKSPACE_LINKS_TOO_MANY');
  }
  return value.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw invalid('Each link needs a label and a URL.', 'WORKSPACE_LINK_INVALID');
    }
    const label = typeof entry.label === 'string' ? entry.label.trim() : '';
    if (!label || label.length > WORKSPACE_LINK_LABEL_MAX) {
      throw invalid(`A link label must be 1–${WORKSPACE_LINK_LABEL_MAX} characters.`, 'WORKSPACE_LINK_LABEL_INVALID');
    }
    return { label, url: normalizeLinkUrl(entry.url) };
  });
}

/** Ordered rows, de-duplicated by (collection, id). */
export function normalizeRows(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalid('Rows must be an array.', 'WORKSPACE_ROWS_INVALID');
  if (value.length > WORKSPACE_ROWS_MAX) {
    throw invalid(`A saved search can hold at most ${WORKSPACE_ROWS_MAX} rows.`, 'WORKSPACE_ROWS_TOO_MANY');
  }
  const seen = new Set();
  const rows = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw invalid('Each row needs an id and a collection.', 'WORKSPACE_ROW_INVALID');
    }
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!id || id.length > WORKSPACE_ROW_ID_MAX) {
      throw invalid(`A row id must be 1–${WORKSPACE_ROW_ID_MAX} characters.`, 'WORKSPACE_ROW_INVALID');
    }
    const collection = typeof entry.collection === 'string' ? entry.collection.trim() : '';
    if (!WORKSPACE_COLLECTION.test(collection)) {
      throw invalid('Unknown row collection.', 'WORKSPACE_ROW_INVALID');
    }
    const key = `${collection}\u0000${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ id, collection });
  }
  return rows;
}

function sanitizeQueryValue(value, depth) {
  if (value === null) return null;
  if (typeof value === 'string') {
    if (value.length > WORKSPACE_QUERY_STRING_MAX) {
      throw invalid(`Query text must be ${WORKSPACE_QUERY_STRING_MAX} characters or fewer.`, 'WORKSPACE_QUERY_INVALID');
    }
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw invalid('Query numbers must be finite.', 'WORKSPACE_QUERY_INVALID');
    return value;
  }
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    if (depth >= WORKSPACE_QUERY_MAX_DEPTH) throw invalid('Saved search query is nested too deeply.', 'WORKSPACE_QUERY_INVALID');
    if (value.length > WORKSPACE_QUERY_MAX_ARRAY) {
      throw invalid(`Query arrays are limited to ${WORKSPACE_QUERY_MAX_ARRAY} entries.`, 'WORKSPACE_QUERY_INVALID');
    }
    return value.map((entry) => sanitizeQueryValue(entry, depth + 1));
  }
  if (typeof value === 'object') {
    if (depth >= WORKSPACE_QUERY_MAX_DEPTH) throw invalid('Saved search query is nested too deeply.', 'WORKSPACE_QUERY_INVALID');
    const keys = Object.keys(value);
    if (keys.length > WORKSPACE_QUERY_MAX_KEYS) {
      throw invalid(`Query objects are limited to ${WORKSPACE_QUERY_MAX_KEYS} keys.`, 'WORKSPACE_QUERY_INVALID');
    }
    const clean = {};
    for (const key of keys) {
      // Mongo operator / dotted-path / prototype injection is refused, never
      // stripped silently: a client sending it has a bug we should surface as 400.
      if (
        key.startsWith('$') ||
        key.includes('.') ||
        key.includes('\u0000') ||
        UNSAFE_QUERY_KEYS.has(key)
      ) {
        throw invalid('Saved search query contains an unsupported key.', 'WORKSPACE_QUERY_INVALID');
      }
      if (isPriceKey(key)) continue; // offers/prices are never stored
      clean[key] = sanitizeQueryValue(value[key], depth + 1);
    }
    return clean;
  }
  throw invalid('Saved search query must contain plain JSON values.', 'WORKSPACE_QUERY_INVALID');
}

/** Bounded plain-JSON object; price/offer keys are dropped, unsafe keys refused. */
export function normalizeQuery(value) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('A saved search query must be a JSON object.', 'WORKSPACE_QUERY_INVALID');
  }
  const clean = sanitizeQueryValue(value, 0);
  if (Buffer.byteLength(JSON.stringify(clean), 'utf8') > WORKSPACE_QUERY_MAX_BYTES) {
    throw invalid('Saved search query is too large.', 'WORKSPACE_QUERY_TOO_LARGE');
  }
  return clean;
}

/** Optional project assignment: null/undefined clears it, otherwise a bounded id. */
export function normalizeProjectId(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !WORKSPACE_ID.test(value)) {
    throw invalid('Unknown project.', 'WORKSPACE_PROJECT_INVALID');
  }
  return value;
}

/** Full project payload (POST). */
export function normalizeProjectPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw invalid('A project payload is required.', 'WORKSPACE_INVALID');
  }
  return {
    name: normalizeName(payload.name),
    note: normalizeNote(payload.note),
    links: normalizeLinks(payload.links),
  };
}

/** Partial project payload (PATCH); at least one known field. */
export function normalizeProjectPatch(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw invalid('A project update is required.', 'WORKSPACE_INVALID');
  }
  const patch = {};
  if (payload.name !== undefined) patch.name = normalizeName(payload.name);
  if (payload.note !== undefined) patch.note = normalizeNote(payload.note);
  if (payload.links !== undefined) patch.links = normalizeLinks(payload.links);
  if (!Object.keys(patch).length) throw invalid('Nothing to update.', 'WORKSPACE_NOTHING_TO_UPDATE');
  return patch;
}

/** Full set payload (POST). A set needs rows or a non-empty query. */
export function normalizeSetPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw invalid('A saved search payload is required.', 'WORKSPACE_INVALID');
  }
  const set = {
    name: normalizeName(payload.name),
    note: normalizeNote(payload.note),
    projectId: normalizeProjectId(payload.projectId),
    query: normalizeQuery(payload.query),
    rows: normalizeRows(payload.rows),
  };
  if (!set.rows.length && !Object.keys(set.query).length) {
    throw invalid('A saved search needs rows or a query.', 'WORKSPACE_SET_EMPTY');
  }
  return set;
}

/** Partial set payload (PATCH); at least one known field. */
export function normalizeSetPatch(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw invalid('A saved search update is required.', 'WORKSPACE_INVALID');
  }
  const patch = {};
  if (payload.name !== undefined) patch.name = normalizeName(payload.name);
  if (payload.note !== undefined) patch.note = normalizeNote(payload.note);
  if (payload.projectId !== undefined) patch.projectId = normalizeProjectId(payload.projectId);
  if (payload.query !== undefined) patch.query = normalizeQuery(payload.query);
  if (payload.rows !== undefined) patch.rows = normalizeRows(payload.rows);
  if (!Object.keys(patch).length) throw invalid('Nothing to update.', 'WORKSPACE_NOTHING_TO_UPDATE');
  return patch;
}

/** True when a set still has content after a partial update. */
export function setHasContent(set) {
  return Boolean(set.rows?.length) || Object.keys(set.query || {}).length > 0;
}

export function workspaceLimitError(kind) {
  return conflict(
    kind === 'project'
      ? `You can keep at most ${WORKSPACE_MAX_PROJECTS} projects. Delete one first.`
      : `You can keep at most ${WORKSPACE_MAX_SETS} saved searches. Delete one first.`,
    'WORKSPACE_LIMIT_REACHED'
  );
}

export function projectNotFoundError() {
  return Object.assign(new Error('Unknown project.'), { status: 400, code: 'WORKSPACE_PROJECT_NOT_FOUND' });
}

export function projectNotEmptyError(count) {
  return Object.assign(
    conflict('This project still contains saved searches. Move or delete them first.', 'WORKSPACE_PROJECT_NOT_EMPTY'),
    { sets: count }
  );
}

/** Newest updated first, ties by id descending (matches Mongo's binary sort). */
export function compareWorkspaceUpdated(a, b, idField) {
  const aTime = a.updatedAt || '';
  const bTime = b.updatedAt || '';
  if (aTime !== bTime) return aTime < bTime ? 1 : -1;
  const aId = a[idField] || '';
  const bId = b[idField] || '';
  if (aId === bId) return 0;
  return aId < bId ? 1 : -1;
}

/** API shape: string id, name, note, links, ISO timestamps. */
export function serializeProject(doc) {
  if (!doc) return null;
  return {
    id: doc.projectId,
    name: doc.name,
    note: doc.note || '',
    links: Array.isArray(doc.links) ? doc.links : [],
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/** Compact project list item: same identity without the links payload. */
export function serializeProjectSummary(doc) {
  if (!doc) return null;
  return {
    id: doc.projectId,
    name: doc.name,
    note: doc.note || '',
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/** API shape: string id, name, note, nullable projectId, query, ordered rows. */
export function serializeSet(doc) {
  if (!doc) return null;
  return {
    id: doc.setId,
    name: doc.name,
    note: doc.note || '',
    projectId: doc.projectId || null,
    query: doc.query && typeof doc.query === 'object' ? doc.query : {},
    rows: Array.isArray(doc.rows) ? doc.rows : [],
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

// Display codes are stored chunked in query.rowLabels (200 per array). Accept a
// legacy flat array too (one-level flatten, matching Mongo's summary projection
// and savedSets.js) and never let a malformed shape break the list.
function summaryRowLabels(value) {
  if (!Array.isArray(value)) return [];
  return value
    .flat(1)
    .filter((label) => typeof label === 'string' && label !== '')
    .slice(0, WORKSPACE_SUMMARY_ROW_LABELS);
}

/**
 * Compact set list item. Accepts either a full document (demo store) or the
 * Mongo summary projection (rowCount/hasQuery/rowLabels already computed).
 * Never exposes rows, query or rowChecks.
 */
export function serializeSetSummary(doc) {
  if (!doc) return null;
  const rows = Array.isArray(doc.rows) ? doc.rows : [];
  const query = doc.query && typeof doc.query === 'object' && !Array.isArray(doc.query) ? doc.query : {};
  return {
    id: doc.setId,
    name: doc.name,
    note: doc.note || '',
    projectId: doc.projectId || null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    rowCount: Number.isInteger(doc.rowCount) && doc.rowCount >= 0 ? doc.rowCount : rows.length,
    hasQuery: typeof doc.hasQuery === 'boolean' ? doc.hasQuery : Object.keys(query).length > 0,
    rowLabels: Array.isArray(doc.rowLabels)
      ? doc.rowLabels.filter((label) => typeof label === 'string' && label !== '').slice(0, WORKSPACE_SUMMARY_ROW_LABELS)
      : summaryRowLabels(query.rowLabels),
  };
}
