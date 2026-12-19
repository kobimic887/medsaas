import { MADE_TO_ORDER_SOURCES } from '../../../shared/compoundPriceBook.js';

const SNAPSHOT_SOURCES = new Set(['stock', 'real']);

function normalizedSource(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizedRowId(value) {
  if (typeof value === 'string') return value.trim();
  if (Number.isSafeInteger(value) && value >= 0) return String(value);
  return '';
}

/**
 * Validated quoted total in mg (`pack mg × pack count`), or null when either
 * field is missing or not a positive safe integer.
 */
export function quoteLineTotalMg(item) {
  if (!item || typeof item !== 'object') return null;
  const { amountMg, quantity } = item;
  if (!Number.isSafeInteger(amountMg) || amountMg <= 0) return null;
  if (!Number.isSafeInteger(quantity) || quantity <= 0) return null;
  const totalMg = amountMg * quantity;
  return Number.isSafeInteger(totalMg) && totalMg > 0 ? totalMg : null;
}

/**
 * Canonical compound identity (`source` + `rowId`) from a validated quote line.
 * Never groups by display code or SMILES, which can repeat across distinct rows.
 */
export function quoteCompoundIdentity(item) {
  const source = normalizedSource(item?.source);
  const rowId = normalizedRowId(item?.rowId);
  if (!source || !rowId) return null;
  return { key: JSON.stringify([source, rowId]), source, rowId };
}

export function formatQuotedMg(mg) {
  return Number.isSafeInteger(mg) && mg > 0 ? `${mg} mg` : '—';
}

/**
 * Returns the validated quote only when its basket signature matches the
 * current cart signature and it carries non-empty quoted line items.
 */
export function activeReviewedQuote(reviewed, signature) {
  if (typeof signature !== 'string' || !signature) return null;
  if (!reviewed || typeof reviewed !== 'object' || reviewed.signature !== signature) return null;
  const { quote } = reviewed;
  if (!quote || typeof quote !== 'object' || !Array.isArray(quote.items) || !quote.items.length) return null;
  return quote;
}

/**
 * Distinguishes quoted order quantities from reserved stock without claiming
 * live warehouse availability.
 */
export function quoteInventoryNotice({ hasSnapshotSources = false, hasMadeToOrderSources = false } = {}) {
  const title = 'Quoted quantities are not reserved stock';
  if (hasSnapshotSources && hasMadeToOrderSources) {
    return {
      title,
      body: 'Milligram totals show the quantities requested in this quote, not reserved inventory. Stock and Real RPX lines are checked against periodic catalog snapshots rather than live stock; virtual lines are made to order. Reviewing a quote or starting checkout does not hold stock, and fulfillment is confirmed separately after payment.',
    };
  }
  if (hasSnapshotSources) {
    return {
      title,
      body: 'Milligram totals show the quantities requested in this quote, not reserved inventory. Pack limits are checked against periodic catalog snapshots rather than live stock. Reviewing a quote or starting checkout does not hold stock, and fulfillment is confirmed separately after payment.',
    };
  }
  if (hasMadeToOrderSources) {
    return {
      title,
      body: 'Milligram totals show the quantities requested in this quote, not reserved inventory. Virtual compounds are made to order rather than held in live stock, and synthesis and fulfillment are confirmed separately after payment.',
    };
  }
  return {
    title,
    body: 'Milligram totals show the quantities requested in this quote, not reserved inventory or live stock availability. Fulfillment is confirmed separately after payment.',
  };
}

/**
 * Summarizes validated quote quantities per line and combined totals per
 * compound when multiple pack sizes share the same `(source, rowId)`.
 */
export function summarizeQuoteQuantities(quote) {
  if (!quote || typeof quote !== 'object' || !Array.isArray(quote.items) || !quote.items.length) return null;
  const groups = new Map();
  let hasSnapshotSources = false;
  let hasMadeToOrderSources = false;

  const lines = quote.items.map((item) => {
    const identity = quoteCompoundIdentity(item);
    const source = identity?.source || normalizedSource(item?.source);
    const madeToOrder = MADE_TO_ORDER_SOURCES.includes(source);
    if (SNAPSHOT_SOURCES.has(source)) hasSnapshotSources = true;
    if (madeToOrder) hasMadeToOrderSources = true;

    const totalMg = quoteLineTotalMg(item);
    const amountMg = totalMg !== null ? item.amountMg : null;
    const quantity = totalMg !== null ? item.quantity : null;

    if (identity) {
      let group = groups.get(identity.key);
      if (!group) {
        const displayCode = typeof item?.code === 'string' && item.code.trim() ? item.code.trim() : '';
        group = {
          key: identity.key,
          source: identity.source,
          rowId: identity.rowId,
          code: displayCode || `${identity.source} #${identity.rowId}`,
          hasCode: Boolean(displayCode),
          madeToOrder,
          totalMg: 0,
          totalPacks: 0,
          packSizes: new Set(),
          lines: [],
          invalid: false,
        };
        groups.set(identity.key, group);
      } else if (!group.hasCode && typeof item?.code === 'string' && item.code.trim()) {
        group.code = item.code.trim();
        group.hasCode = true;
      }

      if (totalMg === null) {
        group.invalid = true;
      } else {
        const nextTotalMg = group.totalMg + totalMg;
        const nextTotalPacks = group.totalPacks + quantity;
        if (!Number.isSafeInteger(nextTotalMg) || !Number.isSafeInteger(nextTotalPacks)) {
          group.invalid = true;
        } else {
          group.totalMg = nextTotalMg;
          group.totalPacks = nextTotalPacks;
          group.packSizes.add(amountMg);
          group.lines.push({ amountMg, quantity, totalMg });
        }
      }
    }

    return {
      item,
      key: item?.key || (identity && amountMg !== null ? `${identity.source}:${identity.rowId}:${amountMg}` : null),
      compoundKey: identity?.key ?? null,
      amountMg,
      quantity,
      totalMg,
      madeToOrder,
    };
  });

  const multiPackGroups = [...groups.values()].filter((group) => !group.invalid && group.packSizes.size > 1);
  const labelCounts = new Map();
  for (const group of multiPackGroups) {
    const labelKey = JSON.stringify([group.source, group.code]);
    labelCounts.set(labelKey, (labelCounts.get(labelKey) || 0) + 1);
  }

  const combinedCompounds = multiPackGroups.map((group) => ({
    key: group.key,
    source: group.source,
    rowId: group.rowId,
    code: group.code,
    madeToOrder: group.madeToOrder,
    totalMg: group.totalMg,
    totalPacks: group.totalPacks,
    packSizeCount: group.packSizes.size,
    lines: group.lines,
    needsRowId: labelCounts.get(JSON.stringify([group.source, group.code])) > 1,
  }));

  return {
    lines,
    combinedCompounds,
    hasSnapshotSources,
    hasMadeToOrderSources,
    inventoryNotice: quoteInventoryNotice({ hasSnapshotSources, hasMadeToOrderSources }),
  };
}

export function summarizeReviewedQuote(reviewed, signature) {
  const quote = activeReviewedQuote(reviewed, signature);
  return quote ? summarizeQuoteQuantities(quote) : null;
}

/**
 * Drop any previously reviewed quote on a failed quote request or when the
 * cart signature changed while a request was in flight.
 */
export function shouldClearReviewedOnFailure({ reviewOnly, currentSignature, requestSignature }) {
  return Boolean(reviewOnly) || currentSignature !== requestSignature;
}
