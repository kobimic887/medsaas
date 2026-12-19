// Isolated Pyxis Admin API adapter and pure domain normalizers.
//
// Backend endpoints are developed independently; all route shapes, request
// payloads, and defensive response normalizations are centralized here so
// integrating final backend field names requires editing only this file.
//
// Expected API contract (all scoped through API_CONFIG.buildApiUrl):
//   GET   /api/pyxis-admin/status                              -> { isPyxisAdmin: boolean }
//   GET   /api/pyxis-admin/accounts?q=&page=(&status=&limit=)  -> paginated accounts
//   GET   /api/pyxis-admin/accounts/:id                        -> account detail
//   GET   /api/pyxis-admin/accounts/:id/orders                 -> account orders
//   PATCH /api/pyxis-admin/accounts/:id         { active }     -> updated account (+ optional audit)
//   PATCH /api/pyxis-admin/orders/:id/fulfillment { fulfillmentStatus: 'completed' | 'pending' }
//
// Pure ES module (no React or Vite-only imports) so it is directly testable in Bun/Node.

export const PYXIS_ADMIN_REQUEST_TIMEOUT_MS = 15_000;

export const PYXIS_ADMIN_ENDPOINTS = Object.freeze({
  accounts({ q = '', page = 1, limit = null, status = '' } = {}) {
    const params = new URLSearchParams();
    params.set('q', typeof q === 'string' ? q.trim() : '');
    const safePage = Number.isInteger(page) && page >= 1 ? page : 1;
    params.set('page', String(safePage));
    if (Number.isInteger(limit) && limit > 0) params.set('limit', String(limit));
    if (status === 'active' || status === 'disabled') params.set('status', status);
    return `/pyxis-admin/accounts?${params.toString()}`;
  },
  accountDetail(accountId) {
    return `/pyxis-admin/accounts/${encodeURIComponent(String(accountId))}`;
  },
  accountOrders(accountId, { page = null, limit = null } = {}) {
    const base = `/pyxis-admin/accounts/${encodeURIComponent(String(accountId))}/orders`;
    const params = new URLSearchParams();
    if (Number.isInteger(page) && page >= 1) params.set('page', String(page));
    if (Number.isInteger(limit) && limit > 0) params.set('limit', String(limit));
    const query = params.toString();
    return query ? `${base}?${query}` : base;
  },
  updateAccount(accountId) {
    return `/pyxis-admin/accounts/${encodeURIComponent(String(accountId))}`;
  },
  updateOrderFulfillment(orderId) {
    return `/pyxis-admin/orders/${encodeURIComponent(String(orderId))}/fulfillment`;
  },
});

export class PyxisAdminApiError extends Error {
  constructor(message, { status = 0, code = null, details = [] } = {}) {
    super(message);
    this.name = 'PyxisAdminApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.isForbidden = status === 403;
    this.isTimeout = code === 'TIMEOUT';
  }
}

const STAFF_ROLE_SET = new Set([
  'pyxis_admin',
  'pyxis-admin',
  'platform_admin',
  'platform-admin',
  'staff',
  'pyxis_staff',
  'pyxis-staff',
  'superadmin',
  'super_admin',
  'super-admin',
]);

const TARGET_PROTECTION_CODES = new Set([
  'SELF_ACTION_FORBIDDEN',
  'SELF_MODIFICATION_FORBIDDEN',
  'CANNOT_MODIFY_SELF',
  'STAFF_ACCOUNT_PROTECTED',
  'CANNOT_MODIFY_STAFF',
  'PROTECTED_ACCOUNT',
  'ACCOUNT_PROTECTED',
]);

