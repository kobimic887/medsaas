// Pyxis Admin API adapter and pure normalizers for server/routes/pyxisAdmin.js.
//
//   GET   /api/pyxis-admin/accounts?q&page&pageSize&active&accountType
//   GET   /api/pyxis-admin/accounts/:id?ordersPage   -> account + its orders + audit
//   GET   /api/pyxis-admin/orders?q&page&status&fulfillmentStatus -> all customers, newest first
//   PATCH /api/pyxis-admin/accounts/:id/status          { active }
//   PATCH /api/pyxis-admin/accounts/:id/profile         { profileVersion, contactName, phone, billing, shipping }
//   PATCH /api/pyxis-admin/orders/:id/addresses         { addressVersion, billing, shipping }
//   PATCH /api/pyxis-admin/orders/:id/fulfillment       { fulfillmentStatus }
//   POST  /api/pyxis-admin/accounts/:id/orders          { idempotencyKey, items, billing, shipping }
//
// Pure ES module (no React or Vite-only imports) so it is directly testable in
// Bun/Node. scripts/check-pyxis-admin-ui.mjs feeds it the server's own serializers.

export const PYXIS_ADMIN_REQUEST_TIMEOUT_MS = 15_000;

export const PYXIS_ADMIN_ENDPOINTS = Object.freeze({
  accounts({ q = '', page = 1, status = 'all', accountType = 'all' } = {}) {
    const params = new URLSearchParams({ page: String(page) });
    if (q.trim()) params.set('q', q.trim());
    if (status === 'active') params.set('active', 'true');
    if (status === 'disabled') params.set('active', 'false');
    if (accountType !== 'all') params.set('accountType', accountType);
    return `/pyxis-admin/accounts?${params.toString()}`;
  },
  accountDetail(accountId, { ordersPage = 1 } = {}) {
    return `/pyxis-admin/accounts/${encodeURIComponent(String(accountId))}?ordersPage=${ordersPage}`;
  },
  accountStatus(accountId) {
    return `/pyxis-admin/accounts/${encodeURIComponent(String(accountId))}/status`;
  },
  accountProfile(accountId) {
    return `/pyxis-admin/accounts/${encodeURIComponent(String(accountId))}/profile`;
  },
  orderAddresses(orderId) {
    return `/pyxis-admin/orders/${encodeURIComponent(String(orderId))}/addresses`;
  },
  accountOrders(accountId) {
    return `/pyxis-admin/accounts/${encodeURIComponent(String(accountId))}/orders`;
  },
  orders({ q = '', page = 1, status = 'all', fulfillmentStatus = 'all' } = {}) {
    const params = new URLSearchParams({ page: String(page) });
    if (q.trim()) params.set('q', q.trim());
    if (status !== 'all') params.set('status', status);
    if (fulfillmentStatus !== 'all') params.set('fulfillmentStatus', fulfillmentStatus);
    return `/pyxis-admin/orders?${params.toString()}`;
  },
  orderFulfillment(orderId) {
    return `/pyxis-admin/orders/${encodeURIComponent(String(orderId))}/fulfillment`;
  },
});

export class PyxisAdminApiError extends Error {
  constructor(message, { status = 0, code = null } = {}) {
    super(message);
    this.name = 'PyxisAdminApiError';
    this.status = status;
    this.code = code;
  }
}

const TARGET_PROTECTION_CODES = new Set([
  'PYXIS_ADMIN_SELF_PROTECTED',
  'PYXIS_ADMIN_STAFF_PROTECTED',
  'PYXIS_ADMIN_DEMO_PROTECTED',
]);

export const PAYMENT_STATUS_META = Object.freeze({
  submitted: { label: 'Submitted (unpaid, manual)', tone: 'violet' },
  paid: { label: 'Paid', tone: 'emerald' },
  awaiting_payment: { label: 'Awaiting payment', tone: 'amber' },
  payment_failed: { label: 'Payment failed', tone: 'rose' },
  expired: { label: 'Checkout expired', tone: 'slate' },
});

