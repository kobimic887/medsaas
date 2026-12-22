#!/usr/bin/env node
// Focused unit, contract, and UI integration checks for Pyxis Admin and the
// personal-customer signup business-profile framing.
//
// Feeds the client adapter with the server's own serializers, so a field rename on
// either side fails here. Runs in Bun or Node with no live calls.
// Usage:
//   bun scripts/check-pyxis-admin-ui.mjs
//   node scripts/check-pyxis-admin-ui.mjs

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PYXIS_ADMIN_STATUS_ENDPOINT,
  canCommitPyxisAdminResponse,
  fetchPyxisAdminStatus,
  parsePyxisAdminStatus,
} from '../client/src/utils/pyxisAdminStatus.js';
import {
  PYXIS_ADMIN_ENDPOINTS,
  PyxisAdminApiError,
  accountFromOrder,
  createPyxisAdminManualOrder,
  getUnpaidCheckoutNote,
  listPyxisAdminOrders,
  validateManualOrderLines,
  formatAddressLines,
  formatAdminMoney,
  formatPaymentStatus,
  getAccountStatusProtectionReason,
  getCustomerEditBlockReason,
  getFulfillmentBlockReason,
  getOrderAddressBlockReason,
  getPyxisAdminAccount,
  isAdminAccessRevokedError,
  listPyxisAdminAccounts,
  normalizeAccount,
  normalizeAdminOrder,
  orderAddressesOf,
  setPyxisAdminAccountActive,
  setPyxisAdminOrderFulfillment,
  updatePyxisAdminOrderAddresses,
  updatePyxisAdminProfile,
  validateAddressPair,
} from '../client/src/utils/pyxisAdminApi.js';
import { accountIdentityOf } from '../client/src/utils/authSession.js';
import {
  buildPaginationMeta,
  evaluateAccountStatusTarget,
  parseAccountsListQuery,
  orderStatusCondition,
  parseOrdersListQuery,
  parseStatusUpdateBody,
  serializeStaffAccount,
  serializeStaffAuditEntry,
  serializeStaffOrder,
} from '../server/utils/pyxisAdmin.js';
import { getVisiblePageDestinations } from '../client/src/utils/commandPalette.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath) => readFileSync(path.join(ROOT, relativePath), 'utf8');

let passed = 0;
let failed = 0;