export const PAYMENT_STATUS_META = Object.freeze({
  paid: { label: 'Paid', tone: 'emerald' },
  payment_authorized: { label: 'Authorized', tone: 'sky' },
  awaiting_payment: { label: 'Awaiting payment', tone: 'amber' },
  pending: { label: 'Awaiting payment', tone: 'amber' },
  checkout_pending: { label: 'Awaiting payment', tone: 'amber' },
  unpaid: { label: 'Unpaid', tone: 'amber' },
  payment_failed: { label: 'Payment failed', tone: 'rose' },
  failed: { label: 'Payment failed', tone: 'rose' },
  expired: { label: 'Checkout expired', tone: 'slate' },
  canceled: { label: 'Canceled', tone: 'slate' },
  cancelled: { label: 'Canceled', tone: 'slate' },
  refunded: { label: 'Refunded', tone: 'violet' },
});

const MONEY_FORMATTERS = new Map();

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function toOptionalFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toPositiveInteger(value, fallback) {
  const num = Number(value);
  return Number.isInteger(num) && num >= 1 ? num : fallback;
}

function toNonNegativeInteger(value, fallback = null) {
  const num = Number(value);
  return Number.isInteger(num) && num >= 0 ? num : fallback;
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

/**
 * Normalize billing or shipping contact/address shapes from Stripe-backed
 * compound_orders ({ name, email, phone, address: { line1, ... } }) or flat payloads.
 */
export function normalizeAddress(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const addr = raw.address && typeof raw.address === 'object' ? raw.address : raw;
  const normalized = {
    name: trimString(raw.name || raw.fullName || raw.recipientName || addr.name),
    email: trimString(raw.email || addr.email),
    phone: trimString(raw.phone || addr.phone),
    line1: trimString(addr.line1 || addr.street1 || addr.street || addr.address1),
    line2: trimString(addr.line2 || addr.street2 || addr.address2),
    city: trimString(addr.city || addr.locality),
    state: trimString(addr.state || addr.region || addr.province),
    postalCode: trimString(addr.postal_code || addr.postalCode || addr.zip || addr.postcode),
    country: trimString(addr.country || addr.countryCode),
  };
  const hasAnyField = Object.values(normalized).some(Boolean);
  return hasAnyField ? normalized : null;
}

/** Return printable non-empty lines for an address/contact block. */
export function formatAddressLines(contactOrAddress) {
  const normalized = normalizeAddress(contactOrAddress);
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

/** Normalize a customer/staff account record across list/detail/patch responses. */
export function normalizeAccount(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = trimString(String(raw.id ?? raw._id ?? raw.accountId ?? raw.userId ?? ''));
  const username = trimString(raw.username);
  const email = trimString(raw.email);
  if (!id && !username && !email) return null;

  const companyObj = raw.company && typeof raw.company === 'object' ? raw.company : null;
  const profileObj = raw.profile && typeof raw.profile === 'object' ? raw.profile : null;
  const contactObj = raw.contact && typeof raw.contact === 'object' ? raw.contact : null;

  const organization = trimString(
    raw.organization
      || raw.organizationName
      || raw.businessName
      || raw.companyName
      || companyObj?.name
      || profileObj?.organization
      || ''
  );
  const companyId = trimString(String(raw.companyId ?? companyObj?.id ?? companyObj?.companyId ?? ''));

  const role = trimString(raw.role || raw.legacyRole || '').toLowerCase() || null;
  const accountType = trimString(raw.accountType || raw.accountKind || '').toLowerCase();
  const pyxisRole = trimString(raw.pyxisRole || raw.platformRole || '').toLowerCase();

  const isPyxisAdmin =
    raw.isPyxisAdmin === true
    || raw.pyxisAdmin === true
    || raw.isPlatformAdmin === true
    || STAFF_ROLE_SET.has(pyxisRole);

  const isStaff =
    isPyxisAdmin
    || raw.isStaff === true
    || raw.staff === true
    || raw.isPyxisStaff === true
    || accountType === 'staff'
    || (role !== null && STAFF_ROLE_SET.has(role));

  let active = true;
  if (typeof raw.active === 'boolean') active = raw.active;
  else if (typeof raw.isActive === 'boolean') active = raw.isActive;
  else if (typeof raw.disabled === 'boolean') active = !raw.disabled;
  else if (trimString(raw.status).toLowerCase() === 'disabled' || trimString(raw.status).toLowerCase() === 'inactive') {
    active = false;
  }

  const credits = toOptionalFiniteNumber(
    raw.credits ?? raw.simulationTokens ?? raw.tokens ?? raw.creditBalance ?? null
  );

  const canToggleExplicit =
    typeof raw.canToggleActive === 'boolean'
      ? raw.canToggleActive
      : typeof raw.canDisable === 'boolean'
        ? raw.canDisable
        : raw.protected === true
          ? false
          : null;

  const contactAddress = normalizeAddress(
    raw.contactAddress || raw.billingAddress || raw.address || contactObj || null
  );

  return {
    id: id || username || email,
    username,
    email,
    fullName: trimString(raw.fullName || raw.name || raw.displayName || profileObj?.name || contactObj?.name),
    phone: trimString(raw.phone || profileObj?.phone || contactObj?.phone || contactAddress?.phone || ''),
    organization,
    companyId,
    role,
    isPyxisAdmin,
    isStaff,
    isSelf: raw.isSelf === true,
    active,
    credits,
    orderCount: toNonNegativeInteger(raw.orderCount ?? raw.ordersCount ?? raw.totalOrders, null),
    simulationCount: toNonNegativeInteger(raw.simulationCount ?? raw.simulationsCount, null),
    createdAt: raw.createdAt || null,
    updatedAt: raw.updatedAt || null,
    lastLoginAt: raw.lastLoginAt || raw.lastActiveAt || raw.lastSignInAt || null,
    disabledAt: raw.disabledAt || null,
    disabledBy: trimString(raw.disabledBy || raw.updatedBy || ''),
    canToggleActive: canToggleExplicit,
    protectionReason: trimString(raw.protectionReason || ''),
    contactAddress,
    lastAudit: raw.lastAudit && typeof raw.lastAudit === 'object' ? raw.lastAudit : null,
  };
}

/** Normalize a paginated accounts response. */
export function normalizeAccountsPage(payload, { page = 1, pageSize = 20 } = {}) {
  const root = payload && typeof payload === 'object' ? payload : {};
  const listRaw = Array.isArray(root.accounts)
    ? root.accounts
    : Array.isArray(root.items)
      ? root.items
      : Array.isArray(root.users)
        ? root.users
        : Array.isArray(root.data)
          ? root.data
          : Array.isArray(payload)
            ? payload
            : [];

  const accounts = listRaw.map(normalizeAccount).filter(Boolean);
  const pagination = root.pagination && typeof root.pagination === 'object'
    ? root.pagination
    : root.meta && typeof root.meta === 'object'
      ? root.meta
      : root;

  const currentPage = toPositiveInteger(pagination.page ?? pagination.currentPage, page);
  const resolvedPageSize = toPositiveInteger(pagination.pageSize ?? pagination.limit ?? pagination.perPage, pageSize);
  const total = toNonNegativeInteger(
    pagination.total ?? pagination.totalCount ?? pagination.totalAccounts ?? root.total,
    null
  );
  const totalPages = toPositiveInteger(
    pagination.totalPages ?? pagination.pageCount,
    total !== null ? Math.max(1, Math.ceil(total / resolvedPageSize)) : currentPage
  );
  const hasNextPage =
    typeof pagination.hasNextPage === 'boolean'
      ? pagination.hasNextPage
      : typeof pagination.hasMore === 'boolean'
        ? pagination.hasMore
        : total !== null
          ? currentPage < totalPages
          : accounts.length >= resolvedPageSize && currentPage < totalPages;
  const hasPrevPage =
    typeof pagination.hasPrevPage === 'boolean'
      ? pagination.hasPrevPage
      : currentPage > 1;

  return {
    accounts,
    pagination: {
      page: currentPage,
      pageSize: resolvedPageSize,
      total: total !== null ? total : accounts.length,
      totalKnown: total !== null,
      totalPages,
      hasNextPage,
      hasPrevPage,
    },
  };
}

/** Normalize a single account detail response (and any bundled audit info). */
export function normalizeAccountDetail(payload) {
  const root = payload && typeof payload === 'object' ? payload : {};
  const rawAccount = root.account || root.user || root;
  const account = normalizeAccount(rawAccount);
  const audit = root.audit && typeof root.audit === 'object' ? root.audit : account?.lastAudit || null;
  return { account, audit };
}

/** Normalize an order line item with safe quantity and mg totals. */
export function normalizeOrderItem(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const amountMg = toOptionalFiniteNumber(raw.amountMg ?? raw.packMg ?? raw.mg ?? raw.amount);
  const quantity = toOptionalFiniteNumber(raw.quantity ?? raw.packs ?? 1);
  const safeQuantity = quantity !== null && quantity > 0 ? quantity : 1;
  const unitAmountCents = toOptionalFiniteNumber(raw.unitAmountCents ?? raw.unitCents);
  const lineTotalCents = toOptionalFiniteNumber(
    raw.lineTotalCents
      ?? raw.totalCents
      ?? (unitAmountCents !== null ? Math.round(unitAmountCents * safeQuantity) : null)
  );
  const totalMg =
    amountMg !== null && amountMg >= 0
      ? Number((amountMg * safeQuantity).toFixed(4))
      : null;

  return {
    key: trimString(String(raw.key ?? raw.id ?? raw.rowId ?? index)),
    code: trimString(raw.code || raw.compoundCode || raw.name || `Item ${index + 1}`),
    source: trimString(raw.source || raw.catalogSource || ''),
    rowId: raw.rowId !== undefined && raw.rowId !== null ? String(raw.rowId) : '',
    smiles: trimString(raw.smiles || ''),
    amountMg,
    quantity: safeQuantity,
    totalMg,
    unitAmountCents,
    lineTotalCents,
    leadTime: trimString(raw.leadTime || ''),
  };
}

/**
 * Normalize an order record keeping paymentStatus and fulfillmentStatus
 * completely independent.
 */
export function normalizeAdminOrder(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const orderId = trimString(String(raw.orderId ?? raw.id ?? raw._id ?? ''));
  if (!orderId) return null;

  const rawFulfillment = trimString(raw.fulfillmentStatus || raw.fulfillment?.status || 'pending').toLowerCase();
  const fulfillmentStatus = rawFulfillment === 'completed' ? 'completed' : 'pending';
  const paymentStatus = trimString(raw.paymentStatus || raw.status || 'awaiting_payment').toLowerCase();
  const currency = (trimString(raw.currency) || 'usd').toLowerCase();
  const items = Array.isArray(raw.items) ? raw.items.map(normalizeOrderItem).filter(Boolean) : [];

  let totalCents = toOptionalFiniteNumber(raw.totalCents ?? raw.amountTotalCents ?? raw.totalAmountCents);
  if (totalCents === null && items.length > 0 && items.every((item) => item.lineTotalCents !== null)) {
    totalCents = items.reduce((sum, item) => sum + item.lineTotalCents, 0);
  }

  const totalPacks = items.reduce((sum, item) => sum + item.quantity, 0);
  const itemsWithMg = items.filter((item) => item.totalMg !== null);
  const totalMg =
    items.length > 0 && itemsWithMg.length === items.length
      ? Number(itemsWithMg.reduce((sum, item) => sum + item.totalMg, 0).toFixed(4))
      : null;

  return {
    orderId,
    paymentStatus,
    fulfillmentStatus,
    currency,
    totalCents,
    items,
    totalPacks,
    totalMg,
    billing: normalizeAddress(raw.billing || raw.billingAddress || raw.customer || null),
    shipping: normalizeAddress(raw.shipping || raw.shippingAddress || null),
    createdAt: raw.createdAt || null,
    updatedAt: raw.updatedAt || null,
    paidAt: raw.paidAt || null,
    fulfilledAt: raw.fulfilledAt || raw.completedAt || raw.fulfillmentUpdatedAt || null,
    fulfilledBy: trimString(raw.fulfilledBy || raw.completedBy || raw.fulfillmentUpdatedBy || ''),
    shippingNote: trimString(raw.shippingNote || ''),
  };
}

/** Normalize an account's orders list response. */
export function normalizeAccountOrders(payload) {
  const root = payload && typeof payload === 'object' ? payload : {};
  const listRaw = Array.isArray(root.orders)
    ? root.orders
    : Array.isArray(root.items)
      ? root.items
      : Array.isArray(root.data)
        ? root.data
        : Array.isArray(payload)
          ? payload
          : [];
  const orders = listRaw.map(normalizeAdminOrder).filter(Boolean);
  return { orders };
}

/** Determine whether `account` matches the currently authenticated operator. */
export function isSelfAccount(account, currentUser, statusActor = null) {
  if (!account || typeof account !== 'object') return false;
  if (account.isSelf === true) return true;

  const candidateIds = new Set(
    [currentUser?.id, currentUser?._id, currentUser?.userId, statusActor?.id, statusActor?._id, statusActor?.userId]
      .map((value) => trimString(String(value ?? '')))
      .filter(Boolean)
  );
  if (account.id && candidateIds.has(trimString(String(account.id)))) return true;

  const candidateUsernames = new Set(
    [currentUser?.username, statusActor?.username]
      .map((value) => trimString(value).toLowerCase())
      .filter(Boolean)
  );
  if (account.username && candidateUsernames.has(trimString(account.username).toLowerCase())) return true;

  const candidateEmails = new Set(
    [currentUser?.email, statusActor?.email]
      .map((value) => trimString(value).toLowerCase())
      .filter(Boolean)
  );
  if (account.email && candidateEmails.has(trimString(account.email).toLowerCase())) return true;

  return false;
}

/** Determine whether `account` is a Pyxis staff/admin account protected from status edits. */
export function isStaffAccount(account) {
  if (!account || typeof account !== 'object') return false;
  if (account.isPyxisAdmin === true || account.isStaff === true) return true;
  const role = trimString(account.role).toLowerCase();
  return Boolean(role && STAFF_ROLE_SET.has(role));
}

/**
 * Return a human-readable protection reason when an account's active status
 * MUST NOT be toggled from Pyxis Admin, or null when audited toggling is allowed.
 */
export function getAccountStatusProtectionReason(account, currentUser, statusActor = null) {
  if (!account || !account.id) {
    return 'Select a valid account to manage access.';
  }
  if (isSelfAccount(account, currentUser, statusActor)) {
    return 'You cannot enable or disable your own account.';
  }
  if (isStaffAccount(account)) {
    return 'Pyxis staff and admin accounts cannot be enabled or disabled here.';
  }
  if (account.canToggleActive === false) {
    return account.protectionReason || 'This account is protected and cannot be modified from this screen.';
  }
  return null;
}

/**
 * Distinguish a 403 caused by revoked Pyxis Admin access from a 403 caused by
 * target-account protection (e.g., server refusing to disable self/staff).
 */
export function isAdminAccessRevokedError(error, { allowTargetProtection = false } = {}) {
  if (!error || error.status !== 403) return false;
  if (!allowTargetProtection) return true;
  const code = trimString(error.code).toUpperCase();
  if (code && TARGET_PROTECTION_CODES.has(code)) return false;
  if (/self|own account|staff|protected account|cannot (?:enable|disable|modify)/i.test(error.message || '')) {
    return false;
  }
  return true;
}

/**
 * Filter a page of accounts locally as a safe fallback if the backend does not
 * filter by status/type query params yet. When the backend already filters,
 * this is an exact no-op.
 */
export function applyAccountFilters(accounts, { statusFilter = 'all', typeFilter = 'all' } = {}) {
  const safe = Array.isArray(accounts) ? accounts : [];
  return safe.filter((account) => {
    if (statusFilter === 'active' && !account.active) return false;
    if (statusFilter === 'disabled' && account.active) return false;
    if (typeFilter === 'staff' && !isStaffAccount(account)) return false;
    if (typeFilter === 'customer' && isStaffAccount(account)) return false;
    return true;
  });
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
      const message =
        trimString(data?.error)
        || trimString(data?.message)
        || trimString(data?.error?.message)
        || `Request failed (HTTP ${response.status}).`;
      const code = trimString(data?.code || data?.error?.code) || null;
      const details = Array.isArray(data?.details) ? data.details : [];
      throw new PyxisAdminApiError(message, { status: response.status, code, details });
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

export async function listPyxisAdminAccounts({
  q = '',
  page = 1,
  limit = null,
  status = '',
  token,
  signal,
  buildApiUrl,
  fetchImpl = fetch,
  timeoutMs = PYXIS_ADMIN_REQUEST_TIMEOUT_MS,
} = {}) {
  const endpoint = PYXIS_ADMIN_ENDPOINTS.accounts({ q, page, limit, status });
  const data = await pyxisAdminRequest(endpoint, {
    method: 'GET',
    token,
    signal,
    buildApiUrl,
    fetchImpl,
    timeoutMs,
  });
  return normalizeAccountsPage(data, { page, pageSize: limit || 20 });
}

export async function getPyxisAdminAccount(
  accountId,
  { token, signal, buildApiUrl, fetchImpl = fetch, timeoutMs = PYXIS_ADMIN_REQUEST_TIMEOUT_MS } = {}
) {
  const cleanId = trimString(String(accountId ?? ''));
  if (!cleanId) {
    throw new PyxisAdminApiError('Account ID is required.', { status: 400, code: 'INVALID_ACCOUNT_ID' });
  }
  const data = await pyxisAdminRequest(PYXIS_ADMIN_ENDPOINTS.accountDetail(cleanId), {
    method: 'GET',
    token,
    signal,
    buildApiUrl,
    fetchImpl,
    timeoutMs,
  });
  const detail = normalizeAccountDetail(data);
  if (!detail.account) {
    throw new PyxisAdminApiError('Received an unexpected account response.', {
      status: 502,
      code: 'INVALID_RESPONSE',
    });
  }
  return detail;
}

export async function getPyxisAdminAccountOrders(
  accountId,
  { page = null, limit = null, token, signal, buildApiUrl, fetchImpl = fetch, timeoutMs = PYXIS_ADMIN_REQUEST_TIMEOUT_MS } = {}
) {
  const cleanId = trimString(String(accountId ?? ''));
  if (!cleanId) {
    throw new PyxisAdminApiError('Account ID is required.', { status: 400, code: 'INVALID_ACCOUNT_ID' });
  }
  const data = await pyxisAdminRequest(PYXIS_ADMIN_ENDPOINTS.accountOrders(cleanId, { page, limit }), {
    method: 'GET',
    token,
    signal,
    buildApiUrl,
    fetchImpl,
    timeoutMs,
  });
  return normalizeAccountOrders(data);
}

/**
 * Merge a PATCH /accounts/:id response onto an existing normalized account so
 * minimal server payloads ({ id, active, updatedAt, audit }) never erase fields
 * already loaded from GET /accounts/:id.
 */
export function mergeUpdatedAccount(existingAccount, patchPayload, fallbackActive) {
  const root = patchPayload && typeof patchPayload === 'object' ? patchPayload : {};
  const raw = root.account && typeof root.account === 'object'
    ? root.account
    : root.user && typeof root.user === 'object'
      ? root.user
      : root;

  let nextActive = typeof fallbackActive === 'boolean' ? fallbackActive : existingAccount?.active ?? true;
  if (typeof raw.active === 'boolean') nextActive = raw.active;
  else if (typeof raw.isActive === 'boolean') nextActive = raw.isActive;
  else if (typeof raw.disabled === 'boolean') nextActive = !raw.disabled;
  else if (trimString(raw.status).toLowerCase() === 'disabled' || trimString(raw.status).toLowerCase() === 'inactive') {
    nextActive = false;
  } else if (trimString(raw.status).toLowerCase() === 'active') {
    nextActive = true;
  }

  const normalizedFull = normalizeAccount(raw);
  const audit = root.audit && typeof root.audit === 'object'
    ? root.audit
    : raw.lastAudit && typeof raw.lastAudit === 'object'
      ? raw.lastAudit
      : root.auditId || raw.auditId
        ? { id: trimString(String(root.auditId || raw.auditId)) }
        : existingAccount?.lastAudit || null;

  if (!existingAccount) {
    return {
      account: normalizedFull ? { ...normalizedFull, active: nextActive, lastAudit: audit } : null,
      audit,
    };
  }

  const merged = {
    ...existingAccount,
    active: nextActive,
    username: normalizedFull?.username || existingAccount.username,
    email: normalizedFull?.email || existingAccount.email,
    fullName: normalizedFull?.fullName || existingAccount.fullName,
    phone: normalizedFull?.phone || existingAccount.phone,
    organization: normalizedFull?.organization || existingAccount.organization,
    companyId: normalizedFull?.companyId || existingAccount.companyId,
    role: normalizedFull?.role || existingAccount.role,
    isPyxisAdmin: raw.isPyxisAdmin !== undefined || raw.pyxisAdmin !== undefined
      ? Boolean(normalizedFull?.isPyxisAdmin)
      : existingAccount.isPyxisAdmin,
    isStaff: raw.isStaff !== undefined || raw.staff !== undefined || raw.isPyxisAdmin !== undefined
      ? Boolean(normalizedFull?.isStaff)
      : existingAccount.isStaff,
    credits: normalizedFull?.credits !== null && normalizedFull?.credits !== undefined
      ? normalizedFull.credits
      : existingAccount.credits,
    orderCount: normalizedFull?.orderCount !== null && normalizedFull?.orderCount !== undefined
      ? normalizedFull.orderCount
      : existingAccount.orderCount,
    updatedAt: raw.updatedAt || existingAccount.updatedAt,
    disabledAt: nextActive ? null : (raw.disabledAt || existingAccount.disabledAt),
    disabledBy: nextActive ? '' : (trimString(raw.disabledBy || raw.updatedBy) || existingAccount.disabledBy),
    lastAudit: audit,
  };

  return { account: merged, audit };
}

/**
 * Merge a PATCH /orders/:id/fulfillment response onto an existing normalized
 * order so minimal server payloads ({ orderId, fulfillmentStatus, updatedAt })
 * preserve items, totals, addresses, and read-only paymentStatus.
 */
export function mergeUpdatedOrder(existingOrder, patchPayload) {
  const root = patchPayload && typeof patchPayload === 'object' ? patchPayload : {};
  const raw = root.order && typeof root.order === 'object' ? root.order : root;
  const rawFulfillment = trimString(raw.fulfillmentStatus || raw.fulfillment?.status || '').toLowerCase();
  if (rawFulfillment !== 'completed' && rawFulfillment !== 'pending') {
    return null;
  }

  if (!existingOrder) {
    return normalizeAdminOrder(raw);
  }

  const normalizedFull = normalizeAdminOrder({
    ...raw,
    orderId: raw.orderId ?? raw.id ?? raw._id ?? existingOrder.orderId,
  });

  const hasPaymentStatus = Boolean(trimString(raw.paymentStatus || raw.status));
  const hasItems = Array.isArray(raw.items);
  const hasBilling = Boolean(raw.billing || raw.billingAddress || raw.customer);
  const hasShipping = Boolean(raw.shipping || raw.shippingAddress);
  const hasTotal = toOptionalFiniteNumber(raw.totalCents ?? raw.amountTotalCents ?? raw.totalAmountCents) !== null;

  return {
    ...existingOrder,
    fulfillmentStatus: rawFulfillment,
    paymentStatus: hasPaymentStatus && normalizedFull ? normalizedFull.paymentStatus : existingOrder.paymentStatus,
    items: hasItems && normalizedFull ? normalizedFull.items : existingOrder.items,
    totalPacks: hasItems && normalizedFull ? normalizedFull.totalPacks : existingOrder.totalPacks,
    totalMg: hasItems && normalizedFull ? normalizedFull.totalMg : existingOrder.totalMg,
    totalCents: hasTotal && normalizedFull ? normalizedFull.totalCents : existingOrder.totalCents,
    currency: trimString(raw.currency) && normalizedFull ? normalizedFull.currency : existingOrder.currency,
    billing: hasBilling && normalizedFull ? normalizedFull.billing : existingOrder.billing,
    shipping: hasShipping && normalizedFull ? normalizedFull.shipping : existingOrder.shipping,
    updatedAt: raw.updatedAt || existingOrder.updatedAt,
    fulfilledAt: rawFulfillment === 'completed'
      ? (raw.fulfilledAt || raw.completedAt || raw.fulfillmentUpdatedAt || existingOrder.fulfilledAt)
      : null,
    fulfilledBy: rawFulfillment === 'completed'
      ? (trimString(raw.fulfilledBy || raw.completedBy || raw.fulfillmentUpdatedBy) || existingOrder.fulfilledBy)
      : '',
  };
}

/**
 * Audited account status update: PATCH /api/pyxis-admin/accounts/:id { active }.
 */
export async function setPyxisAdminAccountActive(
  accountId,
  active,
  { existingAccount = null, token, signal, buildApiUrl, fetchImpl = fetch, timeoutMs = PYXIS_ADMIN_REQUEST_TIMEOUT_MS } = {}
) {
  const cleanId = trimString(String(accountId ?? ''));
  if (!cleanId) {
    throw new PyxisAdminApiError('Account ID is required.', { status: 400, code: 'INVALID_ACCOUNT_ID' });
  }
  if (typeof active !== 'boolean') {
    throw new PyxisAdminApiError('Active status must be a boolean.', { status: 400, code: 'INVALID_ACTIVE_STATUS' });
  }
  const data = await pyxisAdminRequest(PYXIS_ADMIN_ENDPOINTS.updateAccount(cleanId), {
    method: 'PATCH',
    body: { active },
    token,
    signal,
    buildApiUrl,
    fetchImpl,
    timeoutMs,
  });
  const detail = mergeUpdatedAccount(existingAccount, data, active);
  if (!detail.account) {
    throw new PyxisAdminApiError('Account status update returned an incomplete response.', {
      status: 502,
      code: 'INVALID_RESPONSE',
    });
  }
  return detail;
}

/**
 * Toggle order fulfillment status independently of payment status:
 * PATCH /api/pyxis-admin/orders/:id/fulfillment { fulfillmentStatus: 'completed' | 'pending' }.
 */
export async function setPyxisAdminOrderFulfillment(
  orderId,
  fulfillmentStatus,
  { existingOrder = null, token, signal, buildApiUrl, fetchImpl = fetch, timeoutMs = PYXIS_ADMIN_REQUEST_TIMEOUT_MS } = {}
) {
  const cleanOrderId = trimString(String(orderId ?? ''));
  if (!cleanOrderId) {
    throw new PyxisAdminApiError('Order ID is required.', { status: 400, code: 'INVALID_ORDER_ID' });
  }
  if (fulfillmentStatus !== 'completed' && fulfillmentStatus !== 'pending') {
    throw new PyxisAdminApiError('Fulfillment status must be "completed" or "pending".', {
      status: 400,
      code: 'INVALID_FULFILLMENT_STATUS',
    });
  }
  const data = await pyxisAdminRequest(PYXIS_ADMIN_ENDPOINTS.updateOrderFulfillment(cleanOrderId), {
    method: 'PATCH',
    body: { fulfillmentStatus },
    token,
    signal,
    buildApiUrl,
    fetchImpl,
    timeoutMs,
  });
  const merged = mergeUpdatedOrder(existingOrder, data);
  if (!merged) {
    throw new PyxisAdminApiError('Order fulfillment update did not return a valid fulfillment status.', {
      status: 502,
      code: 'INVALID_RESPONSE',
    });
  }
  return { order: merged, raw: data };
}
