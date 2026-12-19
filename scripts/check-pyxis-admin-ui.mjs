#!/usr/bin/env node
// Focused unit, contract, and UI integration checks for Pyxis Admin and the
// personal-customer signup business-profile framing.
//
// Runs directly in Bun or Node with zero external dependencies and no live calls.
// Usage:
//   bun scripts/check-pyxis-admin-ui.mjs
//   node scripts/check-pyxis-admin-ui.mjs

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PYXIS_ADMIN_STATUS_ENDPOINT,
  buildPyxisAdminAccountKey,
  canCommitPyxisAdminResponse,
  fetchPyxisAdminStatus,
  parsePyxisAdminStatus,
} from '../client/src/utils/pyxisAdminStatus.js';
import {
  PYXIS_ADMIN_ENDPOINTS,
  PyxisAdminApiError,
  applyAccountFilters,
  formatAddressLines,
  formatAdminMoney,
  formatPaymentStatus,
  getAccountStatusProtectionReason,
  getPyxisAdminAccount,
  getPyxisAdminAccountOrders,
  isAdminAccessRevokedError,
  isSelfAccount,
  isStaffAccount,
  listPyxisAdminAccounts,
  mergeUpdatedAccount,
  mergeUpdatedOrder,
  normalizeAccount,
  normalizeAdminOrder,
  setPyxisAdminAccountActive,
  setPyxisAdminOrderFulfillment,
} from '../client/src/utils/pyxisAdminApi.js';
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

check(
  'parsePyxisAdminStatus extracts optional actor identity when authorized',
  (() => {
    const parsed = parsePyxisAdminStatus({
      isPyxisAdmin: true,
      actor: { id: 'u-ops', username: 'ops_admin', email: 'ops@pyxis.example' },
    });
    return parsed.isPyxisAdmin === true
      && parsed.actor?.id === 'u-ops'
      && parsed.actor?.username === 'ops_admin'
      && parsed.actor?.email === 'ops@pyxis.example';
  })()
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
      return makeJsonResponse(200, { isPyxisAdmin: true, actor: { username: 'ops' } });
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
      && authResult.actor?.username === 'ops'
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

{
  const keyA = buildPyxisAdminAccountKey({ id: 'u1', username: 'alice', email: 'a@x.com', companyId: 'c1' });
  const keyB = buildPyxisAdminAccountKey({ id: 'u2', username: 'bob', email: 'b@x.com', companyId: 'c2' });
  const keyDemo = buildPyxisAdminAccountKey({ id: 'u1', username: 'alice', email: 'a@x.com', companyId: 'c1', demo: true });
  check(
    'stale-response guard rejects account switch, logout, token rotation, old seq, demo mismatch, and abort',
    keyA !== keyB && keyA !== keyDemo && buildPyxisAdminAccountKey(null) === ''
      && canCommitPyxisAdminResponse({ requestSeq: 3, currentSeq: 3, requestAccountKey: keyA, currentAccountKey: keyA, requestToken: 't1', currentToken: 't1' }) === true
      && canCommitPyxisAdminResponse({ requestSeq: 2, currentSeq: 3, requestAccountKey: keyA, currentAccountKey: keyA, requestToken: 't1', currentToken: 't1' }) === false
      && canCommitPyxisAdminResponse({ requestSeq: 3, currentSeq: 3, requestAccountKey: keyA, currentAccountKey: keyB, requestToken: 't1', currentToken: 't1' }) === false
      && canCommitPyxisAdminResponse({ requestSeq: 3, currentSeq: 3, requestAccountKey: keyA, currentAccountKey: '', requestToken: 't1', currentToken: null }) === false
      && canCommitPyxisAdminResponse({ requestSeq: 3, currentSeq: 3, requestAccountKey: keyA, currentAccountKey: keyA, requestToken: 't1', currentToken: 't2' }) === false
      && canCommitPyxisAdminResponse({ requestSeq: 3, currentSeq: 3, requestAccountKey: keyA, currentAccountKey: keyA, requestToken: 't1', currentToken: 't1', aborted: true }) === false
  );
}

// --- 2. Isolated API adapter & domain contracts ------------------------------
console.log('\n[pyxis-admin-ui] 2. Isolated API adapter & domain contracts');

check(
  'PYXIS_ADMIN_ENDPOINTS matches expected REST paths and URL-encodes parameters',
  PYXIS_ADMIN_ENDPOINTS.accounts({ q: '', page: 1 }) === '/pyxis-admin/accounts?q=&page=1'
    && PYXIS_ADMIN_ENDPOINTS.accounts({ q: 'alice@lab.org', page: 2, status: 'disabled' }) === '/pyxis-admin/accounts?q=alice%40lab.org&page=2&status=disabled'
    && PYXIS_ADMIN_ENDPOINTS.accountDetail('acc/1') === '/pyxis-admin/accounts/acc%2F1'
    && PYXIS_ADMIN_ENDPOINTS.accountOrders('acc/1') === '/pyxis-admin/accounts/acc%2F1/orders'
    && PYXIS_ADMIN_ENDPOINTS.updateAccount('acc-1') === '/pyxis-admin/accounts/acc-1'
    && PYXIS_ADMIN_ENDPOINTS.updateOrderFulfillment('pc_abc') === '/pyxis-admin/orders/pc_abc/fulfillment'
);

{
  const calls = [];
  const listRes = await listPyxisAdminAccounts({
    q: 'acme',
    page: 2,
    status: 'active',
    token: 'tok-ops',
    buildApiUrl: buildStagingApiUrl,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return makeJsonResponse(200, {
        accounts: [
          {
            _id: 'acc-1',
            username: 'alice',
            email: 'alice@acme.bio',
            companyName: 'Acme Therapeutics',
            simulationTokens: 120,
            role: 'owner',
            active: true,
            orderCount: 2,
          },
        ],
        pagination: { page: 2, pageSize: 20, total: 25, totalPages: 2 },
      });
    },
  });
  check(
    'listPyxisAdminAccounts calls scoped paginated endpoint and normalizes accounts + pagination',
    calls[0].url === '/staging/api/pyxis-admin/accounts?q=acme&page=2&status=active'
      && calls[0].init.headers.Authorization === 'Bearer tok-ops'
      && listRes.accounts.length === 1
      && listRes.accounts[0].id === 'acc-1'
      && listRes.accounts[0].organization === 'Acme Therapeutics'
      && listRes.accounts[0].credits === 120
      && listRes.accounts[0].active === true
      && listRes.pagination.page === 2
      && listRes.pagination.total === 25
      && listRes.pagination.hasPrevPage === true
      && listRes.pagination.hasNextPage === false
  );
}

