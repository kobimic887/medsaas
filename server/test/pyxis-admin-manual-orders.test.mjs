// Staff manual order recording: POST /api/pyxis-admin/accounts/:userId/orders.
// Route-level contract against in-memory collections (no Mongo, no Stripe),
// using the real shared address validator and manualOrderContacts.
//
// Run: bun server/test/pyxis-admin-manual-orders.test.mjs

import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { ObjectId } from 'mongodb';
import { createPyxisAdminRouter } from '../routes/pyxisAdmin.js';
import { validateOrderAddresses } from '../utils/orderAddresses.js';
import { parseStaffManualOrderBody, serializeStaffOrder } from '../utils/pyxisAdmin.js';

let passed = 0;
let failed = 0;
function check(label, condition, extra = '') {
  if (condition) { console.log(`  PASS ${label}`); passed += 1; } else { console.error(`  FAIL ${label}${extra ? ` — ${extra}` : ''}`); failed += 1; }
}

const STAFF = new ObjectId();
const OTHER_STAFF = new ObjectId();
const CUSTOMER = new ObjectId();
const INACTIVE = new ObjectId();
const DEMO = new ObjectId();
const NON_STAFF_ACTOR = new ObjectId();

const users = new Map([
  [STAFF, { _id: STAFF, username: 'staff', companyId: 'co_s', active: true, verified: true, simulationTokens: 5 }],
  [OTHER_STAFF, { _id: OTHER_STAFF, username: 'staff2', companyId: 'co_s', active: true, verified: true }],
  [CUSTOMER, { _id: CUSTOMER, username: 'alice', companyId: 'cust_a', active: true, simulationTokens: 50 }],
  [INACTIVE, { _id: INACTIVE, username: 'bob', companyId: 'cust_b', active: false }],
  [DEMO, { _id: DEMO, username: 'demo', companyId: 'demo_co', active: true }],
  [NON_STAFF_ACTOR, { _id: NON_STAFF_ACTOR, username: 'mallory', companyId: 'cust_m', active: true }],
]);
const stored = new Map();
const usersCollection = {
  findOne: async (q) => [...users.values()].find((u) => u._id.equals(q._id)) || null,
};
const ordersCollection = {
  insertOne: async (doc) => {
    if (stored.has(doc._id)) { const e = new Error('dup'); e.code = 11000; throw e; }
    stored.set(doc._id, structuredClone(doc));
  },
  findOne: async (q) => structuredClone(stored.get(q._id)) || null,
};

let actor = users.get(STAFF);
const auditCalls = [];
const app = express();
app.use(express.json());
app.use('/api/pyxis-admin', createPyxisAdminRouter({
  getUsers: () => usersCollection,
  getCompanies: () => ({}),
  getOrders: () => ordersCollection,
  getStaffAuditLogs: () => ({ insertOne: async (d) => auditCalls.push(d) }),
  middleware: [(req, _res, next) => { req.user = { username: actor.username }; req.dbUser = actor; next(); }],
  getRawAdminUserIds: () => `${STAFF},${OTHER_STAFF}`,
  getDemoUsername: () => 'demo',
}));
const server = app.listen(0);
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}/api/pyxis-admin`;
const post = async (userId, body) => {
  const res = await fetch(`${base}/accounts/${userId}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

const addr = (name) => ({ name, line1: 'Lab Lane 4', line2: '', city: 'Amsterdam', state: '', postal_code: '1098 XG', country: 'nl' });
const valid = (extra = {}) => ({
  idempotencyKey: 'staff-key-0001',
  items: [{ code: ' RPX-101 ', amountMg: 2.5, quantity: 3 }],
  billing: addr('Alice Lind'),
  shipping: addr('Receiving Dock'),
  ...extra,
});

