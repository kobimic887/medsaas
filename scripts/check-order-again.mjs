// "Order again": past order -> real owned-search ID lookup and signed offers ->
// saved cart -> real server quote. Only the chemistry engine is a fixture.
// Run: bun scripts/check-order-again.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createOwnedSearch } from '../server/utils/ownedSearch.js';
import { loadRDKit } from '../server/utils/openCompounds.js';
import { mintCompoundOffer, quoteCompoundCart } from '../server/utils/compoundShopOffers.js';
import { orderItem } from '../server/utils/compoundShopOrders.js';
import { addShopPack, readShopCart, shopRequestItems, writeShopCart } from '../client/src/utils/compoundShop.js';
import { appendOlderPage, readOrderPage, refreshFirstPage, withReturnedOrder } from '../client/src/utils/orderHistory.js';
import { canOrderAgain, orderAgain } from '../client/src/utils/orderAgain.js';

const secret = 'order-again-fixture-secret-0123456789';
let passed = 0;
async function test(label, run) { await run(); passed += 1; console.log(`  PASS ${label}`); }
const rdkit = await loadRDKit();
const canonicalize = async (smiles) => {
  const mol = rdkit.get_mol(smiles);
  if (!mol) throw new Error('unreadable');
  try { return mol.get_smiles(); } finally { mol.delete(); }
};
const memory = () => { const data = new Map(); return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: (key) => data.delete(key) }; };

// Rows as services/owned-search returns them for an ID search.
const stockRow = (id, code, smiles, mg) => ({ molecule_id: id, canonical_smiles: smiles, metadata: { MAIN_BAS: code, CURRENT_TOT_NETTO_MG: String(mg) }, source: 'stock' });
const macroRow = (source, id, code, smiles) => ({ source, molecule_id: id, canonical_smiles: smiles, metadata: { MAIN_BAS: code, web_mg: '5' } });
let catalog;
let down;
const reset = () => {
  down = new Set();
  catalog = {
    stock: [stockRow(7, 'BAS 00123456', 'CCO', 40), stockRow(8, 'LAS 11111111', 'CCN', 3)],
    // Source text of the same molecule the similarity search returned as C1CCCCC1O.
    real: [macroRow('real', 902, 'RPX 202406561', 'OC1CCCCC1')],
    virtual: [macroRow('virtual', 5, 'VPX 900000003', 'CCCl')],
  };
};
const requests = [];
const engine = async (_url, options) => {
  const { source, query } = JSON.parse(options.body);
  if (down.has(source)) return Response.json({ error: 'down' }, { status: 503 });
  return Response.json({ results: (catalog[source] || []).filter((row) => row.metadata.MAIN_BAS === query), truncated: false });
};
const owned = createOwnedSearch({
  graphBase: 'http://engine.test', fetchImpl: engine, secret, stockConfig: {}, macroConfig: {}, openConfig: { enabled: false },
  stockResolver: { resolve: async () => ({ id: 4, name: 'Stock' }) },
  macroResolver: { resolve: async (source) => ({ id: 1, source, name: source, metrics: ['tanimoto'] }) },
});
const fetchImpl = async (url, options) => {
  requests.push({ url, headers: options.headers, body: JSON.parse(options.body) });
  try { return Response.json(await owned.run(JSON.parse(options.body))); }
  catch (error) { return Response.json({ error: error.message }, { status: error.status || 502 }); }
};
const run = (order, storage, extra = {}) => orderAgain({ order, storage, canonicalize, fetchImpl, buildApiUrl: (path) => `/api${path}`, authToken: 'fixture', currency: 'usd', ...extra });

// A past order as the server returns it: quoted, stored, no offer tokens.
const mint = (source, rowId, code, smiles) => mintCompoundOffer({ source, rowId, code, smiles, availableMg: 40 }, { secret });
function pastOrder(lines, currency = 'usd') {
  const quote = quoteCompoundCart(lines.map(([source, rowId, code, smiles, amountMg, quantity]) => ({ offerToken: mint(source, rowId, code, smiles).token, amountMg, quantity })), { secret, currency });
  return { orderId: 'pc_x', status: 'submitted', currency, totalCents: quote.totalCents, items: quote.items.map(orderItem) };
}
const STOCK = ['stock', 7, 'BAS 00123456', 'CCO', 5, 2];
const REAL = ['real', 12, 'RPX 202406561', 'C1CCCCC1O', 2, 1]; // row ID 12 before the index rebuild
const quoteCart = (storage) => quoteCompoundCart(shopRequestItems(readShopCart(storage)), { secret, currency: 'usd' });