const UNPAID_CHECKOUT_NOTES = Object.freeze({
  awaiting_payment: 'The customer started a card checkout but has not paid. Do not ship.',
  payment_failed: 'The card payment failed. Do not ship.',
  expired: 'The card checkout expired without payment. Do not ship.',
});

/**
 * Card checkouts are stored as pending orders before anyone pays. Returns the
 * warning for one that was never paid, or null for a paid or submitted order.
 */
export function getUnpaidCheckoutNote(order) {
  return UNPAID_CHECKOUT_NOTES[order?.paymentStatus] || null;
}

const MONEY_FORMATTERS = new Map();

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function toOptionalFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/** Format integer cents safely in the order's currency (e.g. usd, eur). */
export function formatAdminMoney(cents, currency = 'usd') {
  const num = toOptionalFiniteNumber(cents);
  if (num === null) return '—';
  const code = (trimString(currency) || 'usd').toUpperCase();
  let formatter = MONEY_FORMATTERS.get(code);
  if (!formatter) {
    try {
      formatter = new Intl.NumberFormat(code === 'EUR' ? 'en-IE' : 'en-US', {
        style: 'currency',
        currency: code,
      });
    } catch {
      formatter = new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
      });
    }
    MONEY_FORMATTERS.set(code, formatter);
  }
  return formatter.format(num / 100);
}