{
  const detail = await getPyxisAdminAccount('acc-1', {
    token: 'tok-ops',
    buildApiUrl: buildRootApiUrl,
    fetchImpl: async () =>
      makeJsonResponse(200, {
        account: {
          id: 'acc-1',
          username: 'alice',
          fullName: 'Alice Lind',
          email: 'alice@acme.bio',
          phone: '+31 20 555 0100',
          organization: 'Acme Therapeutics',
          companyId: 'cmp-1',
          credits: 120,
          active: true,
          role: 'owner',
        },
      }),
  });
  check(
    'getPyxisAdminAccount normalizes contact, organization, credits, and legacy role',
    detail.account.id === 'acc-1'
      && detail.account.fullName === 'Alice Lind'
      && detail.account.phone === '+31 20 555 0100'
      && detail.account.organization === 'Acme Therapeutics'
      && detail.account.credits === 120
      && detail.account.role === 'owner'
  );
}

{
  const ordersRes = await getPyxisAdminAccountOrders('acc-1', {
    token: 'tok-ops',
    buildApiUrl: buildRootApiUrl,
    fetchImpl: async () =>
      makeJsonResponse(200, {
        orders: [
          {
            orderId: 'pc_01',
            status: 'paid',
            fulfillmentStatus: 'pending',
            currency: 'eur',
            totalCents: 45000,
            items: [
              { code: 'RPX-101', source: 'real', amountMg: 5, quantity: 2, unitAmountCents: 22500, lineTotalCents: 45000 },
            ],
            customer: {
              name: 'Alice Lind',
              email: 'alice@acme.bio',
              address: { line1: 'Science Park 1', postal_code: '1098 XG', city: 'Amsterdam', country: 'NL' },
            },
            shipping: {
              name: 'Acme Receiving Dock',
              address: { line1: 'Lab Lane 4', postal_code: '1098 XH', city: 'Amsterdam', country: 'NL' },
            },
          },
        ],
      }),
  });
  const order = ordersRes.orders[0];
  check(
    'getPyxisAdminAccountOrders normalizes addresses, quantities, totals, paymentStatus, and fulfillmentStatus separately',
    ordersRes.orders.length === 1
      && order.orderId === 'pc_01'
      && order.paymentStatus === 'paid'
      && order.fulfillmentStatus === 'pending'
      && order.items[0].totalMg === 10
      && order.totalPacks === 2
      && order.totalMg === 10
      && formatAdminMoney(order.totalCents, order.currency).includes('450.00')
      && formatAddressLines(order.billing).includes('Science Park 1')
      && formatAddressLines(order.shipping).includes('Acme Receiving Dock')
      && formatPaymentStatus(order.paymentStatus).label === 'Paid'
  );
}

