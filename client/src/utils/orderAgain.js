import { addShopPack, compoundKey, cartLineKey, isOwnedCartItem, readShopCart, shopCurrency, shopMoney, shopUnitCents, SHOP_COLLECTION_NAMES, writeShopCart } from './compoundShop.js';

// Puts a past order's lines back in the cart for review. A saved order holds no
// signed offer, and its prices may be out of date, so every line is looked up
// again by compound code through /api/owned-search, which signs a current offer.
// Nothing here quotes or submits an order.

// The server allows 90 s for one lookup.
export const ORDER_AGAIN_TIMEOUT_MS = 100_000;
const LOOKUP_LIMIT = 100;
const FAILED = 'could not be checked right now. Try again shortly.';

const codeKey = (code) => String(code ?? '').replace(/\s+/g, '').toUpperCase();
const rowCode = (row) => row?.metadata?.MAIN_BAS ?? row?.metadata?.compound_id;
/** Lines typed in by staff have no catalog collection and cannot be looked up. */
const isCatalogLine = (item) => Object.hasOwn(SHOP_COLLECTION_NAMES, item?.source) && Boolean(codeKey(item.code)) && Boolean(item.smiles);

/** An open card checkout is finished from its own page, not ordered a second time. */
export const canOrderAgain = (order) => !['awaiting_payment', 'pending', 'checkout_pending'].includes(order?.status)
  && Boolean(order?.items?.some(isCatalogLine));