try {
  console.log('\n[manual-orders] guards');
  actor = users.get(NON_STAFF_ACTOR);
  let r = await post(CUSTOMER.toString(), valid());
  check('non-staff actor gets 403 PYXIS_ADMIN_REQUIRED', r.status === 403 && r.body.code === 'PYXIS_ADMIN_REQUIRED' && stored.size === 0);
  actor = users.get(STAFF);
  r = await post('not-an-id', valid());
  check('malformed account id is 400', r.status === 400 && r.body.code === 'INVALID_USER_ID');
  r = await post(new ObjectId().toString(), valid());
  check('unknown account is 404', r.status === 404 && r.body.code === 'ACCOUNT_NOT_FOUND');
  r = await post(STAFF.toString(), valid());
  check('own account refused', r.status === 403 && r.body.code === 'PYXIS_ADMIN_SELF_PROTECTED');
  r = await post(OTHER_STAFF.toString(), valid());
  check('other staff account refused', r.status === 403 && r.body.code === 'PYXIS_ADMIN_STAFF_PROTECTED');
  r = await post(DEMO.toString(), valid());
  check('demo account refused', r.status === 403 && r.body.code === 'PYXIS_ADMIN_DEMO_PROTECTED');
  r = await post(INACTIVE.toString(), valid());
  check('disabled account refused with 409', r.status === 409 && r.body.code === 'ACCOUNT_INACTIVE');
  check('refused requests stored nothing', stored.size === 0);

  console.log('\n[manual-orders] validation');
  const bad = async (label, body, code) => {
    const res = await post(CUSTOMER.toString(), body);
    check(label, res.status === 400 && res.body.code === code, JSON.stringify(res.body));
  };
  await bad('missing key', valid({ idempotencyKey: '' }), 'INVALID_IDEMPOTENCY_KEY');
  await bad('short key', valid({ idempotencyKey: 'abc' }), 'INVALID_IDEMPOTENCY_KEY');
  await bad('no items', valid({ items: [] }), 'INVALID_ITEMS');
  await bad('too many lines', valid({ items: Array.from({ length: 26 }, (_, i) => ({ code: `C${i}`, amountMg: 1, quantity: 1 })) }), 'INVALID_ITEMS');
  await bad('blank code', valid({ items: [{ code: '  ', amountMg: 1, quantity: 1 }] }), 'INVALID_CODE');
  await bad('markup in code', valid({ items: [{ code: '<b>x</b>', amountMg: 1, quantity: 1 }] }), 'INVALID_CODE');
  for (const amountMg of [0, -1, 'abc', null, Infinity, 100001, 1e-9]) {
    await bad(`amount ${String(amountMg)}`, valid({ items: [{ code: 'A1', amountMg, quantity: 1 }] }), 'INVALID_AMOUNT');
  }
  for (const quantity of [0, -2, 1.5, 'x', null, 1001]) {
    await bad(`quantity ${String(quantity)}`, valid({ items: [{ code: 'A1', amountMg: 1, quantity }] }), 'INVALID_QUANTITY');
  }
  await bad('duplicate code+amount', valid({ items: [{ code: 'A1', amountMg: 1, quantity: 1 }, { code: 'A1', amountMg: 1, quantity: 2 }] }), 'DUPLICATE_LINE');
  await bad('incomplete billing', valid({ billing: { name: 'x' } }), 'INVALID_ADDRESS');
  await bad('bad country code', valid({ shipping: { ...addr('S'), country: 'Netherlands' } }), 'INVALID_ADDRESS');
  await bad('missing shipping', valid({ shipping: undefined }), 'INVALID_ADDRESS');
  check('validation failures stored nothing', stored.size === 0);
  assert.throws(() => parseStaffManualOrderBody(null, { validateOrderAddresses }));

  console.log('\n[manual-orders] create + idempotency');
  const before = JSON.stringify(users.get(CUSTOMER));
  r = await post(CUSTOMER.toString(), valid({ status: 'paid', totalCents: 999, currency: 'usd', paidAt: 'x', fulfillmentStatus: 'completed', simulationTokens: 1e6, items: [{ code: ' RPX-101 ', amountMg: 2.5, quantity: 3, lineTotalCents: 5, unitAmountCents: 5, price: 5 }] }));
  check('creates 201 submitted/manual', r.status === 201 && r.body.order.status === 'submitted' && r.body.order.orderMethod === 'manual' && r.body.idempotent === false, JSON.stringify(r.body));
  const doc = [...stored.values()][0];
  check('stored doc is unpriced and unpaid despite hostile body fields',
    doc.status === 'submitted' && doc.orderMethod === 'manual' && doc.totalCents === null && doc.currency === null
      && doc.items[0].lineTotalCents === null && doc.items[0].unitAmountCents === null && doc.fulfillmentStatus === 'pending'
      && !('paidAt' in doc) && doc.items[0].price === undefined);
  check('stored order owned by target account, tagged with staff actor',
    doc.username === 'alice' && doc.companyId === 'cust_a' && doc.userId === CUSTOMER.toString() && doc.createdByStaffUserId === STAFF.toString() && /^pc_[a-f0-9]{64}$/.test(doc._id));
  check('nested customer/shipping {name,address:{...}}',
    doc.customer.name === 'Alice Lind' && doc.customer.address.line1 === 'Lab Lane 4' && doc.customer.address.postal_code === '1098 XG'
      && doc.shipping.name === 'Receiving Dock' && doc.shipping.address.country === 'NL');
  check('code trimmed, amounts kept', doc.items[0].code === 'RPX-101' && doc.items[0].amountMg === 2.5 && doc.items[0].quantity === 3 && doc.items[0].source === 'manual');
  check('response serializes null totals, nested addresses and staff flag',
    r.body.order.totalCents === null && r.body.order.currency === null && r.body.order.items[0].lineTotalCents === null
      && r.body.order.billingContact.address.line1 === 'Lab Lane 4' && r.body.order.shippingContact.name === 'Receiving Dock' && r.body.order.recordedByStaff === true);
  check('credits and account untouched', JSON.stringify(users.get(CUSTOMER)) === before);
  check('response carries no payment internals', !/stripe|checkout|staffRequestHash/i.test(JSON.stringify(r.body)));

  const again = await post(CUSTOMER.toString(), valid());
  check('same key + same content replays 200 without a second order', again.status === 200 && again.body.idempotent === true && again.body.order.orderId === r.body.order.orderId && stored.size === 1);
  const conflict = await post(CUSTOMER.toString(), valid({ items: [{ code: 'RPX-101', amountMg: 2.5, quantity: 4 }] }));
  check('same key + different content is 409 conflict', conflict.status === 409 && conflict.body.code === 'IDEMPOTENCY_CONFLICT' && stored.size === 1);
  const second = await post(CUSTOMER.toString(), valid({ idempotencyKey: 'staff-key-0002' }));
  check('new key creates a distinct order', second.status === 201 && second.body.order.orderId !== r.body.order.orderId && stored.size === 2);

  console.log('\n[manual-orders] serializer');
  const legacy = serializeStaffOrder({ _id: 'pc_x', status: 'paid', currency: 'eur', totalCents: 100, items: [{ code: 'A', quantity: 1, amountMg: 1, unitAmountCents: 100, lineTotalCents: 100 }] });
  check('legacy priced order unchanged', legacy.totalCents === 100 && legacy.currency === 'eur' && legacy.recordedByStaff === false && legacy.orderMethod === null);
  const customerManual = serializeStaffOrder({ _id: 'pc_y', status: 'submitted', orderMethod: 'manual', currency: null, totalCents: null, items: [{ code: 'A', quantity: 1, amountMg: 1 }], customer: { name: 'C', address: { line1: 'L', country: 'NL' } }, shipping: { name: 'S', address: { line1: 'M', country: 'NL' } } });
  check('customer manual order: submitted, unpriced, both addresses', customerManual.status === 'submitted' && customerManual.totalCents === null && customerManual.currency === null && customerManual.billingContact.address.line1 === 'L' && customerManual.shippingContact.address.line1 === 'M' && customerManual.recordedByStaff === false);
} finally {
  server.close();
}

console.log(`\n[manual-orders] ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