{
  const patchCalls = [];
  const existing = normalizeAccount({
    id: 'acc-1',
    username: 'alice',
    email: 'alice@acme.bio',
    organization: 'Acme Therapeutics',
    credits: 120,
    active: true,
  });
  const updated = await setPyxisAdminAccountActive('acc-1', false, {
    existingAccount: existing,
    token: 'tok-ops',
    buildApiUrl: buildRootApiUrl,
    fetchImpl: async (url, init) => {
      patchCalls.push({ url, method: init.method, body: JSON.parse(init.body) });
      // Minimal PATCH response should preserve existing fields via mergeUpdatedAccount.
      return makeJsonResponse(200, { id: 'acc-1', active: false, auditId: 'aud-99', updatedAt: '2026-12-19T18:00:00Z' });
    },
  });
  check(
    'setPyxisAdminAccountActive sends exact {active} PATCH payload and preserves profile fields on minimal response',
    patchCalls.length === 1
      && patchCalls[0].url === '/api/pyxis-admin/accounts/acc-1'
      && patchCalls[0].method === 'PATCH'
      && JSON.stringify(patchCalls[0].body) === JSON.stringify({ active: false })
      && updated.account.active === false
      && updated.account.email === 'alice@acme.bio'
      && updated.account.organization === 'Acme Therapeutics'
      && updated.account.credits === 120
      && updated.audit?.id === 'aud-99'
  );
}

{
  const fulfillmentCalls = [];
  const existingOrder = normalizeAdminOrder({
    orderId: 'pc_01',
    status: 'paid',
    fulfillmentStatus: 'pending',
    currency: 'usd',
    totalCents: 18000,
    items: [{ code: 'STK-9', source: 'stock', amountMg: 10, quantity: 1, unitAmountCents: 18000, lineTotalCents: 18000 }],
    customer: { name: 'Alice', address: { line1: '1 Main St', city: 'Boston', country: 'US' } },
    shipping: { name: 'Lab B', address: { line1: '2 Lab Rd', city: 'Boston', country: 'US' } },
  });

  const completed = await setPyxisAdminOrderFulfillment('pc_01', 'completed', {
    existingOrder,
    token: 'tok-ops',
    buildApiUrl: buildRootApiUrl,
    fetchImpl: async (url, init) => {
      fulfillmentCalls.push({ url, method: init.method, body: JSON.parse(init.body) });
      // Minimal PATCH response with only fulfillmentStatus must preserve paymentStatus, items, addresses, and totals.
      return makeJsonResponse(200, { orderId: 'pc_01', fulfillmentStatus: 'completed', fulfilledAt: '2026-12-19T18:10:00Z' });
    },
  });

  const backToPending = await setPyxisAdminOrderFulfillment('pc_01', 'pending', {
    existingOrder: completed.order,
    token: 'tok-ops',
    buildApiUrl: buildRootApiUrl,
    fetchImpl: async (url, init) => {
      fulfillmentCalls.push({ url, method: init.method, body: JSON.parse(init.body) });
      return makeJsonResponse(200, { orderId: 'pc_01', fulfillmentStatus: 'pending' });
    },
  });

  let rejectedInvalid = false;
  try {
    await setPyxisAdminOrderFulfillment('pc_01', 'refunded', {
      token: 'tok-ops',
      buildApiUrl: buildRootApiUrl,
      fetchImpl: async () => makeJsonResponse(200, {}),
    });
  } catch (err) {
    rejectedInvalid = err instanceof PyxisAdminApiError && err.code === 'INVALID_FULFILLMENT_STATUS';
  }

  check(
    'setPyxisAdminOrderFulfillment toggles completed/pending independently while preserving payment status, items, totals, and addresses',
    fulfillmentCalls.length === 2
      && fulfillmentCalls[0].url === '/api/pyxis-admin/orders/pc_01/fulfillment'
      && fulfillmentCalls[0].method === 'PATCH'
      && JSON.stringify(fulfillmentCalls[0].body) === JSON.stringify({ fulfillmentStatus: 'completed' })
      && completed.order.fulfillmentStatus === 'completed'
      && completed.order.paymentStatus === 'paid'
      && completed.order.totalCents === 18000
      && completed.order.items.length === 1
      && completed.order.billing?.line1 === '1 Main St'
      && completed.order.shipping?.line1 === '2 Lab Rd'
      && JSON.stringify(fulfillmentCalls[1].body) === JSON.stringify({ fulfillmentStatus: 'pending' })
      && backToPending.order.fulfillmentStatus === 'pending'
      && backToPending.order.paymentStatus === 'paid'
      && rejectedInvalid
  );

  check(
    'mergeUpdatedOrder rejects unexpected fulfillment statuses instead of silently flipping state',
    mergeUpdatedOrder(existingOrder, { fulfillmentStatus: 'shipped' }) === null
  );
  check(
    'mergeUpdatedAccount preserves explicit active false',
    mergeUpdatedAccount(null, { id: 'x1', username: 'u', active: false }).account?.active === false
  );
}

