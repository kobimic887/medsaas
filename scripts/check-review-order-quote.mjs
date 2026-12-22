// Focused verification for /dashboard/review-order validated quote quantities:
// - Per-line quoted mg (pack mg × pack count) from validated /quote payloads only
// - Combined quoted mg per compound only when multiple pack sizes share (source, rowId)
// - Clear quoted-vs-reserved stock distinction with no false live-availability claims
// - No stale totals on cart edits, failed quote refreshes, or malformed quotes
// - No price or checkout behavior changes
//
// Run: bun scripts/check-review-order-quote.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mintCompoundOffer, quoteCompoundCart } from '../server/utils/compoundShopOffers.js';
import { addShopPack, basketSignature, cartAfterConfirmedOrder, readShopCart, writeShopCart } from '../client/src/utils/compoundShop.js';
import { requestCompoundCheckout } from '../client/src/utils/compoundCheckout.js';
import {
  activeReviewedQuote,
  formatQuotedMg,
  quoteCompoundIdentity,
  quoteInventoryNotice,
  quoteLineTotalMg,
  shouldClearReviewedOnFailure,
  summarizeQuoteQuantities,
  summarizeReviewedQuote,
} from '../client/src/utils/reviewOrderQuote.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reviewPage = readFileSync(path.join(root, 'client/src/pages/dashboard/review-order.jsx'), 'utf8');