function check(label, condition, detail = '') {
  if (condition) {
    console.log(`  ✓ ${label}`);
    passed += 1;
  } else {
    console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`);
    failed += 1;
  }
}

function makeJsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

const buildRootApiUrl = (endpoint) => `/api${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
const buildStagingApiUrl = (endpoint) => `/staging/api${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;

// --- 1. Status discovery & strict authorization parsing ----------------------
console.log('\n[pyxis-admin-ui] 1. Status discovery & stale-response guards');

check(
  'parsePyxisAdminStatus authorizes ONLY strict boolean isPyxisAdmin === true',
  parsePyxisAdminStatus({ isPyxisAdmin: true }).isPyxisAdmin === true
    && parsePyxisAdminStatus({ isPyxisAdmin: false }).isPyxisAdmin === false
    && parsePyxisAdminStatus({ isPyxisAdmin: 'true' }).isPyxisAdmin === false
    && parsePyxisAdminStatus({ isPyxisAdmin: 1 }).isPyxisAdmin === false
    && parsePyxisAdminStatus({}).isPyxisAdmin === false
    && parsePyxisAdminStatus(null).isPyxisAdmin === false
    && parsePyxisAdminStatus(undefined).isPyxisAdmin === false
);

{
  let fetchCalled = false;
  const noTokenResult = await fetchPyxisAdminStatus({
    token: '',
    buildApiUrl: buildRootApiUrl,
    fetchImpl: async () => {
      fetchCalled = true;
      return makeJsonResponse(200, { isPyxisAdmin: true });
    },
  });
  check(
    'fetchPyxisAdminStatus refuses missing token without calling fetch (avoids 401 logout)',
    !fetchCalled && noTokenResult.status === 'denied' && noTokenResult.isPyxisAdmin === false
  );
}

{
  const captured = [];
  const authResult = await fetchPyxisAdminStatus({
    token: 'tok-admin',
    buildApiUrl: buildStagingApiUrl,
    fetchImpl: async (url, init) => {
      captured.push({ url, init });
      return makeJsonResponse(200, { isPyxisAdmin: true });
    },
  });
  check(
    'fetchPyxisAdminStatus scopes URL via buildApiUrl and attaches Bearer token',
    captured.length === 1
      && captured[0].url === `/staging/api${PYXIS_ADMIN_STATUS_ENDPOINT}`
      && captured[0].init.method === 'GET'
      && captured[0].init.headers.Authorization === 'Bearer tok-admin'
      && authResult.status === 'authorized'
      && authResult.isPyxisAdmin === true
  );
}

{
  const denied403 = await fetchPyxisAdminStatus({
    token: 'tok-user',
    buildApiUrl: buildRootApiUrl,
    fetchImpl: async () => makeJsonResponse(403, { error: 'Forbidden' }),
  });
  const deniedFalse = await fetchPyxisAdminStatus({
    token: 'tok-user',
    buildApiUrl: buildRootApiUrl,
    fetchImpl: async () => makeJsonResponse(200, { isPyxisAdmin: false }),
  });
  const error500 = await fetchPyxisAdminStatus({
    token: 'tok-user',
    buildApiUrl: buildRootApiUrl,
    fetchImpl: async () => makeJsonResponse(500, { error: 'Upstream failure' }),
  });
  const errorNetwork = await fetchPyxisAdminStatus({
    token: 'tok-user',
    buildApiUrl: buildRootApiUrl,
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  check(
    'fetchPyxisAdminStatus handles 403, {isPyxisAdmin:false}, 500, and network error without auto-authorizing',
    denied403.status === 'denied' && denied403.isPyxisAdmin === false
      && deniedFalse.status === 'denied' && deniedFalse.isPyxisAdmin === false
      && error500.status === 'error' && error500.isPyxisAdmin === false && error500.error.includes('Upstream failure')
      && errorNetwork.status === 'error' && errorNetwork.isPyxisAdmin === false
  );
}

check(
  'access check is keyed on stable identity, so /validate-token enrichment does not reset the open screen',
  accountIdentityOf({ username: 'ops', companyId: 'c1' })
    === accountIdentityOf({ _id: 'u1', username: 'ops', email: 'ops@pyxis.test', companyId: 'c1' })
    && read('client/src/context/pyxisAdmin.jsx').includes('[authLoading, accountKey, activeToken, isDemoUser, refreshNonce]')
);

{
  const keyA = accountIdentityOf({ id: 'u1', username: 'alice', email: 'a@x.com', companyId: 'c1' });
  const keyB = accountIdentityOf({ id: 'u2', username: 'bob', email: 'b@x.com', companyId: 'c2' });
  const keyDemo = accountIdentityOf({ id: 'u1', username: 'alice', email: 'a@x.com', companyId: 'c1', demo: true });
  check(
    'stale-response guard rejects account switch, logout, token rotation, old seq, demo mismatch, and abort',
    keyA !== keyB && keyA !== keyDemo && accountIdentityOf(null) === ''
      && canCommitPyxisAdminResponse({ requestSeq: 3, currentSeq: 3, requestAccountKey: keyA, currentAccountKey: keyA, requestToken: 't1', currentToken: 't1' }) === true
      && canCommitPyxisAdminResponse({ requestSeq: 2, currentSeq: 3, requestAccountKey: keyA, currentAccountKey: keyA, requestToken: 't1', currentToken: 't1' }) === false
      && canCommitPyxisAdminResponse({ requestSeq: 3, currentSeq: 3, requestAccountKey: keyA, currentAccountKey: keyB, requestToken: 't1', currentToken: 't1' }) === false
      && canCommitPyxisAdminResponse({ requestSeq: 3, currentSeq: 3, requestAccountKey: keyA, currentAccountKey: '', requestToken: 't1', currentToken: null }) === false
      && canCommitPyxisAdminResponse({ requestSeq: 3, currentSeq: 3, requestAccountKey: keyA, currentAccountKey: keyA, requestToken: 't1', currentToken: 't2' }) === false
      && canCommitPyxisAdminResponse({ requestSeq: 3, currentSeq: 3, requestAccountKey: keyA, currentAccountKey: keyA, requestToken: 't1', currentToken: 't1', aborted: true }) === false
  );
}

// --- 2. Adapter against the real server contract -----------------------------
console.log('\n[pyxis-admin-ui] 2. Adapter against the real server contract');

const oid = (hex) => ({ toString: () => hex.repeat(24) });
const STAFF_ID = 'a'.repeat(24);
const adminUserIds = new Set([STAFF_ID, 'b'.repeat(24)]);
const userDoc = (hex, username, extra = {}) => ({
  _id: oid(hex), username, email: `${username}@acme.test`, companyId: `cust_${hex}`, role: 'member',
  isolatedTenant: true, active: true, verified: true, simulationTokens: 50, createdAt: '2026-12-19T10:00:00Z', ...extra,
});
const serialize = (user, extra = {}) => JSON.parse(JSON.stringify(serializeStaffAccount({
  user,
  company: { companyId: user.companyId, name: 'Acme Therapeutics', active: true },
  memberCount: 1,
  actorUserId: STAFF_ID,
  adminUserIds,
  demoUsername: 'demo',
  ...extra,
})));
const alice = userDoc('c', 'alice', { contactName: 'Alice Lind', phone: '+31 20 555 0100' });
const ORDER_ID = `pc_${'1'.repeat(64)}`;
const orderDoc = (extra = {}) => ({
  _id: ORDER_ID, status: 'paid', currency: 'eur', totalCents: 45000, paidAt: '2026-12-19T11:00:00Z',
  items: [{ source: 'real', code: 'RPX-101', rowId: '414', smiles: 'CCO', amountMg: 5, quantity: 2, unitAmountCents: 22500, lineTotalCents: 45000 }],
  customer: { name: 'Alice Lind', email: 'ap@acme.test', address: { line1: 'Science Park 1', postal_code: '1098 XG', city: 'Amsterdam', country: 'NL' } },
  shipping: { name: 'Acme Receiving Dock', address: { line1: 'Lab Lane 4', city: 'Amsterdam', country: 'NL' } },
  ...extra,
});
const serverOrder = (extra) => JSON.parse(JSON.stringify(serializeStaffOrder(orderDoc(extra))));
const request = (body, calls = [], status = 200) => ({
  token: 'tok-ops',
  buildApiUrl: buildStagingApiUrl,
  fetchImpl: async (url, init) => {
    calls.push({ url, method: init.method, auth: init.headers.Authorization, body: init.body && JSON.parse(init.body) });
    return makeJsonResponse(status, body);
  },
});

{
  const parse = (endpoint) => Object.fromEntries(new URL(endpoint, 'http://x').searchParams);
  const list = parseAccountsListQuery(parse(PYXIS_ADMIN_ENDPOINTS.accounts({ q: ' a@lab.org ', page: 2, status: 'disabled', accountType: 'customer' })));
  const defaults = parseAccountsListQuery(parse(PYXIS_ADMIN_ENDPOINTS.accounts()));
  const legacy = parseAccountsListQuery(parse(PYXIS_ADMIN_ENDPOINTS.accounts({ status: 'active', accountType: 'legacy' })));
  const detail = parse(PYXIS_ADMIN_ENDPOINTS.accountDetail('x/1', { ordersPage: 3 }));
  check(
    'list filters and paging are accepted and understood by the server query parser',
    !list.error && list.q === 'a@lab.org' && list.page === 2 && list.active === 'false' && list.accountType === 'customer'
      && defaults.active === 'all' && defaults.accountType === 'all'
      && legacy.active === 'true' && legacy.accountType === 'legacy'
      && parseOrdersListQuery({ page: detail.ordersPage }).page === 3
  );
  const routes = read('server/routes/pyxisAdmin.js');
  check(
    'every adapter path has a matching server route and IDs are URL-encoded',
    PYXIS_ADMIN_ENDPOINTS.accountStatus('x/1') === '/pyxis-admin/accounts/x%2F1/status'
      && PYXIS_ADMIN_ENDPOINTS.orderFulfillment('o1') === '/pyxis-admin/orders/o1/fulfillment'
      && ["get('/accounts'", "get('/accounts/:userId'", "patch('/accounts/:userId/status'", "patch('/orders/:orderId/fulfillment'"]
        .every((route) => routes.includes(route))
  );
}

{
  const calls = [];
  const result = await listPyxisAdminAccounts({
    page: 2,
    ...request({
      accounts: [serialize(alice, { orderSummary: { totalOrders: 2 } })],
      pagination: buildPaginationMeta({ page: 2, pageSize: 25, total: 26 }),
    }, calls),
  });
  const account = result.accounts[0];
  check(
    'account list shows contact, organization, credits, order count, and pagination',
    calls[0].url === '/staging/api/pyxis-admin/accounts?page=2' && calls[0].auth === 'Bearer tok-ops'
      && account.id === 'c'.repeat(24) && account.email === 'alice@acme.test' && account.fullName === 'Alice Lind'
      && account.phone === '+31 20 555 0100' && account.organization === 'Acme Therapeutics'
      && account.credits === 50 && account.orderCount === 2 && account.accountType === 'customer'
      && result.pagination.totalPages === 2 && result.pagination.hasPrevPage && !result.pagination.hasNextPage
  );
}

{
  const audit = serializeStaffAuditEntry({ action: 'x', status: 'success', actorUsername: 'ops', nextActive: false, timestamp: '2026-12-19T12:00:00Z' });
  const detail = await getPyxisAdminAccount('c'.repeat(24), request({
    account: serialize(alice),
    orderSummary: { totalOrders: 21 },
    orders: [serverOrder()],
    ordersPagination: buildPaginationMeta({ page: 1, pageSize: 20, total: 21 }),
    recentStatusAudit: [audit],
  }));
  const order = detail.orders[0];
  check(
    'account detail carries orders with addresses, quantities, totals, and separate payment/fulfillment',
    detail.account.orderCount === 21 && detail.ordersPagination.hasNextPage && detail.auditTrail[0].actorUsername === 'ops'
      && order.paymentStatus === 'paid' && order.fulfillmentStatus === 'pending'
      && order.items[0].rowId === '414' && order.items[0].totalMg === 10 && order.totalPacks === 2 && order.totalMg === 10
      && formatAdminMoney(order.totalCents, order.currency).includes('450.00')
      && formatAddressLines(order.billing).join('|') === 'Alice Lind|Science Park 1|1098 XG Amsterdam|NL|ap@acme.test'
      && formatAddressLines(order.shipping).includes('Acme Receiving Dock')
      && formatPaymentStatus(order.paymentStatus).label === 'Paid'
  );
}

{
  const calls = [];
  const changed = await setPyxisAdminAccountActive('c'.repeat(24), false, request({
    account: serialize({ ...alice, active: false }), audit: null,
  }, calls));
  const completed = await setPyxisAdminOrderFulfillment(ORDER_ID, 'completed', request({
    order: serverOrder({ fulfillmentStatus: 'completed', fulfillmentUpdatedAt: '2026-12-19T12:00:00Z' }),
  }, calls));
  check(
    'enable/disable sends a body the server accepts, keeps the order count, and reports a missing audit entry',
    calls[0].method === 'PATCH' && calls[0].url.endsWith('/status') && !parseStatusUpdateBody(calls[0].body).error
      && changed.account.active === false && !Object.hasOwn(changed.account, 'orderCount') && changed.audit === null
  );
  check(
    'Completed toggles fulfillment only and keeps payment status, items, and totals',
    calls[1].method === 'PATCH' && JSON.stringify(calls[1].body) === '{"fulfillmentStatus":"completed"}'
      && completed.fulfillmentStatus === 'completed' && completed.paymentStatus === 'paid'
      && completed.items.length === 1 && completed.totalCents === 45000 && Boolean(completed.fulfillmentUpdatedAt)
  );
}

{
  let conflict;
  let malformed;
  try {
    await setPyxisAdminOrderFulfillment(ORDER_ID, 'completed', request({ error: 'Only paid, non-cancelled orders can be updated.' }, [], 409));
  } catch (error) { conflict = error; }
  try { await listPyxisAdminAccounts(request({})); } catch (error) { malformed = error; }
  check(
    'server refusals surface their message and malformed responses are errors, never empty lists',
    conflict instanceof PyxisAdminApiError && conflict.status === 409 && conflict.message.startsWith('Only paid')
      && malformed?.code === 'INVALID_RESPONSE'
  );
  check(
    'Completed is offered only for paid, non-cancelled orders, matching the server rule',
    getFulfillmentBlockReason(normalizeAdminOrder(serverOrder())) === null
      && getFulfillmentBlockReason(normalizeAdminOrder(serverOrder({ status: 'awaiting_payment' }))) !== null
      && getFulfillmentBlockReason(normalizeAdminOrder(serverOrder({ fulfillmentStatus: 'cancelled' }))) !== null
  );
}

// --- 3. Self & staff account protection rules --------------------------------
console.log('\n[pyxis-admin-ui] 3. Self, staff, and revocation protection');

{
  const me = { username: 'ops' };
  const reason = (user) => getAccountStatusProtectionReason(normalizeAccount(serialize(user)), me);
  check(
    'own, staff, and demo accounts are locked while customers and company owners can be changed',
    reason(userDoc('a', 'ops'))?.includes('your own') && reason(userDoc('b', 'ops2'))?.includes('staff')
      && reason(userDoc('d', 'demo'))?.includes('demo')
      && reason(alice) === null && reason(userDoc('e', 'boss', { role: 'owner', isolatedTenant: false })) === null
      && getAccountStatusProtectionReason(normalizeAccount({ userId: 'x', username: 'x' }), me) !== null
  );
  const targets = [userDoc('a', 'ops'), userDoc('b', 'ops2'), userDoc('d', 'demo')]
    .map((targetUser) => evaluateAccountStatusTarget({ actorUserId: STAFF_ID, targetUser, adminUserIds, demoUsername: 'demo' }));
  check(
    'a protected-target 403 stays on screen; any other 403 closes it',
    targets.every(({ status, code, error }) => status === 403 && !isAdminAccessRevokedError(new PyxisAdminApiError(error, { status, code })))
      && isAdminAccessRevokedError(new PyxisAdminApiError('x', { status: 403, code: 'PYXIS_ADMIN_REQUIRED' }))
      && isAdminAccessRevokedError(new PyxisAdminApiError('Account disabled', { status: 403 }))
      && !isAdminAccessRevokedError(new PyxisAdminApiError('x', { status: 409 }))
  );
}

// --- 4. Navigation gating, signup model & screen invariants ------------------
console.log('\n[pyxis-admin-ui] 4. Navigation gating, signup model & screen invariants');

{
  const memberDest = getVisiblePageDestinations({ isAdmin: false, isPyxisAdmin: false });
  const companyAdminDest = getVisiblePageDestinations({ isAdmin: true, isPyxisAdmin: false });
  const pyxisAdminDest = getVisiblePageDestinations({ isAdmin: false, isPyxisAdmin: true });
  const bothDest = getVisiblePageDestinations({ isAdmin: true, isPyxisAdmin: true });

  check(
    'command palette gates Pyxis Admin strictly on isPyxisAdmin and keeps it distinct from Company Admin',
    !memberDest.some((d) => d.path === '/dashboard/pyxis-admin')
      && !companyAdminDest.some((d) => d.path === '/dashboard/pyxis-admin')
      && companyAdminDest.some((d) => d.path === '/dashboard/company-admin')
      && pyxisAdminDest.some((d) => d.path === '/dashboard/pyxis-admin')
      && !pyxisAdminDest.some((d) => d.path === '/dashboard/company-admin')
      && bothDest.some((d) => d.path === '/dashboard/pyxis-admin')
      && bothDest.some((d) => d.path === '/dashboard/company-admin')
  );
}

{
  const signUp = read('client/src/pages/auth/sign-up.jsx');
  const routes = read('client/src/routes.jsx');
  const dashboardLayout = read('client/src/layouts/dashboard.jsx');
  const sidenav = read('client/src/widgets/layout/sidenav.jsx');
  const pyxisContext = read('client/src/context/pyxisAdmin.jsx');
  const pyxisPage = read('client/src/pages/dashboard/pyxis-admin.jsx');
  const authCtx = read('client/src/context/auth.jsx');

  check(
    'signup frames one personal customer login with organization for business profile (no team/company-admin implication)',
    signUp.includes('One personal customer login per signup')
      && signUp.includes('business profile')
      && signUp.includes('autoComplete="organization"')
      && !signUp.includes('Create your company')
      && !signUp.includes('Register your company')
      && !signUp.includes('branding and admin')
  );

  check(
    'legacy roles and Company Admin route remain preserved',
    authCtx.includes('role === "owner" || role === "admin"')
      && routes.includes('path: "/company-admin"')
      && routes.includes('adminOnly: true')
  );

  check(
    'Pyxis Admin route is lazy-loaded, distinct from Company Admin, and free of Material Tailwind',
    routes.includes('const PyxisAdmin = lazy(() => import("@/pages/dashboard/pyxis-admin"))')
      && routes.includes('path: "/pyxis-admin"')
      && routes.includes('pyxisAdminOnly: true')
      && !pyxisPage.includes('@material-tailwind/react')
      && !pyxisContext.includes('@material-tailwind/react')
  );

  check(
    'ordinary dashboard checks ONLY /pyxis-admin/status and never imports Pyxis Admin data adapter',
    dashboardLayout.includes('<PyxisAdminProvider>')
      && sidenav.includes('(!page.pyxisAdminOnly || isPyxisAdmin)')
      && pyxisContext.includes('fetchPyxisAdminStatus')
      && !pyxisContext.includes('pyxisAdminApi')
      && !pyxisContext.includes('/accounts')
      && !pyxisContext.includes('/orders')
  );

  check(
    'Pyxis Admin page includes ✓ Completed fulfillment checkbox, audited confirmation dialog (no window.confirm), and zero payment action controls',
    pyxisPage.includes('✓ Completed')
      && pyxisPage.includes('role="alertdialog"')
      && !pyxisPage.includes('window.confirm')
      && !/Refund order|Capture payment|Charge card|Continue to Stripe|Pay now/i.test(pyxisPage)
  );
}

console.log('\n[pyxis-admin-ui] 5. Staff manual orders (submitted, unpriced)');
{
  const manualDoc = orderDoc({
    _id: `pc_${'2'.repeat(64)}`, status: 'submitted', orderMethod: 'manual', currency: null, totalCents: null,
    createdByStaffUserId: STAFF_ID, paidAt: undefined,
    items: [{ source: 'manual', code: 'ABC-1', amountMg: 2.5, quantity: 3, unitAmountCents: null, lineTotalCents: null }],
  });
  const wire = JSON.parse(JSON.stringify(serializeStaffOrder(manualDoc)));
  const manual = normalizeAdminOrder(wire);
  check('staff serializer keeps unpriced manual order null, not 0/usd',
    wire.totalCents === null && wire.currency === null && wire.items[0].lineTotalCents === null && wire.items[0].unitAmountCents === null && wire.orderMethod === 'manual' && wire.recordedByStaff === true);
  check('adapter keeps manual order unpriced and labels submitted status',
    manual.totalCents === null && manual.currency === null && manual.isPriced === false
      && manual.items[0].lineTotalCents === null && formatPaymentStatus(manual.paymentStatus).label.startsWith('Submitted'));
  check('submitted orders stay blocked from fulfillment (paid-only policy)',
    getFulfillmentBlockReason(manual) === 'Available once the order is paid.');
  check('legacy paid order still serializes with its price and currency',
    serverOrder().totalCents === 45000 && serverOrder().currency === 'eur'
      && normalizeAdminOrder(serverOrder()).isPriced === true);
  check('legacy order without currency still defaults to usd/0',
    serializeStaffOrder(orderDoc({ currency: undefined, totalCents: undefined })).currency === 'usd');
  check('customer-placed manual order (submitted, nested contacts) shows both addresses',
    (() => {
      const o = normalizeAdminOrder(JSON.parse(JSON.stringify(serializeStaffOrder(orderDoc({ status: 'submitted', orderMethod: 'manual' })))));
      return formatAddressLines(o.billing).includes('Science Park 1') && formatAddressLines(o.shipping).includes('Lab Lane 4') && o.recordedByStaff === false;
    })());
  check('line validation mirrors server rules',
    validateManualOrderLines([]) !== null
      && validateManualOrderLines([{ code: '', amountMg: '1', quantity: '1' }]) !== null
      && validateManualOrderLines([{ code: 'A', amountMg: '0', quantity: '1' }]) !== null
      && validateManualOrderLines([{ code: 'A', amountMg: '1', quantity: '1.5' }]) !== null
      && validateManualOrderLines([{ code: 'A', amountMg: '1', quantity: '2' }]) === null);

  const calls = [];
  const posted = await createPyxisAdminManualOrder(
    'c'.repeat(24),
    { idempotencyKey: 'staff-key-12345', items: [{ code: 'ABC-1', amountMg: 2.5, quantity: 3, price: 99, totalCents: 1 }], billing: { name: 'A' }, shipping: { name: 'B' }, totalCents: 5 },
    request({ order: wire, idempotent: false }, calls, 201),
  );
  check('create posts only code/amount/quantity plus contacts and key (no price fields)',
    calls[0].method === 'POST' && calls[0].url.endsWith('/pyxis-admin/accounts/' + 'c'.repeat(24) + '/orders')
      && JSON.stringify(Object.keys(calls[0].body).sort()) === JSON.stringify(['billing', 'idempotencyKey', 'items', 'shipping'])
      && JSON.stringify(Object.keys(calls[0].body.items[0]).sort()) === JSON.stringify(['amountMg', 'code', 'quantity'])
      && posted.order.paymentStatus === 'submitted' && posted.idempotent === false);
  const rejected = await createPyxisAdminManualOrder('c'.repeat(24), { idempotencyKey: 'k', items: [], billing: {}, shipping: {} },
    request({ error: 'bad', code: 'INVALID_ITEMS' }, [], 400)).catch((e) => e);
  check('create surfaces server validation errors', rejected instanceof PyxisAdminApiError && rejected.status === 400 && rejected.code === 'INVALID_ITEMS');

  const form = read('client/src/components/PyxisAdminManualOrder.jsx');
  const pageSrc = read('client/src/pages/dashboard/pyxis-admin.jsx');
  check('manual order form uses the shared OrderAddresses contract and carries no price/payment inputs',
    /import \{[^}]*\bOrderAddresses\b[^}]*\} from "@\/components\/OrderAddresses"/.test(form) && form.includes('value={addresses}') && form.includes('onChange={setAddressDraft}')
      && !/<input[^>]*(price|currency|total|amountCents)/i.test(form));
  check('an edited retry of an already recorded order explains itself and does not block the form for good',
    /code === "IDEMPOTENCY_CONFLICT"\) \{[^}]*newIdempotencyKey\(\);[^}]*already recorded/.test(form));
  check('Pyxis Admin page mounts the manual order form per account',
    pageSrc.includes('<PyxisAdminManualOrder') && pageSrc.includes('key={activeAccount.id}'));
}

console.log('\n[pyxis-admin-ui] 6. Customer details and order addresses');
{
  const contact = (name) => ({ name, line1: 'Science Park 1', line2: '', city: 'Amsterdam', state: '', postal_code: '1098 XG', country: 'NL' });
  const userId = 'c'.repeat(24);
  const load = (extra) => getPyxisAdminAccount(userId, request({
    account: serialize(alice), orderSummary: { totalOrders: 0 }, orders: [], ordersPagination: {}, ...extra,
  }));
  const loaded = await load({ profileVersion: 'v1', orderAddresses: { billing: contact('Acme AP'), shipping: null } });
  const bare = await load({});
  check('account detail exposes defaults and version apart from the listed account',
    loaded.customerProfile.accountId === userId && loaded.customerProfile.profileVersion === 'v1'
      && loaded.customerProfile.orderAddresses.billing.postal_code === '1098 XG'
      && Object.values(loaded.customerProfile.orderAddresses.shipping).every((value) => value === '')
      && !Object.hasOwn(loaded.account, 'orderAddresses') && bare.customerProfile.profileVersion === '');

  const calls = [];
  await updatePyxisAdminProfile(userId, {
    profileVersion: 'v1', contactName: ' Alice ', phone: '', billing: { ...contact('Acme AP'), email: 'x@y.z' }, shipping: {}, credits: 9,
  }, request({ ok: true }, calls));
  check('profile save sends only the contract fields, with a blank address as null',
    calls[0].method === 'PATCH' && calls[0].url === `/staging/api/pyxis-admin/accounts/${userId}/profile`
      && JSON.stringify(calls[0].body) === JSON.stringify({ profileVersion: 'v1', contactName: 'Alice', phone: '', billing: contact('Acme AP'), shipping: null }));
  const badProfile = await updatePyxisAdminProfile(userId, {}, request({})).catch((error) => error);
  check('profile save without ok:true is an error', badProfile?.code === 'INVALID_RESPONSE');

  const versioned = (extra) => normalizeAdminOrder({ ...serverOrder(extra), addressVersion: 'a1' });
  const paid = versioned();
  const flat = orderAddressesOf(paid);
  check('order contacts convert to the flat editable shape',
    flat.billing.postal_code === '1098 XG' && flat.shipping.name === 'Acme Receiving Dock' && !Object.hasOwn(flat.billing, 'email'));
  const saved = await updatePyxisAdminOrderAddresses(ORDER_ID, { addressVersion: 'a1', billing: contact('A'), shipping: contact('B'), status: 'paid' },
    request({ order: { ...serverOrder(), addressVersion: 'a2' } }, calls));
  check('order address save sends version and both contacts only and returns the new version',
    calls[1].method === 'PATCH' && calls[1].url === `/staging/api/pyxis-admin/orders/${ORDER_ID}/addresses`
      && JSON.stringify(calls[1].body) === JSON.stringify({ addressVersion: 'a1', billing: contact('A'), shipping: contact('B') })
      && saved.addressVersion === 'a2' && saved.totalCents === 45000);

  const customer = normalizeAccount(serialize(alice));
  const manual = versioned({ status: 'submitted', orderMethod: 'manual' });
  check('only paid or submitted manual orders with a version are editable',
    getOrderAddressBlockReason(paid, customer) === null && getOrderAddressBlockReason(manual, customer) === null
      && ['awaiting_payment', 'payment_failed', 'expired'].every((status) => getOrderAddressBlockReason(versioned({ status }), customer) !== null)
      && getOrderAddressBlockReason(versioned({ status: 'submitted' }), customer) !== null
      && getOrderAddressBlockReason({ ...paid, addressVersion: '' }, customer) !== null);
  check('disabled, staff and demo accounts are read-only',
    getCustomerEditBlockReason(customer) === null
      && [{ ...alice, active: false }, userDoc('b', 'ops2'), userDoc('d', 'demo')].every((user) => {
        const account = normalizeAccount(serialize(user));
        return getCustomerEditBlockReason(account) !== null && getOrderAddressBlockReason(paid, account) !== null;
      }));
  check('defaults may be blank independently, order addresses may not, and partial ones are refused',
    validateAddressPair({ billing: {}, shipping: contact('B') }, { optional: true }) === null
      && validateAddressPair({}, { optional: true }) === null
      && validateAddressPair({ billing: contact('A'), shipping: {} })?.startsWith('Shipping')
      && validateAddressPair({ billing: { name: 'A' } }, { optional: true })?.startsWith('Billing')
      && validateAddressPair({ billing: { ...contact('A'), country: 'N1' }, shipping: contact('B') })?.includes('2-letter'));

  const editors = read('client/src/components/PyxisAdminAddressEditors.jsx');
  const page = read('client/src/pages/dashboard/pyxis-admin.jsx');
  check('both editors use shared OrderAddresses, state their scope, and the manual order gets the defaults',
    (editors.match(/<OrderAddresses\b/g) || []).length === 2
      && editors.includes('Saved orders keep their own addresses') && editors.includes('Changes this order only')
      && page.includes('<PyxisAdminCustomerProfile') && page.includes('<PyxisAdminOrderAddresses')
      && page.includes('defaultAddresses={activeProfile?.orderAddresses}'));
}

console.log('\n[pyxis-admin-ui] 7. Orders queue across customers');
{
  const summary = { userId: 'c'.repeat(24), username: 'alice', email: 'alice@acme.test', companyId: 'cust_c', companyName: 'Acme Therapeutics', active: true };
  const wire = (extra, account) => JSON.parse(JSON.stringify(serializeStaffOrder(orderDoc(extra), account)));
  const calls = [];
  const result = await listPyxisAdminOrders({
    q: ' RPX-101 ', page: 2, status: 'paid', fulfillmentStatus: 'pending',
    ...request({
      orders: [
        wire({}, summary),
        wire({ _id: `pc_${'3'.repeat(64)}`, status: 'awaiting_payment' }, { ...summary, userId: null, username: 'gone', email: null, companyName: null, active: null }),
      ],
      pagination: buildPaginationMeta({ page: 2, pageSize: 25, total: 27 }),
    }, calls),
  });
  const parse = (endpoint) => parseOrdersListQuery(Object.fromEntries(new URL(endpoint, 'http://x').searchParams));
  const sent = parse(calls[0].url);
  const defaults = parse(PYXIS_ADMIN_ENDPOINTS.orders());
  check('search, filters and page reach the server query parser',
    calls[0].method === 'GET' && calls[0].url.startsWith('/staging/api/pyxis-admin/orders?')
      && !sent.error && sent.q === 'RPX-101' && sent.page === 2 && sent.status === 'paid' && sent.fulfillmentStatus === 'pending'
      && defaults.status === 'all' && defaults.fulfillmentStatus === 'all' && defaults.page === 1
      && read('server/routes/pyxisAdmin.js').includes("get('/orders'"));

  const [known, orphan] = result.orders;
  check('each order carries its customer, lines, total and paging',
    known.account.username === 'alice' && known.account.companyName === 'Acme Therapeutics'
      && known.items[0].code === 'RPX-101' && known.totalCents === 45000
      && result.pagination.hasPrevPage && !result.pagination.hasNextPage && result.pagination.total === 27);
  check('an order opens its own account, and one without a login cannot be opened',
    accountFromOrder(known).id === 'c'.repeat(24) && accountFromOrder(known).email === 'alice@acme.test'
      && accountFromOrder(known).canToggleActive === false
      && accountFromOrder(orphan) === null && orphan.account.username === 'gone');
  check('never-paid card checkouts are flagged; paid and submitted orders are not',
    ['awaiting_payment', 'payment_failed', 'expired'].every((status) => getUnpaidCheckoutNote({ paymentStatus: status }) !== null)
      && ['paid', 'submitted'].every((status) => getUnpaidCheckoutNote({ paymentStatus: status }) === null)
      && getUnpaidCheckoutNote(orphan).includes('Do not ship'));
  const malformed = await listPyxisAdminOrders(request({})).catch((error) => error);
  check('a malformed queue response is an error, never an empty queue', malformed?.code === 'INVALID_RESPONSE');

  const queue = read('client/src/components/PyxisAdminOrdersQueue.jsx');
  const page = read('client/src/pages/dashboard/pyxis-admin.jsx');
  const options = (name) => [...queue.match(new RegExp(`${name} = \\[([\\s\\S]*?)\\];`))[1].matchAll(/value: "(\w+)"/g)].map((m) => m[1]);
  check('every filter option is accepted by the server',
    options('PAYMENT_OPTIONS').length > 1 && options('FULFILLMENT_OPTIONS').length > 1
      && options('PAYMENT_OPTIONS').every((status) => !parseOrdersListQuery({ status }).error)
      && options('FULFILLMENT_OPTIONS').every((fulfillmentStatus) => !parseOrdersListQuery({ fulfillmentStatus }).error));
  check('the queue opens on pending submitted or paid orders, without unpaid card checkouts',
    queue.includes('DEFAULT_FILTERS = Object.freeze({ q: "", status: "needs_action", fulfillmentStatus: "pending", page: 1 })')
      && queue.includes('useState(DEFAULT_FILTERS)') && options('PAYMENT_OPTIONS')[0] === 'needs_action'
      && JSON.stringify(orderStatusCondition(parse(PYXIS_ADMIN_ENDPOINTS.orders({ status: 'needs_action' })).status)) === '{"status":{"$in":["submitted","paid"]}}'
      && orderStatusCondition('all') === null && orderStatusCondition('expired').status === 'expired');
  check('queue data is dropped on account switch and 403, and stale responses are ignored',
    /<PyxisAdminOrdersQueue\s+key=\{accountKey\}/.test(page) && page.includes('onAccessRevoked={markDenied}')
      && queue.includes('isAdminAccessRevokedError(requestError)') && queue.includes('canCommitPyxisAdminResponse('));
  check('the status dialog covers the whole screen (space-y on its parent would leave a gap on top)',
    page.includes('className="fixed inset-0 !m-0 '));
  check('the queue is read-only: order changes keep one write path',
    !/setPyxisAdmin|updatePyxisAdmin|createPyxisAdmin|type="checkbox"/.test(queue));
}

console.log(`\n[pyxis-admin-ui] ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