/** Format read-only payment status metadata cleanly without coupling to fulfillment. */
export function formatPaymentStatus(status) {
  const key = trimString(status).toLowerCase();
  if (key && Object.hasOwn(PAYMENT_STATUS_META, key)) {
    return PAYMENT_STATUS_META[key];
  }
  if (!key) return PAYMENT_STATUS_META.awaiting_payment;
  const label = key.replaceAll('_', ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
  return { label, tone: 'slate' };
}

/** Flatten a staff billingContact/shippingContact ({ name, email, phone, address }). */
export function normalizeAddress(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const address = raw.address || {};
  const normalized = {
    name: trimString(raw.name),
    email: trimString(raw.email),
    phone: trimString(raw.phone),
    line1: trimString(address.line1),
    line2: trimString(address.line2),
    city: trimString(address.city),
    state: trimString(address.state),
    postalCode: trimString(address.postal_code),
    country: trimString(address.country),
  };
  return Object.values(normalized).some(Boolean) ? normalized : null;
}

/** Return printable non-empty lines for an address/contact block. */
export function formatAddressLines(normalized) {
  if (!normalized) return [];
  const locality = [normalized.postalCode, normalized.city].filter(Boolean).join(' ');
  const region = [locality, normalized.state].filter(Boolean).join(', ');
  return [
    normalized.name,
    normalized.line1,
    normalized.line2,
    region,
    normalized.country,
    normalized.email,
    normalized.phone,
  ].filter(Boolean);
}

const ORDER_CONTACT_FIELDS = Object.freeze([
  { key: 'name', label: 'full name', required: true },
  { key: 'line1', label: 'address line 1', required: true },
  { key: 'line2', label: 'address line 2' },
  { key: 'city', label: 'city', required: true },
  { key: 'state', label: 'state / region' },
  { key: 'postal_code', label: 'postal code', required: true },
  { key: 'country', label: 'country', required: true },
]);

/** Flat { name, line1, …, postal_code, country } contact with every other field dropped. */
export function toOrderContact(raw) {
  return Object.fromEntries(ORDER_CONTACT_FIELDS.map(({ key }) => [key, trimString(raw?.[key])]));
}

/** Editable { billing, shipping } for an already normalized order. */
export function orderAddressesOf(order) {
  const flat = (address) => toOrderContact(address && { ...address, postal_code: address.postalCode });
  return { billing: flat(order?.billing), shipping: flat(order?.shipping) };
}

/**
 * Client-side address check mirroring the server rules; the server stays authoritative.
 * With `optional`, each address may be left entirely blank on its own.
 */
export function validateAddressPair(addresses, { optional = false } = {}) {
  for (const [kind, label] of [['billing', 'Billing'], ['shipping', 'Shipping']]) {
    const contact = toOrderContact(addresses?.[kind]);
    if (optional && !Object.values(contact).some(Boolean)) continue;
    const missing = ORDER_CONTACT_FIELDS.find(({ key, required }) => required && !contact[key]);
    if (missing) {
      return `${label} address: enter the ${missing.label}${optional ? ', or clear the whole address' : ''}.`;
    }
    if (!/^[A-Za-z]{2}$/.test(contact.country)) return `${label} address: country must be a 2-letter code, such as NL.`;
  }
  return null;
}

/** Flatten a serializeStaffAccount() record for the screen. */
export function normalizeAccount(raw) {
  const id = trimString(raw?.userId);
  if (!id) return null;
  return {
    id,
    username: trimString(raw.username),
    email: trimString(raw.contact?.email),
    fullName: trimString(raw.contact?.fullName),
    phone: trimString(raw.contact?.phone),
    organization: trimString(raw.company?.name),
    companyId: trimString(raw.company?.companyId),
    companyActive: raw.company?.active !== false,
    memberCount: toOptionalFiniteNumber(raw.company?.memberCount),
    accountType: raw.accountType === 'customer' ? 'customer' : 'legacy',
    role: trimString(raw.role) || 'member',
    isPyxisAdmin: raw.isPyxisAdmin === true,
    isDemoAccount: raw.isDemoAccount === true,
    // Fail closed: only an explicit server grant enables the control.
    canToggleActive: raw.canToggleActive === true,
    active: raw.active !== false,
    credits: toOptionalFiniteNumber(raw.credits),
    lastPlanPurchased: trimString(raw.lastPlanPurchased),
    orderCount: toOptionalFiniteNumber(raw.orderSummary?.totalOrders),
    createdAt: raw.createdAt || null,
    updatedAt: raw.updatedAt || null,
  };
}

/** Normalize buildPaginationMeta(); an empty result still shows as page 1 of 1. */
export function normalizePagination(raw) {
  return {
    page: Number(raw?.page) || 1,
    pageSize: Number(raw?.pageSize) || 1,
    total: Number(raw?.total) || 0,
    totalPages: Math.max(1, Number(raw?.totalPages) || 1),
    hasNextPage: raw?.hasNextPage === true,
    hasPrevPage: raw?.hasPrevPage === true,
  };
}

export function normalizeOrderItem(raw, index = 0) {
  const amountMg = toOptionalFiniteNumber(raw.amountMg);
  const quantity = toOptionalFiniteNumber(raw.quantity) ?? 0;
  return {
    code: trimString(raw.code) || `Item ${index + 1}`,
    source: trimString(raw.source),
    rowId: trimString(raw.rowId),
    amountMg,
    quantity,
    totalMg: amountMg === null ? null : Number((amountMg * quantity).toFixed(4)),
    unitAmountCents: toOptionalFiniteNumber(raw.unitAmountCents),
    lineTotalCents: toOptionalFiniteNumber(raw.lineTotalCents),
  };
}

/** Flatten a serializeStaffOrder() record. Payment and fulfillment stay independent. */
export function normalizeAdminOrder(raw) {
  const orderId = trimString(raw?.orderId);
  if (!orderId) return null;
  return {
    orderId,
    paymentStatus: trimString(raw.status) || 'awaiting_payment',
    fulfillmentStatus: trimString(raw.fulfillmentStatus) || 'pending',
    // Manual (unpriced) orders carry null currency/total; keep them null, never default to usd.
    currency: trimString(raw.currency) || (raw.orderMethod === 'manual' ? null : 'usd'),
    totalCents: toOptionalFiniteNumber(raw.totalCents),
    orderMethod: trimString(raw.orderMethod),
    recordedByStaff: raw.recordedByStaff === true,
    isPriced: toOptionalFiniteNumber(raw.totalCents) !== null,
    items: Array.isArray(raw.items) ? raw.items.map(normalizeOrderItem) : [],
    totalPacks: toOptionalFiniteNumber(raw.itemCount) ?? 0,
    totalMg: toOptionalFiniteNumber(raw.totalMg),
    billing: normalizeAddress(raw.billingContact),
    shipping: normalizeAddress(raw.shippingContact),
    createdAt: raw.createdAt || null,
    paidAt: raw.paidAt || null,
    fulfillmentUpdatedAt: raw.fulfillmentUpdatedAt || null,
    shippingNote: trimString(raw.shippingNote),
    addressVersion: trimString(raw.addressVersion),
  };
}

/** The customer summary the orders list attaches to each order. */
function normalizeOrderAccount(raw) {
  return {
    userId: trimString(raw?.userId),
    username: trimString(raw?.username),
    email: trimString(raw?.email),
    companyId: trimString(raw?.companyId),
    companyName: trimString(raw?.companyName),
    active: raw?.active !== false,
  };
}

/** Placeholder account shown while its full record loads; null when no login matches the order. */
export function accountFromOrder(order) {
  const { userId, username, email, companyId, companyName, active } = order?.account || {};
  return normalizeAccount({
    userId,
    username,
    contact: { email },
    company: { companyId, name: companyName },
    accountType: 'customer',
    active,
  });
}

/** Why customer details on this account are read-only here, or null (mirrors the server). */
export function getCustomerEditBlockReason(account) {
  if (!account) return 'Select an account first.';
  if (account.isPyxisAdmin) return 'Staff account details cannot be changed here.';
  if (account.isDemoAccount) return 'Demo account details cannot be changed here.';
  if (!account.active) return 'Enable this account before changing its details.';
  return null;
}

/** Why this order's addresses are read-only here, or null (mirrors the server). */
export function getOrderAddressBlockReason(order, account) {
  const accountReason = getCustomerEditBlockReason(account);
  if (accountReason) return accountReason;
  const editable = order.paymentStatus === 'paid'
    || (order.paymentStatus === 'submitted' && order.orderMethod === 'manual');
  if (!editable) return 'Addresses can be changed on paid or submitted manual orders only.';
  if (!order.addressVersion) return 'Address editing is not available for this order.';
  return null;
}

/** Why the Completed checkbox is unavailable (mirrors the server's 409 rule), or null. */
export function getFulfillmentBlockReason(order) {
  if (order.fulfillmentStatus === 'cancelled') return 'This order was cancelled.';
  if (order.paymentStatus !== 'paid') return 'Available once the order is paid.';
  return null;
}

/** Determine whether `account` is the signed-in operator. */
export function isSelfAccount(account, currentUser) {
  const username = trimString(currentUser?.username).toLowerCase();
  return Boolean(username && trimString(account?.username).toLowerCase() === username);
}

/** Why this account's access cannot be changed here, or null when the server allows it. */
export function getAccountStatusProtectionReason(account, currentUser) {
  if (!account) return 'Select an account to manage access.';
  if (isSelfAccount(account, currentUser)) return 'You cannot enable or disable your own account.';
  if (account.isPyxisAdmin) return 'Other Pyxis staff accounts cannot be changed here.';
  if (account.isDemoAccount) return 'The demo account cannot be changed here.';
  if (!account.canToggleActive) return 'This account is protected and cannot be changed here.';
  return null;
}

/** A 403 means lost staff access unless the server named a protected target account. */
export function isAdminAccessRevokedError(error) {
  return error?.status === 403 && !TARGET_PROTECTION_CODES.has(error.code);
}

async function pyxisAdminRequest(
  endpoint,
  {
    method = 'GET',
    body,
    token,
    signal,
    buildApiUrl,
    fetchImpl = fetch,
    timeoutMs = PYXIS_ADMIN_REQUEST_TIMEOUT_MS,
  } = {}
) {
  const cleanToken = trimString(token);
  if (!cleanToken) {
    throw new PyxisAdminApiError('An active session is required.', {
      status: 0,
      code: 'AUTH_REQUIRED',
    });
  }
  if (typeof buildApiUrl !== 'function') {
    throw new Error('buildApiUrl is required for Pyxis Admin requests.');
  }

  const localController = new AbortController();
  let timedOut = false;
  const onParentAbort = () => localController.abort();
  if (signal?.aborted) {
    localController.abort();
  } else if (signal) {
    signal.addEventListener('abort', onParentAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    localController.abort();
  }, timeoutMs);

  const hasBody = body !== undefined;

  try {
    const response = await fetchImpl(buildApiUrl(endpoint), {
      method,
      signal: localController.signal,
      headers: {
        accept: 'application/json',
        ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${cleanToken}`,
      },
      ...(hasBody ? { body: JSON.stringify(body) } : {}),
    });

    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new PyxisAdminApiError(trimString(data?.error) || `Request failed (HTTP ${response.status}).`, {
        status: response.status,
        code: trimString(data?.code) || null,
      });
    }
    return data;
  } catch (error) {
    if (error instanceof PyxisAdminApiError) throw error;
    if (timedOut) {
      throw new PyxisAdminApiError('The request timed out. Please try again.', {
        status: 0,
        code: 'TIMEOUT',
      });
    }
    if (error?.name === 'AbortError') throw error;
    throw new PyxisAdminApiError(error?.message || 'Unable to reach the Pyxis Admin service.', {
      status: 0,
      code: 'NETWORK_ERROR',
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

function invalidResponse() {
  return new PyxisAdminApiError('The server returned an unexpected response.', { status: 502, code: 'INVALID_RESPONSE' });
}

/** `request` in every call below is { token, signal, buildApiUrl, fetchImpl?, timeoutMs? }. */
export async function listPyxisAdminAccounts({ q, page, status, accountType, ...request }) {
  const data = await pyxisAdminRequest(PYXIS_ADMIN_ENDPOINTS.accounts({ q, page, status, accountType }), request);
  if (!Array.isArray(data?.accounts)) throw invalidResponse();
  return {
    accounts: data.accounts.map(normalizeAccount).filter(Boolean),
    pagination: normalizePagination(data.pagination),
  };
}

export async function getPyxisAdminAccount(accountId, { ordersPage = 1, ...request }) {
  const data = await pyxisAdminRequest(PYXIS_ADMIN_ENDPOINTS.accountDetail(accountId, { ordersPage }), request);
  const account = normalizeAccount(data?.account && { ...data.account, orderSummary: data.orderSummary });
  if (!account || !Array.isArray(data.orders)) throw invalidResponse();
  return {
    account,
    orders: data.orders.map(normalizeAdminOrder).filter(Boolean),
    ordersPagination: normalizePagination(data.ordersPagination),
    // Kept off `account` so private addresses never enter the accounts list state.
    customerProfile: {
      accountId: account.id,
      profileVersion: trimString(data.profileVersion),
      orderAddresses: {
        billing: toOrderContact(data.orderAddresses?.billing),
        shipping: toOrderContact(data.orderAddresses?.shipping),
      },
    },
    auditTrail: Array.isArray(data.recentStatusAudit) ? data.recentStatusAudit : [],
  };
}

/** One page of compound orders across every customer. */
export async function listPyxisAdminOrders({ q, page, status, fulfillmentStatus, ...request }) {
  const data = await pyxisAdminRequest(PYXIS_ADMIN_ENDPOINTS.orders({ q, page, status, fulfillmentStatus }), request);
  if (!Array.isArray(data?.orders)) throw invalidResponse();
  return {
    orders: data.orders.flatMap((raw) => {
      const order = normalizeAdminOrder(raw);
      return order ? [{ ...order, account: normalizeOrderAccount(raw.account) }] : [];
    }),
    pagination: normalizePagination(data.pagination),
  };
}

/** `audit` is null when the server applied the change but could not store its audit entry. */
export async function setPyxisAdminAccountActive(accountId, active, request) {
  const data = await pyxisAdminRequest(PYXIS_ADMIN_ENDPOINTS.accountStatus(accountId), {
    ...request,
    method: 'PATCH',
    body: { active },
  });
  const account = normalizeAccount(data?.account);
  if (!account) throw invalidResponse();
  // The PATCH response carries no order summary, so leave the known count alone.
  delete account.orderCount;
  return { account, audit: data.audit || null };
}

/**
 * Record an unpriced, unpaid manual order for an account. Reuse the same
 * `idempotencyKey` when retrying the same order after a network failure.
 * No price, currency, payment or credit field is ever sent.
 */
export async function createPyxisAdminManualOrder(accountId, { idempotencyKey, items, billing, shipping }, request) {
  const data = await pyxisAdminRequest(PYXIS_ADMIN_ENDPOINTS.accountOrders(accountId), {
    ...request,
    method: 'POST',
    body: {
      idempotencyKey,
      items: items.map(({ code, amountMg, quantity }) => ({ code, amountMg, quantity })),
      billing,
      shipping,
    },
  });
  const order = normalizeAdminOrder(data?.order);
  if (!order) throw invalidResponse();
  return { order, idempotent: data.idempotent === true };
}

/** Client-side line check mirroring the server rules; the server stays authoritative. */
export function validateManualOrderLines(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return 'Add at least one compound line.';
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] || {};
    const label = `Line ${index + 1}`;
    if (!trimString(line.code)) return `${label}: enter a compound code.`;
    const mg = Number(line.amountMg);
    if (!trimString(String(line.amountMg ?? '')) || !Number.isFinite(mg) || mg <= 0) return `${label}: amount (mg) must be greater than 0.`;
    const quantity = Number(line.quantity);
    if (!trimString(String(line.quantity ?? '')) || !Number.isInteger(quantity) || quantity < 1) return `${label}: quantity must be a whole number of 1 or more.`;
  }
  return null;
}

export async function setPyxisAdminOrderFulfillment(orderId, fulfillmentStatus, request) {
  const data = await pyxisAdminRequest(PYXIS_ADMIN_ENDPOINTS.orderFulfillment(orderId), {
    ...request,
    method: 'PATCH',
    body: { fulfillmentStatus },
  });
  const order = normalizeAdminOrder(data?.order);
  if (!order) throw invalidResponse();
  return order;
}

/** Save contact details and order defaults. The caller reloads the account afterwards. */
export async function updatePyxisAdminProfile(accountId, { profileVersion, contactName, phone, billing, shipping }, request) {
  const orNull = (contact) => {
    const flat = toOrderContact(contact);
    return Object.values(flat).some(Boolean) ? flat : null;
  };
  const data = await pyxisAdminRequest(PYXIS_ADMIN_ENDPOINTS.accountProfile(accountId), {
    ...request,
    method: 'PATCH',
    body: {
      profileVersion,
      contactName: trimString(contactName),
      phone: trimString(phone),
      billing: orNull(billing),
      shipping: orNull(shipping),
    },
  });
  if (data?.ok !== true) throw invalidResponse();
}

/** Change one order's addresses only. */
export async function updatePyxisAdminOrderAddresses(orderId, { addressVersion, billing, shipping }, request) {
  const data = await pyxisAdminRequest(PYXIS_ADMIN_ENDPOINTS.orderAddresses(orderId), {
    ...request,
    method: 'PATCH',
    body: { addressVersion, billing: toOrderContact(billing), shipping: toOrderContact(shipping) },
  });
  const order = normalizeAdminOrder(data?.order);
  if (!order) throw invalidResponse();
  return order;
}