async function lookUpRows(source, codes, { signal, fetchImpl, buildApiUrl, authToken }) {
  try {
    const response = await fetchImpl(buildApiUrl('/owned-search'), {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
      body: JSON.stringify({ source, mode: 'id', queries: codes, offset: 0, limit: LOOKUP_LIMIT }),
    });
    const payload = await response.json();
    if (!response.ok || payload?.source !== source || !Array.isArray(payload.results)) return null;
    // A cut-off or partly failed lookup cannot show that a compound is gone.
    return { rows: payload.results, complete: payload.totalExact !== false && !payload.hasMore };
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}

/**
 * The current offer for one past line, or why there is none. Row IDs change when
 * an index is rebuilt and codes repeat, so both code and structure must match.
 * Searches may write one structure as different SMILES (similarity canonicalizes
 * macrocycles, ID lookup returns the source text), hence `canonicalize`.
 */
async function findOffer(item, lookup, canonicalize) {
  if (!lookup) return { problem: FAILED };
  const sameCode = lookup.rows.filter((row) => codeKey(rowCode(row)) === codeKey(item.code));
  if (!sameCode.length) return { problem: lookup.complete ? 'is no longer in the catalog.' : FAILED };
  let matches = sameCode.filter((row) => row.canonical_smiles === item.smiles);
  if (!matches.length) {
    try {
      const wanted = await canonicalize(item.smiles);
      const structures = await Promise.all(sameCode.map((row) => canonicalize(row.canonical_smiles).catch(() => null)));
      matches = sameCode.filter((_row, index) => wanted && structures[index] === wanted);
    } catch { return { problem: 'could not be compared with the structure you ordered. Find it from Home instead.' }; }
  }
  if (!matches.length) return { problem: 'now has a different structure under this code. Find it from Home to check it.' };
  const offered = matches.filter((row) => row.shopOffer?.token);
  const sameRow = (row) => String(row.molecule_id) === String(item.rowId);
  const offer = (offered.find(sameRow) || offered[0])?.shopOffer;
  return offer ? { offer } : { problem: 'is not available to order right now.' };
}

function addLine(cart, item, offer) {
  const pack = offer.packs?.find((entry) => entry.mg === item.amountMg);
  if (!pack) return { problem: 'is not available in this pack size right now.' };
  const quantity = Number(item.quantity);
  const identity = { catalogSource: offer.source, rowId: offer.rowId };
  const owned = cart.filter(isOwnedCartItem);
  const sameCompound = owned.filter((line) => compoundKey(line) === compoundKey(identity));
  // The server refuses one compound under two spellings, which would block the whole cart.
  if (sameCompound.some((line) => line.smiles !== offer.smiles)) {
    return { problem: 'is already in your cart from another search. Change it there instead.' };
  }
  if (!sameCompound.length && new Set(owned.map(compoundKey)).size >= 3) {
    return { problem: 'does not fit: an order can hold up to 3 different compounds.' };
  }
  const existing = sameCompound.find((line) => cartLineKey(line) === cartLineKey({ ...identity, amountMg: item.amountMg }));
  const total = (existing?.quantity || 0) + quantity;
  if (!Number.isInteger(quantity) || quantity < 1 || total > 10) {
    return { problem: existing ? `is already in your cart (${existing.quantity}). A line can hold up to 10 packs.` : 'has a quantity outside 1–10 packs.' };
  }
  const requestedMg = sameCompound.reduce((sum, line) => sum + line.amountMg * line.quantity, item.amountMg * quantity);
  if (Number.isFinite(offer.availableMg) && offer.availableMg !== null && requestedMg > offer.availableMg) {
    return { problem: `needs ${requestedMg} mg in total, but only ${Number(offer.availableMg.toFixed(2))} mg is listed.` };
  }
  let next = cart;
  for (let count = 0; count < quantity; count += 1) next = addShopPack(next, offer, item.amountMg);
  return { cart: next, pack, existing, total };
}

function priceNote(item, pack, order, currency) {
  const before = order.totalCents == null ? null : item.unitAmountCents;
  if (!Number.isSafeInteger(before)) return `is now ${shopMoney(shopUnitCents(pack, currency), currency)} per pack; the order had no price.`;
  const orderCurrency = order.currency || 'usd';
  const now = shopUnitCents(pack, orderCurrency);
  return now === before ? '' : `was ${shopMoney(before, orderCurrency)} per pack and is now ${shopMoney(now, orderCurrency)}.`;
}

/**
 * Adds what can still be ordered to the saved cart and reports the rest by name.
 * Existing cart lines are never removed; the only change to one is a higher
 * quantity, which is reported. Returns `{ addedCount, notes, unchanged }`, where
 * each note is `{ label, added, text }`.
 */
export async function orderAgain({ order, storage, canonicalize, signal, fetchImpl = fetch, buildApiUrl, authToken, currency = shopCurrency() }) {
  const items = order.items || [];
  const sources = [...new Set(items.filter(isCatalogLine).map((item) => item.source))];
  // Collections are looked up separately, so one that is down does not hide the others.
  const lookups = new Map(await Promise.all(sources.map(async (source) => {
    const codes = [...new Set(items.filter((item) => isCatalogLine(item) && item.source === source).map((item) => item.code.trim()))];
    return [source, await lookUpRows(source, codes, { signal, fetchImpl, buildApiUrl, authToken })];
  })));
  const found = await Promise.all(items.map((item) => (isCatalogLine(item)
    ? findOffer(item, lookups.get(item.source), canonicalize)
    : { problem: 'was entered by Pyxis staff. Find it from Home to order it.' })));
  if (signal?.aborted) throw new DOMException('Request canceled', 'AbortError');

  // From here on nothing waits, so the cart cannot change between read and write.
  let cart = readShopCart(storage);
  let addedCount = 0;
  const notes = [];
  items.forEach((item, index) => {
    const label = `${item.code} (${item.amountMg} mg × ${item.quantity})`;
    const result = found[index].offer ? addLine(cart, item, found[index].offer) : found[index];
    if (result.problem) { notes.push({ label, added: false, text: result.problem }); return; }
    cart = result.cart;
    addedCount += 1;
    const price = priceNote(item, result.pack, order, currency);
    if (price) notes.push({ label, added: true, text: price });
    if (result.existing) {
      const repriced = shopUnitCents(result.existing, currency) !== shopUnitCents(result.pack, currency);
      notes.push({ label, added: true, text: `was already in your cart, which now holds ${result.total} packs${repriced ? ' at the current price' : ''}.` });
    }
  });
  if (addedCount) writeShopCart(storage, cart);
  return { addedCount, notes, unchanged: addedCount === items.length && !notes.length };
}