const SECRET = 'review-order-quote-test-secret-0123456789';
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  PASS ${name}`);
    passed += 1;
  } catch (error) {
    console.error(`  FAIL ${name}: ${error.message}`);
    failed += 1;
  }
}

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(String(key), String(value)),
    removeItem: (key) => data.delete(String(key)),
  };
}

function offer({ source = 'stock', rowId = '42', code = 'BAS 1001', smiles = 'CCO', availableMg = 50 }) {
  const minted = mintCompoundOffer({ source, rowId, code, smiles, availableMg }, { secret: SECRET, now: NOW });
  assert.ok(minted, `expected valid offer for ${source}:${rowId}:${code}`);
  return minted;
}

console.log('Review order quoted quantity verification:\n');

await test('single pack size shows line total mg without a combined-compound block', () => {
  const stockOffer = offer({ source: 'stock', rowId: '42', code: 'BAS 1001', availableMg: 50 });
  const quoted = quoteCompoundCart([{ offerToken: stockOffer.token, amountMg: 5, quantity: 3 }], {
    secret: SECRET, now: NOW, currency: 'usd',
  });
  const sig = 'sig-single';
  const summary = summarizeReviewedQuote({ signature: sig, quote: quoted }, sig);
  assert.ok(summary);
  assert.equal(summary.lines.length, 1);
  assert.equal(summary.lines[0].amountMg, 5);
  assert.equal(summary.lines[0].quantity, 3);
  assert.equal(summary.lines[0].totalMg, 15);
  assert.equal(formatQuotedMg(summary.lines[0].totalMg), '15 mg');
  assert.deepEqual(summary.combinedCompounds, []);
  assert.equal(summary.hasSnapshotSources, true);
  assert.equal(summary.hasMadeToOrderSources, false);
});

await test('multiple pack sizes for the same (source, rowId) combine totals while same rowId in another source stays separate', () => {
  const stockOffer = offer({ source: 'stock', rowId: '42', code: 'BAS 1001', smiles: 'CCO', availableMg: 50 });
  const realOffer = offer({ source: 'real', rowId: '42', code: 'RPX 42', smiles: 'CCC', availableMg: 20 });
  const quoted = quoteCompoundCart([
    { offerToken: stockOffer.token, amountMg: 5, quantity: 2 },
    { offerToken: stockOffer.token, amountMg: 10, quantity: 1 },
    { offerToken: realOffer.token, amountMg: 2, quantity: 2 },
  ], { secret: SECRET, now: NOW, currency: 'eur' });

  const summary = summarizeQuoteQuantities(quoted);
  assert.ok(summary);
  assert.deepEqual(summary.lines.map((line) => line.totalMg), [10, 10, 4]);
  assert.equal(summary.combinedCompounds.length, 1);
  assert.deepEqual(summary.combinedCompounds[0], {
    key: JSON.stringify(['stock', '42']),
    source: 'stock',
    rowId: '42',
    code: 'BAS 1001',
    madeToOrder: false,
    totalMg: 20,
    totalPacks: 3,
    packSizeCount: 2,
    lines: [
      { amountMg: 5, quantity: 2, totalMg: 10 },
      { amountMg: 10, quantity: 1, totalMg: 10 },
    ],
    needsRowId: false,
  });
});

await test('duplicate display codes on different rowIds never merge, and both multi-pack compounds disambiguate rowId', () => {
  const row10 = offer({ source: 'stock', rowId: '10', code: 'BAS 500', smiles: 'CCO', availableMg: 50 });
  const row11 = offer({ source: 'stock', rowId: '11', code: 'BAS 500', smiles: 'CCN', availableMg: 50 });

  const singleEach = quoteCompoundCart([
    { offerToken: row10.token, amountMg: 1, quantity: 2 },
    { offerToken: row11.token, amountMg: 5, quantity: 1 },
  ], { secret: SECRET, now: NOW, currency: 'usd' });
  const singleSummary = summarizeQuoteQuantities(singleEach);
  assert.deepEqual(singleSummary.lines.map((line) => line.totalMg), [2, 5]);
  assert.deepEqual(singleSummary.combinedCompounds, [], 'same display code on different rows must never combine');

  const multiEach = quoteCompoundCart([
    { offerToken: row10.token, amountMg: 1, quantity: 2 },
    { offerToken: row10.token, amountMg: 5, quantity: 1 },
    { offerToken: row11.token, amountMg: 2, quantity: 1 },
    { offerToken: row11.token, amountMg: 10, quantity: 1 },
  ], { secret: SECRET, now: NOW, currency: 'usd' });
  const multiSummary = summarizeQuoteQuantities(multiEach);
  assert.equal(multiSummary.combinedCompounds.length, 2);
  assert.deepEqual(
    multiSummary.combinedCompounds.map(({ rowId, totalMg, totalPacks, needsRowId }) => ({ rowId, totalMg, totalPacks, needsRowId })),
    [
      { rowId: '10', totalMg: 7, totalPacks: 3, needsRowId: true },
      { rowId: '11', totalMg: 12, totalPacks: 2, needsRowId: true },
    ],
  );
});

await test('made-to-order virtual and smallvirtual multi-pack quotes compute totals and flag madeToOrder', () => {
  const vpxOffer = offer({ source: 'virtual', rowId: '7', code: 'VPX 77', smiles: 'C1CCCCC1', availableMg: null });
  const smallVirtualOffer = offer({ source: 'smallvirtual', rowId: '9', code: '123-456', smiles: 'CCCC', availableMg: null });
  const quoted = quoteCompoundCart([
    { offerToken: vpxOffer.token, amountMg: 1, quantity: 2 },
    { offerToken: vpxOffer.token, amountMg: 2, quantity: 1 },
    { offerToken: vpxOffer.token, amountMg: 5, quantity: 3 },
    { offerToken: smallVirtualOffer.token, amountMg: 1, quantity: 1 },
    { offerToken: smallVirtualOffer.token, amountMg: 5, quantity: 2 },
  ], { secret: SECRET, now: NOW, currency: 'usd' });

  const summary = summarizeQuoteQuantities(quoted);
  assert.equal(summary.hasSnapshotSources, false);
  assert.equal(summary.hasMadeToOrderSources, true);
  assert.deepEqual(summary.lines.map((line) => line.totalMg), [2, 2, 15, 1, 10]);
  assert.equal(summary.combinedCompounds.length, 2);
  assert.equal(summary.combinedCompounds[0].totalMg, 19);
  assert.equal(summary.combinedCompounds[0].packSizeCount, 3);
  assert.equal(summary.combinedCompounds[0].totalPacks, 6);
  assert.equal(summary.combinedCompounds[0].madeToOrder, true);
  assert.equal(summary.combinedCompounds[1].totalMg, 11);
  assert.equal(summary.combinedCompounds[1].madeToOrder, true);
});

await test('numeric and string rowId normalize to one canonical key without colon collisions', () => {
  const summary = summarizeQuoteQuantities({
    items: [
      { source: 'stock', rowId: 42, code: 'BAS 42', amountMg: 1, quantity: 2 },
      { source: 'stock', rowId: '42', code: 'BAS 42', amountMg: 5, quantity: 1 },
      { source: 'stock', rowId: '1:2', code: 'BAS A', amountMg: 1, quantity: 1 },
      { source: 'stock:1', rowId: '2', code: 'BAS B', amountMg: 2, quantity: 1 },
    ],
  });
  assert.equal(summary.combinedCompounds.length, 1);
  assert.equal(summary.combinedCompounds[0].key, JSON.stringify(['stock', '42']));
  assert.equal(summary.combinedCompounds[0].totalMg, 7);
});

await test('invalid/malformed quote values return null and never fabricate partial combined sums', () => {
  for (const bad of [
    null,
    undefined,
    {},
    { amountMg: 0, quantity: 1 },
    { amountMg: -5, quantity: 1 },
    { amountMg: 2.5, quantity: 2 },
    { amountMg: '5', quantity: 2 },
    { amountMg: 5, quantity: 0 },
    { amountMg: 5, quantity: Number.NaN },
    { amountMg: Number.MAX_SAFE_INTEGER, quantity: 2 },
  ]) {
    assert.equal(quoteLineTotalMg(bad), null);
  }
  assert.equal(formatQuotedMg(null), '—');
  assert.equal(formatQuotedMg(0), '—');
  assert.equal(formatQuotedMg(1000), '1000 mg');

  for (const badId of [
    null,
    { source: '', rowId: '1' },
    { source: 'stock', rowId: '' },
    { source: 'stock', rowId: -1 },
    { source: 'stock', rowId: 1.5 },
    { code: 'BAS 1', smiles: 'CC' },
  ]) {
    assert.equal(quoteCompoundIdentity(badId), null);
  }

  assert.equal(activeReviewedQuote(null, 'sig'), null);
  assert.equal(activeReviewedQuote({ signature: 'sig', quote: { items: [] } }, 'sig'), null);
  assert.equal(activeReviewedQuote({ signature: 'old', quote: { items: [{ amountMg: 1, quantity: 1 }] } }, 'new'), null);
  assert.equal(activeReviewedQuote({ signature: 'sig', quote: { items: [{ amountMg: 1, quantity: 1 }] } }, ''), null);

  const partialBad = summarizeQuoteQuantities({
    items: [
      { source: 'stock', rowId: '42', code: 'BAS 42', amountMg: 5, quantity: 2 },
      { source: 'stock', rowId: '42', code: 'BAS 42', amountMg: '10', quantity: 1 },
      { source: 'stock', rowId: '99', code: 'BAS 99', amountMg: 2, quantity: 3 },
    ],
  });
  assert.deepEqual(partialBad.lines.map((line) => line.totalMg), [10, null, 6]);
  assert.deepEqual(partialBad.combinedCompounds, [], 'a compound with any invalid line must not display a partial combined sum');
});

await test('inventory notices clearly distinguish quoted quantities from reserved stock without false live-availability claims', () => {
  const variants = [
    quoteInventoryNotice({ hasSnapshotSources: true, hasMadeToOrderSources: false }),
    quoteInventoryNotice({ hasSnapshotSources: false, hasMadeToOrderSources: true }),
    quoteInventoryNotice({ hasSnapshotSources: true, hasMadeToOrderSources: true }),
    quoteInventoryNotice({ hasSnapshotSources: false, hasMadeToOrderSources: false }),
  ];
  const forbiddenClaims = /\b(in stock now|reserved for you|stock is reserved|live availability|real-time inventory|guaranteed available)\b/i;

  for (const notice of variants) {
    assert.match(notice.title, /quoted quantities/i);
    assert.match(notice.title, /not reserved stock/i);
    assert.match(notice.body, /not reserved inventory/i);
    assert.match(notice.body, /confirmed separately after payment/i);
    assert.equal(forbiddenClaims.test(`${notice.title} ${notice.body}`), false);
  }
  assert.match(variants[0].body, /periodic catalog snapshots rather than live stock/i);
  assert.match(variants[0].body, /does not hold stock/i);
  assert.match(variants[1].body, /made to order rather than held in live stock/i);
  assert.match(variants[2].body, /periodic catalog snapshots rather than live stock/i);
  assert.match(variants[2].body, /made to order/i);
  assert.equal(forbiddenClaims.test(reviewPage), false);
});

await test('executable review lifecycle clears stale totals on cart edits and failed quote refreshes without altering checkout', async () => {
  const storage = memoryStorage();
  const stockOffer = offer({ source: 'stock', rowId: '42', code: 'BAS 1001', smiles: 'CCO', availableMg: 25 });
  let cart = addShopPack([], stockOffer, 5);
  cart = addShopPack(cart, stockOffer, 5); // 5 mg × 2 = 10 mg
  cart = addShopPack(cart, stockOffer, 10); // 10 mg × 1 = 10 mg -> 20 mg combined
  writeShopCart(storage, cart);

  const requests = [];
  let nextReply;
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url, body });
    return nextReply(url, body);
  };

  let reviewed = null;
  const quoteServer = (body) => {
    try {
      const quoted = quoteCompoundCart(body.items, { secret: SECRET, now: NOW, currency: body.currency });
      return { ok: true, status: 200, json: async () => quoted };
    } catch (error) {
      return { ok: false, status: error.status || 400, json: async () => ({ code: error.code, error: error.message }) };
    }
  };

  // 1. Initial validated quote succeeds -> 10 mg + 10 mg = 20 mg combined.
  nextReply = (_url, body) => quoteServer(body);
  const sig1 = basketSignature(readShopCart(storage));
  const initial = await requestCompoundCheckout({
    storage, reviewed, reviewOnly: true, fetchImpl, buildApiUrl: (p) => p, authToken: 'tok', currency: 'usd',
  });
  assert.equal(initial.kind, 'review');
  reviewed = initial.reviewed;
  const summary1 = summarizeReviewedQuote(reviewed, sig1);
  assert.deepEqual(summary1.lines.map((line) => line.totalMg), [10, 10]);
  assert.equal(summary1.combinedCompounds[0].totalMg, 20);
  const originalTotalCents = reviewed.quote.totalCents;

  // 2. Cart edit immediately invalidates prior reviewed totals (no stale 20 mg).
  const editedOverLimit = cart.map((line) => (line.amountMg === 10 ? { ...line, quantity: 2 } : line)); // 10 + 20 = 30 mg > 25 mg snapshot
  writeShopCart(storage, editedOverLimit);
  const sig2 = basketSignature(readShopCart(storage));
  assert.notEqual(sig2, sig1);
  assert.equal(summarizeReviewedQuote(reviewed, sig2), null, 'stale quote must vanish as soon as cart signature changes');

  // 3. Re-quote on edited cart fails (exceeds snapshot mg) -> stays cleared with no stale totals.
  reviewed = null;
  await assert.rejects(
    () => requestCompoundCheckout({
      storage, reviewed, reviewOnly: true, fetchImpl, buildApiUrl: (p) => p, authToken: 'tok', currency: 'usd',
    }),
    /exceed the quantity in the catalog snapshot/i,
  );
  assert.equal(shouldClearReviewedOnFailure({ reviewOnly: true, currentSignature: sig2, requestSignature: sig2 }), true);
  assert.equal(summarizeReviewedQuote(reviewed, sig2), null);

  // 4. Removing one pack size produces a single-line validated quote with no combined block.
  const singlePackCart = [cart[0]]; // 5 mg × 2 = 10 mg
  writeShopCart(storage, singlePackCart);
  const sig3 = basketSignature(readShopCart(storage));
  const afterRemove = await requestCompoundCheckout({
    storage, reviewed: null, reviewOnly: true, fetchImpl, buildApiUrl: (p) => p, authToken: 'tok', currency: 'usd',
  });
  reviewed = afterRemove.reviewed;
  const summary3 = summarizeReviewedQuote(reviewed, sig3);
  assert.deepEqual(summary3.lines.map((line) => line.totalMg), [10]);
  assert.deepEqual(summary3.combinedCompounds, []);

  // 5. Explicit Refresh quote failure on an UNCHANGED cart clears the previous quote (no stale totals).
  nextReply = () => ({ ok: false, status: 409, json: async () => ({ code: 'SHOP_OFFER_EXPIRED', error: 'This compound offer expired. Search again to refresh it.' }) });
  await assert.rejects(
    () => requestCompoundCheckout({
      storage, reviewed: null, reviewOnly: true, fetchImpl, buildApiUrl: (p) => p, authToken: 'tok', currency: 'usd',
    }),
    /expired/i,
  );
  assert.equal(shouldClearReviewedOnFailure({ reviewOnly: true, currentSignature: sig3, requestSignature: sig3 }), true);
  reviewed = null;
  assert.equal(summarizeReviewedQuote(reviewed, sig3), null);

  // 6. Restore original multi-pack cart, get quote, verify checkout behavior is unchanged:
  //    - transient 503 on Continue to Stripe keeps reviewed quote for retry with same idempotency key
  //    - 409 SHOP_PRICES_CHANGED replaces quote and updates totals
  //    - valid checkout submits exact expectedTotalCents & priceBookVersion
  writeShopCart(storage, cart);
  const sig4 = basketSignature(readShopCart(storage));
  nextReply = (_url, body) => quoteServer(body);
  const refreshed = await requestCompoundCheckout({
    storage, reviewed: null, reviewOnly: true, fetchImpl, buildApiUrl: (p) => p, authToken: 'tok', currency: 'usd',
  });
  reviewed = refreshed.reviewed;
  assert.equal(reviewed.quote.totalCents, originalTotalCents);

  nextReply = () => ({ ok: false, status: 503, json: async () => ({ error: 'Compound checkout is temporarily unavailable. Please retry.' }) });
  await assert.rejects(
    () => requestCompoundCheckout({
      storage, reviewed, reviewOnly: false, fetchImpl, buildApiUrl: (p) => p, authToken: 'tok', randomId: () => 'retry-key-1', currency: 'usd',
    }),
    /temporarily unavailable/i,
  );
  assert.equal(
    shouldClearReviewedOnFailure({ reviewOnly: false, currentSignature: sig4, requestSignature: sig4 }),
    false,
    'transient checkout 503 on an unchanged cart preserves existing retry behavior',
  );
  assert.equal(
    shouldClearReviewedOnFailure({ reviewOnly: false, currentSignature: sig3, requestSignature: sig4 }),
    true,
    'cart edit during checkout clears stale reviewed state',
  );

  const repricedQuote = { ...reviewed.quote, totalCents: originalTotalCents + 100 };
  nextReply = () => ({ ok: false, status: 409, json: async () => ({ code: 'SHOP_PRICES_CHANGED', quote: repricedQuote }) });
  const changed = await requestCompoundCheckout({
    storage, reviewed, reviewOnly: false, fetchImpl, buildApiUrl: (p) => p, authToken: 'tok', randomId: () => 'retry-key-2', currency: 'usd',
  });
  assert.equal(changed.kind, 'prices_changed');
  reviewed = changed.reviewed;
  assert.equal(summarizeReviewedQuote(reviewed, sig4).combinedCompounds[0].totalMg, 20);

  nextReply = () => ({ ok: true, status: 200, json: async () => ({ url: 'https://checkout.stripe.com/c/pay/cs_test_1', orderId: `pc_${'b'.repeat(64)}` }) });
  const checkout = await requestCompoundCheckout({
    storage, reviewed, reviewOnly: false, fetchImpl, buildApiUrl: (p) => p, authToken: 'tok', randomId: () => 'retry-key-3', currency: 'usd',
  });
  assert.equal(checkout.kind, 'redirect');
  const lastCheckout = requests.at(-1);
  assert.equal(lastCheckout.url, '/compound-shop/checkout');
  assert.equal(lastCheckout.body.expectedTotalCents, originalTotalCents + 100);
  assert.equal(lastCheckout.body.idempotencyKey, 'retry-key-1', 'checkout retry preserves idempotency key');
});

await test('manual submission snapshots only cart lines and removes only confirmed entries', async () => {
  const storage = memoryStorage();
  const cart = addShopPack([], offer({ source: 'stock', rowId: '42', code: 'BAS 1001', smiles: 'CCO', availableMg: 25 }), 5);
  writeShopCart(storage, cart);
  const manualAddresses = { billing: { line1: 'Private billing' }, shipping: { line1: 'Private delivery' } };
  const orderId = 'pc_' + 'c'.repeat(64);
  const quote = { currency: 'usd', totalCents: 123, priceBookVersion: 'fixture' };
  const reviewed = { signature: basketSignature(cart), quote };
  const result = await requestCompoundCheckout({ storage, reviewed, manualAddresses, currency: 'usd',
    buildApiUrl: path => path, randomId: () => 'attempt', fetchImpl: async (url, options) => {
      assert.equal(url, '/compound-shop/checkout/manual');
      const sent = JSON.parse(options.body);
      assert.deepEqual(sent.billing, manualAddresses.billing);
      assert.deepEqual(sent.shipping, manualAddresses.shipping);
      assert.equal(sent.expectedTotalCents, 123);
      return { ok: true, json: async () => ({ orderId, status: 'submitted' }) };
    } });
  assert.deepEqual(result, { kind: 'order', orderId });
  const snapshot = JSON.parse(storage.getItem('compoundOrderCart:' + orderId));
  assert.deepEqual(snapshot, cart);
  assert.ok(!storage.getItem('compoundCheckoutAttempt').includes('Private'));
  const order = { status: 'submitted', orderMethod: 'manual', items: [{ source: 'stock', rowId: '42', amountMg: 5, quantity: 1 }] };
  assert.deepEqual(cartAfterConfirmedOrder(cart, order, snapshot), []);
  assert.equal(cartAfterConfirmedOrder([{ ...cart[0], quantity: 2 }], order, snapshot).length, 1);
});

await test('a gateway page or an empty reply never shows parser text and keeps the cart', async () => {
  const minted = offer({});
  const cart = addShopPack([], minted, 5);
  const quote = quoteCompoundCart([{ offerToken: minted.token, amountMg: 5, quantity: 1 }], { secret: SECRET, now: NOW, currency: 'usd' });
  for (const body of ['<html>502 Bad Gateway</html>', '']) for (const submitting of [false, true]) {
    const storage = memoryStorage();
    writeShopCart(storage, cart);
    const error = await requestCompoundCheckout({
      storage, reviewed: submitting ? { signature: basketSignature(cart), quote } : null, reviewOnly: !submitting,
      fetchImpl: async () => new Response(body, { status: 502 }), buildApiUrl: (route) => route, authToken: 'tok', currency: 'usd',
    }).catch((caught) => caught);
    assert.match(error.message, submitting ? /did not confirm your order/ : /could not be checked right now/);
    assert.equal(readShopCart(storage).length, 1);
  }
});

await test('review-order.jsx wires validated quote summary, clears reviewed on refresh/failure, and never totals raw cart', () => {
  assert.ok(reviewPage.includes("from '@/utils/reviewOrderQuote'"));
  assert.ok(reviewPage.includes('const quote = activeReviewedQuote(reviewed, signature);'));
  assert.ok(reviewPage.includes('const quoteSummary = summarizeQuoteQuantities(quote);'));
  assert.ok(reviewPage.includes('if (reviewOnly) {\n      reviewedRef.current = null;\n      setReviewed(null);\n    }'));
  assert.ok(reviewPage.includes('shouldClearReviewedOnFailure({ reviewOnly, currentSignature: cartSignature(readShopCart(localStorage)), requestSignature: signature })'));
  assert.ok(reviewPage.includes('<th className="p-2">Quoted mg</th>'));
  assert.ok(reviewPage.includes('formatQuotedMg(totalMg)'));
  assert.ok(reviewPage.includes('aria-label="Combined quoted totals by compound"'));
  assert.ok(reviewPage.includes('aria-label="Quoted quantities and stock availability"'));
  assert.ok(reviewPage.includes('quoteSummary.inventoryNotice.title'));
  assert.ok(reviewPage.includes('quoteSummary.inventoryNotice.body'));
  assert.ok(reviewPage.includes('if (!activeReviewedQuote(result.reviewed, signature))'));

  // Raw cart cards above the verified quote must not display unvalidated total mg.
  const cartCardsSection = reviewPage.split('return <div')[1].split('{quote && quoteSummary &&')[0];
  assert.equal(cartCardsSection.includes('formatQuotedMg'), false);
  assert.equal(cartCardsSection.includes('combinedCompounds'), false);
  assert.equal(cartCardsSection.includes('quoteSummary'), false);
});

await test('review-order.jsx shows each message once: button results beside the buttons, the rest above the cart', () => {
  assert.equal(reviewPage.split('{notice.text}').length - 1, 2);
  const [aboveForm, form] = reviewPage.split('<form ');
  assert.ok(aboveForm.includes("notice.place === 'cart' && <p role=\"alert\""));
  assert.ok(form.includes("notice.place === 'actions' && <p role=\"alert\""));
  assert.ok(reviewPage.includes("loadQuoteOrCheckout = async (reviewOnly = false, place = 'actions')"));
  assert.ok(reviewPage.includes("cart.every(isOwnedCartItem)) loadQuoteOrCheckout(true, 'cart')"));
});

await test('changing a quantity keeps keyboard focus: only a submission locks the cart and addresses', () => {
  assert.ok(reviewPage.includes('setSubmitting(!reviewOnly);'));
  assert.ok(reviewPage.includes('value={item.quantity || 1} disabled={submitting}'));
  assert.ok(reviewPage.includes('<button type="button" disabled={submitting}'));
  assert.ok(reviewPage.includes('<fieldset disabled={submitting}'));
  assert.ok(reviewPage.includes('type="submit" disabled={busy || !quote}'));
  assert.equal(reviewPage.split('setBusy(false); setSubmitting(false);').length - 1, 1);
});

console.log(`\nreview-order quote verification: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