console.log('\nOrder again:');
await test('current lines return with fresh signatures and pass the server quote', async () => {
  reset(); const storage = memory(); const order = pastOrder([STOCK, REAL]);
  assert.ok(!JSON.stringify(order).includes('offerToken'));
  const result = await run(order, storage);
  assert.deepEqual(result, { addedCount: 2, notes: [], unchanged: true });
  const cart = readShopCart(storage);
  assert.deepEqual(cart.map((line) => [line.code, line.amountMg, line.quantity, line.rowId]), [['BAS 00123456', 5, 2, '7'], ['RPX 202406561', 2, 1, '902']]);
  assert.equal(quoteCart(storage).totalCents, order.totalCents);
  assert.deepEqual(requests.map(({ url, body }) => [url, body.source, body.mode]), [['/api/owned-search', 'stock', 'id'], ['/api/owned-search', 'real', 'id']]);
  assert.equal(requests[0].headers.Authorization, 'Bearer fixture');
});
await test('a changed price is named with both amounts, and the cart holds the current one', async () => {
  reset(); const storage = memory(); const order = pastOrder([STOCK]);
  const current = order.items[0].unitAmountCents;
  order.items[0].unitAmountCents = 9900; order.totalCents = 19800;
  const result = await run(order, storage);
  assert.equal(result.unchanged, false);
  assert.match(result.notes[0].text, /^was \$99\.00 per pack and is now \$184\.00\.$/);
  assert.match(result.notes[0].label, /BAS 00123456 \(5 mg × 2\)/);
  assert.equal(readShopCart(storage)[0].unitAmountCents, current);
});
await test('prices are compared in the currency of the order', async () => {
  reset(); assert.equal((await run(pastOrder([STOCK, REAL], 'eur'), memory())).unchanged, true);
});
await test('lines that are gone, out of stock, resized or another structure are each named and left out', async () => {
  reset(); const storage = memory();
  const order = pastOrder([STOCK, ['stock', 8, 'LAS 11111111', 'CCN', 5, 1], ['virtual', 5, 'VPX 900000003', 'CCBr', 1, 1]]);
  catalog.stock = [stockRow(8, 'LAS 11111111', 'CCN', 3)];
  let result = await run(order, storage);
  assert.equal(result.addedCount, 0);
  assert.deepEqual(result.notes.map((note) => note.text), ['is no longer in the catalog.', 'is not available in this pack size right now.', 'now has a different structure under this code. Find it from Home to check it.']);
  assert.equal(storage.getItem('moleculeCart'), null);
  catalog.stock = [stockRow(7, 'BAS 00123456', 'CCO', 0)];
  result = await run(pastOrder([STOCK]), storage);
  assert.equal(result.notes[0].text, 'is not available to order right now.');
  catalog.stock = [stockRow(7, 'BAS 00123456', 'CCO', 8)];
  result = await run(pastOrder([STOCK]), storage);
  assert.match(result.notes[0].text, /needs 10 mg in total, but only 8 mg is listed/);
});
await test('a collection that is down is not reported as gone and does not block the others', async () => {
  reset(); down.add('real'); const storage = memory();
  const result = await run(pastOrder([STOCK, REAL]), storage);
  assert.equal(result.addedCount, 1);
  assert.match(result.notes[0].text, /could not be checked right now/);
  assert.equal(readShopCart(storage).length, 1);
});
await test('existing cart lines stay, limits hold, and the result still quotes', async () => {
  reset(); const storage = memory();
  let cart = [{ source: 'catalog', name: 'legacy' }];
  for (const row of [21, 22]) cart = addShopPack(cart, mint('stock', row, `BAS 0000${row}`, 'CCCC'), 1);
  writeShopCart(storage, cart);
  const result = await run(pastOrder([STOCK, REAL]), storage);
  assert.equal(result.addedCount, 1);
  assert.match(result.notes[0].text, /up to 3 different compounds/);
  const after = readShopCart(storage);
  assert.deepEqual(after.slice(0, 3), cart);
  writeShopCart(storage, after.slice(1));
  assert.equal(quoteCart(storage).items.length, 3);
});
await test('a pack already in the cart is raised and reported, never past 10', async () => {
  reset(); const storage = memory(); const order = pastOrder([STOCK]);
  await run(order, storage);
  const again = await run(order, storage);
  assert.equal(again.notes[0].text, 'was already in your cart, which now holds 4 packs.');
  assert.equal(readShopCart(storage)[0].quantity, 4);
  writeShopCart(storage, readShopCart(storage).map((line) => ({ ...line, quantity: 9 })));
  const full = await run(order, storage);
  assert.match(full.notes[0].text, /already in your cart \(9\)/);
  assert.equal(readShopCart(storage)[0].quantity, 9);
});
await test('a compound in the cart under another SMILES spelling is not mixed into an unquotable cart', async () => {
  reset(); const storage = memory();
  writeShopCart(storage, addShopPack([], mint('real', 902, 'RPX 202406561', 'C1CCCCC1O'), 1));
  const result = await run(pastOrder([REAL]), storage);
  assert.match(result.notes[0].text, /already in your cart from another search/);
  assert.equal(quoteCart(storage).items.length, 1);
});
await test('an unavailable structure check adds nothing', async () => {
  reset();
  const result = await run(pastOrder([REAL]), memory(), { canonicalize: async () => { throw new Error('RDKit unavailable'); } });
  assert.match(result.notes[0].text, /could not be compared/);
});
await test('leaving the page cancels without touching the cart', async () => {
  reset(); const storage = memory(); const controller = new AbortController();
  await assert.rejects(run(pastOrder([STOCK]), storage, { signal: controller.signal, fetchImpl: async (...args) => { controller.abort(); return fetchImpl(...args); } }), { name: 'AbortError' });
  assert.equal(storage.getItem('moleculeCart'), null);
});
await test('open checkouts and staff-typed orders do not offer it; an unpriced order shows the price', async () => {
  reset(); const order = pastOrder([STOCK]);
  assert.equal(canOrderAgain(order), true);
  assert.equal(canOrderAgain({ ...order, status: 'expired' }), true);
  assert.equal(canOrderAgain({ ...order, status: 'awaiting_payment' }), false);
  const typed = { source: 'manual', code: 'BAS 00123456', amountMg: 5, quantity: 1 };
  assert.equal(canOrderAgain({ status: 'submitted', items: [typed] }), false);
  const mixed = await run({ ...order, totalCents: null, items: [typed, { ...order.items[0], unitAmountCents: null }] }, memory());
  assert.match(mixed.notes[0].text, /entered by Pyxis staff/);
  assert.match(mixed.notes[1].text, /is now \$184\.00 per pack; the order had no price/);
});
await test('the page only fills the cart: no quote, checkout or order call', () => {
  const read = (file) => readFileSync(new URL(`../client/src/${file}`, import.meta.url), 'utf8');
  assert.ok(!/compound-shop|checkout\/|\/quote/.test(read('utils/orderAgain.js')));
  const page = read('pages/dashboard/compound-orders.jsx');
  assert.ok(page.includes("if (result.unchanged) navigate('/dashboard/review-order');"));
  assert.ok(page.includes('againController.current?.abort()') && !page.includes('/checkout'));
});
await test('one failed request does not end payment confirmation, and a definite refusal does', () => {
  const page = readFileSync(new URL('../client/src/pages/dashboard/compound-orders.jsx', import.meta.url), 'utf8');
  assert.ok(page.includes('temporary = response.status >= 500;') && page.includes(': sessionId && temporary;'));
  assert.ok(page.includes('if (sessionId) checkAgain();') && page.includes('attempts++ < 10'));
});
const historyOf = (ids, nextCursor = null) => ({ orders: ids.map((orderId) => ({ orderId })), nextCursor });
const idsOf = (history) => history.orders.map((order) => order.orderId).join('');
await test('older orders join the list once, and a reply for an earlier list is dropped', () => {
  const first = historyOf(['d', 'c'], 'c');
  const all = appendOlderPage(first, historyOf(['c', 'b', 'a']), 'c');
  assert.equal(idsOf(all), 'dcba');
  assert.equal(all.nextCursor, null);
  assert.equal(appendOlderPage(historyOf(['e', 'd'], 'd'), historyOf(['b']), 'c').nextCursor, 'd');
});
await test('payment checks keep opened older pages and never hide a gap', () => {
  const opened = historyOf(['d', 'c', 'b', 'a'], 'a');
  const refreshed = refreshFirstPage(opened, { orders: [{ orderId: 'e' }, { orderId: 'd', status: 'paid' }], nextCursor: 'd' });
  assert.equal(idsOf(refreshed), 'edcba');
  assert.equal(refreshed.nextCursor, 'a');
  assert.equal(refreshed.orders[1].status, 'paid');
  const gap = refreshFirstPage(opened, historyOf(['z', 'y'], 'y'));
  assert.equal(idsOf(gap) + gap.nextCursor, 'zyy');
});
await test('the returned order is listed once, and a server without paging still works', () => {
  assert.equal(withReturnedOrder(historyOf(['c', 'b', 'a']).orders, { orderId: 'a' }).map((order) => order.orderId).join(''), 'acb');
  assert.equal(readOrderPage({ orders: [] }).nextCursor, null);
});
console.log(`\norder-again: ${passed} passed`);