// --- 3. Self & staff account protection rules --------------------------------
console.log('\n[pyxis-admin-ui] 3. Self, staff, and revocation protection');

{
  const currentUser = { id: 'u-ops', username: 'ops_admin', email: 'ops@pyxis.bio', role: 'owner' };
  const selfAcc = normalizeAccount({ id: 'u-ops', username: 'ops_admin', email: 'ops@pyxis.bio', active: true, isPyxisAdmin: true });
  const staffAcc = normalizeAccount({ id: 'u-staff', username: 'kobi_staff', email: 'kobi@pyxis.bio', active: true, isStaff: true });
  const staffRoleAcc = normalizeAccount({ id: 'u-staff2', username: 'support', email: 's@pyxis.bio', active: true, role: 'pyxis_admin' });
  const legacyOwnerCustomer = normalizeAccount({ id: 'u-cust', username: 'alice', email: 'alice@acme.bio', active: true, role: 'owner' });
  const protectedCustomer = normalizeAccount({ id: 'u-prot', username: 'vip', email: 'vip@acme.bio', active: true, canToggleActive: false });

  check(
    'prevents self and staff/admin status changes while allowing legacy customer owner/member accounts',
    isSelfAccount(selfAcc, currentUser) === true
      && getAccountStatusProtectionReason(selfAcc, currentUser) !== null
      && isStaffAccount(staffAcc) === true
      && getAccountStatusProtectionReason(staffAcc, currentUser) !== null
      && isStaffAccount(staffRoleAcc) === true
      && getAccountStatusProtectionReason(staffRoleAcc, currentUser) !== null
      && isStaffAccount(legacyOwnerCustomer) === false
      && isSelfAccount(legacyOwnerCustomer, currentUser) === false
      && getAccountStatusProtectionReason(legacyOwnerCustomer, currentUser) === null
      && getAccountStatusProtectionReason(protectedCustomer, currentUser) !== null
  );

  check(
    'applyAccountFilters narrows active/disabled and customer/staff subsets accurately',
    applyAccountFilters([selfAcc, staffAcc, legacyOwnerCustomer], { typeFilter: 'customer' }).map((a) => a.id).join(',') === 'u-cust'
      && applyAccountFilters([selfAcc, staffAcc, legacyOwnerCustomer], { typeFilter: 'staff' }).length === 2
  );

  const staffProtected403 = new PyxisAdminApiError('Cannot disable staff account.', { status: 403, code: 'STAFF_ACCOUNT_PROTECTED' });
  const revoked403 = new PyxisAdminApiError('Pyxis Admin access required.', { status: 403, code: 'PYXIS_ADMIN_REQUIRED' });
  check(
    'isAdminAccessRevokedError distinguishes target-protection 403 from revoked-admin 403',
    isAdminAccessRevokedError(staffProtected403, { allowTargetProtection: true }) === false
      && isAdminAccessRevokedError(revoked403, { allowTargetProtection: true }) === true
      && isAdminAccessRevokedError(revoked403) === true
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

console.log(`\n[pyxis-admin-ui] ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
