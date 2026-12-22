import { createHash } from 'node:crypto';
import { SHIPPING_NOTE } from './compoundShopOrders.js';

export const OBJECT_ID_HEX = /^[a-fA-F0-9]{24}$/;
export const PYXIS_ADMIN_MAX_PAGE = 1000;
export const PYXIS_ADMIN_DEFAULT_PAGE_SIZE = 25;
export const PYXIS_ADMIN_MAX_PAGE_SIZE = 50;
export const PYXIS_ADMIN_MAX_QUERY_LENGTH = 100;
export const PYXIS_ADMIN_REASON_MAX_LENGTH = 300;
export const PYXIS_ADMIN_DEFAULT_ORDERS_PAGE_SIZE = 20;

const ALLOWED_ACTIVE_FILTERS = new Set(['all', 'true', 'false']);
const ALLOWED_ACCOUNT_TYPES = new Set(['all', 'customer', 'legacy']);
const ALLOWED_ACCOUNT_SORTS = Object.freeze({
  createdAt_desc: { createdAt: -1, _id: -1 },
  createdAt_asc: { createdAt: 1, _id: 1 },
  username_asc: { username: 1, _id: 1 },
  username_desc: { username: -1, _id: -1 },
  credits_desc: { simulationTokens: -1, _id: -1 },
  credits_asc: { simulationTokens: 1, _id: 1 },
});
// Orders staff can act on: sent to Pyxis or paid. Card checkouts are stored
// before payment, so awaiting_payment, payment_failed and expired never qualify.
const NEEDS_ACTION_ORDER_STATUSES = Object.freeze(['submitted', 'paid']);
const ALLOWED_ORDER_STATUSES = new Set(['all', 'needs_action', 'submitted', 'awaiting_payment', 'paid', 'expired', 'payment_failed']);
const ALLOWED_FULFILLMENT_STATUSES = new Set(['all', 'pending', 'processing', 'shipped', 'delivered', 'cancelled', 'completed']);
const ALLOWED_ORDER_CURRENCIES = new Set(['all', 'usd', 'eur']);

// Explicit Mongo projections keep password hashes, Stripe session/checkout
// internals, offer tokens, and private research fields out of staff queries.
export const STAFF_USER_PROJECTION = Object.freeze({
  _id: 1,
  username: 1,
  email: 1,
  contactName: 1,
  fullName: 1,
  phone: 1,
  companyId: 1,
  companyName: 1,
  role: 1,
  accountType: 1,
  signupSource: 1,
  isolatedTenant: 1,
  active: 1,
  verified: 1,
  simulationTokens: 1,
  trialClaimed: 1,
  lastPlanPurchased: 1,
  createdAt: 1,
  updatedAt: 1,
});

export const STAFF_COMPANY_PROJECTION = Object.freeze({
  _id: 1,
  companyId: 1,
  name: 1,
  active: 1,
  isolatedCustomer: 1,
  tenantType: 1,
  createdAt: 1,
});

export const STAFF_ORDER_PROJECTION = Object.freeze({
  _id: 1,
  username: 1,
  userId: 1,
  companyId: 1,
  status: 1,
  fulfillmentStatus: 1,
  fulfillmentUpdatedAt: 1,
  fulfillmentUpdatedBy: 1,
  currency: 1,
  totalCents: 1,
  orderMethod: 1,
  createdByStaffUserId: 1,
  priceBookVersion: 1,
  items: 1,
  customer: 1,
  shipping: 1,
  createdAt: 1,
  updatedAt: 1,
  paidAt: 1,
});

function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if ((code >= 0 && code <= 31) || code === 127) return true;
  }
  return false;
}

/**
 * Parse PYXIS_ADMIN_USER_IDS into a strict allowlist of canonical lowercase
 * 24-hex MongoDB ObjectId strings. Non-ObjectId values (emails, usernames,
 * wildcards, role names) are rejected and ignored so authorization fails closed.
 */
export function parsePyxisAdminUserIds(rawValue, { onInvalidEntry } = {}) {
  const ids = new Set();
  if (typeof rawValue !== 'string' || !rawValue.trim()) {
    return ids;
  }
  for (const part of rawValue.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (OBJECT_ID_HEX.test(trimmed)) {
      ids.add(trimmed.toLowerCase());
    } else if (typeof onInvalidEntry === 'function') {
      onInvalidEntry(trimmed);
    }
  }
  return ids;
}

export function isCanonicalObjectId(value) {
  return typeof value === 'string' && OBJECT_ID_HEX.test(value.trim());
}

export function isDemoAccount(user, demoUsername) {
  const configured = typeof demoUsername === 'string' ? demoUsername.trim().toLowerCase() : '';
  if (!configured) return false;
  const username = typeof user?.username === 'string' ? user.username.trim().toLowerCase() : '';
  return Boolean(username && username === configured);
}

/**
 * Server-owned fail-closed Pyxis staff authorization check.
 * Grants access ONLY when the active, non-demo, Mongo-backed user's immutable
 * _id is explicitly present in PYXIS_ADMIN_USER_IDS.
 * Never trusts email, company role, client headers, request body, or JWT flags.
 */
export function isAuthorizedPyxisAdmin({
  reqUser,
  dbUser,
  adminUserIds,
  demoMode = false,
  demoUsername = '',
}) {
  if (demoMode) return false;
  if (!(adminUserIds instanceof Set) || adminUserIds.size === 0) return false;
  if (!reqUser || reqUser.demo === true) return false;
  if (!dbUser || !dbUser._id) return false;
  if (dbUser.active !== true || dbUser.verified !== true) return false;
  if (isDemoAccount(dbUser, demoUsername)) return false;

  const dbUserId = typeof dbUser._id === 'string'
    ? dbUser._id.trim().toLowerCase()
    : dbUser._id.toString().toLowerCase();
  if (!OBJECT_ID_HEX.test(dbUserId)) return false;

  // If the JWT carried a userId claim, it must match the live Mongo _id.
  if (reqUser.userId !== undefined && reqUser.userId !== null && String(reqUser.userId).trim() !== '') {
    if (String(reqUser.userId).trim().toLowerCase() !== dbUserId) return false;
  }

  return adminUserIds.has(dbUserId);
}

/**
 * Decide whether a Pyxis staff actor is permitted to toggle active status on a
 * target account. Protects self, other Pyxis staff, and the configured demo account.
 */
export function evaluateAccountStatusTarget({
  actorUserId,
  targetUser,
  adminUserIds,
  demoUsername = '',
}) {
  const targetUserId = targetUser?._id?.toString?.().toLowerCase() || '';
  const normalizedActorId = typeof actorUserId === 'string' ? actorUserId.trim().toLowerCase() : '';

  if (!targetUserId) {
    return { allowed: false, status: 404, code: 'ACCOUNT_NOT_FOUND', error: 'Account not found' };
  }
  if (normalizedActorId && targetUserId === normalizedActorId) {
    return {
      allowed: false,
      status: 403,
      code: 'PYXIS_ADMIN_SELF_PROTECTED',
      error: 'You cannot change the active status of your own account.',
    };
  }
  if (isDemoAccount(targetUser, demoUsername)) {
    return {
      allowed: false,
      status: 403,
      code: 'PYXIS_ADMIN_DEMO_PROTECTED',
      error: 'The configured demo account cannot be modified here.',
    };
  }
  if (adminUserIds instanceof Set && adminUserIds.has(targetUserId)) {
    return {
      allowed: false,
      status: 403,
      code: 'PYXIS_ADMIN_STAFF_PROTECTED',
      error: 'Other Pyxis staff accounts cannot be modified here.',
    };
  }
  return { allowed: true };
}

function parseOptionalStringQuery(raw, fieldName, { maxLength = PYXIS_ADMIN_MAX_QUERY_LENGTH } = {}) {
  if (raw === undefined) return { value: '' };
  if (typeof raw !== 'string') return { error: `${fieldName} must be a string` };
  const trimmed = raw.trim();
  if (trimmed.length > maxLength) {
    return { error: `${fieldName} must be ${maxLength} characters or fewer` };
  }
  if (hasControlChars(trimmed)) {
    return { error: `${fieldName} contains invalid characters` };
  }
  return { value: trimmed };
}

function parseBoundedIntQuery(raw, fieldName, { defaultValue, min, max }) {
  if (raw === undefined || raw === '') return { value: defaultValue };
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    return { error: `${fieldName} must be an integer between ${min} and ${max}` };
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    return { error: `${fieldName} must be an integer between ${min} and ${max}` };
  }
  const parsed = Number.parseInt(str, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    return { error: `${fieldName} must be an integer between ${min} and ${max}` };
  }
  return { value: parsed };
}

function parseEnumQuery(raw, fieldName, allowedSet, defaultValue) {
  if (raw === undefined || raw === '') return { value: defaultValue };
  if (typeof raw !== 'string') return { error: `Invalid ${fieldName} filter` };
  const normalized = raw.trim();
  if (!allowedSet.has(normalized)) {
    return { error: `${fieldName} must be one of: ${Array.from(allowedSet).join(', ')}` };
  }
  return { value: normalized };
}

export function parseAccountsListQuery(query = {}) {
  const qCheck = parseOptionalStringQuery(query.q, 'q');
  if (qCheck.error) return { error: qCheck.error };

  const activeCheck = parseEnumQuery(query.active, 'active', ALLOWED_ACTIVE_FILTERS, 'all');
  if (activeCheck.error) return { error: activeCheck.error };

  const typeCheck = parseEnumQuery(query.accountType, 'accountType', ALLOWED_ACCOUNT_TYPES, 'all');
  if (typeCheck.error) return { error: typeCheck.error };

  const sortAllowed = new Set(Object.keys(ALLOWED_ACCOUNT_SORTS));
  const sortCheck = parseEnumQuery(query.sort, 'sort', sortAllowed, 'createdAt_desc');
  if (sortCheck.error) return { error: sortCheck.error };

  const pageCheck = parseBoundedIntQuery(query.page, 'page', {
    defaultValue: 1,
    min: 1,
    max: PYXIS_ADMIN_MAX_PAGE,
  });
  if (pageCheck.error) return { error: pageCheck.error };

  const pageSizeCheck = parseBoundedIntQuery(query.pageSize, 'pageSize', {
    defaultValue: PYXIS_ADMIN_DEFAULT_PAGE_SIZE,
    min: 1,
    max: PYXIS_ADMIN_MAX_PAGE_SIZE,
  });
  if (pageSizeCheck.error) return { error: pageSizeCheck.error };

  return {
    q: qCheck.value,
    active: activeCheck.value,
    accountType: typeCheck.value,
    sort: sortCheck.value,
    sortSpec: ALLOWED_ACCOUNT_SORTS[sortCheck.value],
    page: pageCheck.value,
    pageSize: pageSizeCheck.value,
  };
}

/** Mongo condition for a parsed order `status` filter, or null for every status. */
export function orderStatusCondition(status) {
  if (status === 'all') return null;
  return { status: status === 'needs_action' ? { $in: [...NEEDS_ACTION_ORDER_STATUSES] } : status };
}

export function parseOrdersListQuery(query = {}, { defaultPageSize = PYXIS_ADMIN_DEFAULT_PAGE_SIZE } = {}) {
  const qCheck = parseOptionalStringQuery(query.q, 'q');
  if (qCheck.error) return { error: qCheck.error };

  let userId = '';
  if (query.userId !== undefined && query.userId !== '') {
    if (!isCanonicalObjectId(query.userId)) {
      return { error: 'userId must be a valid 24-character account ID' };
    }
    userId = query.userId.trim().toLowerCase();
  }

  const statusCheck = parseEnumQuery(query.status, 'status', ALLOWED_ORDER_STATUSES, 'all');
  if (statusCheck.error) return { error: statusCheck.error };

  const fulfillmentCheck = parseEnumQuery(
    query.fulfillmentStatus,
    'fulfillmentStatus',
    ALLOWED_FULFILLMENT_STATUSES,
    'all',
  );
  if (fulfillmentCheck.error) return { error: fulfillmentCheck.error };

  const currencyCheck = parseEnumQuery(query.currency, 'currency', ALLOWED_ORDER_CURRENCIES, 'all');
  if (currencyCheck.error) return { error: currencyCheck.error };

  const pageCheck = parseBoundedIntQuery(query.page, 'page', {
    defaultValue: 1,
    min: 1,
    max: PYXIS_ADMIN_MAX_PAGE,
  });
  if (pageCheck.error) return { error: pageCheck.error };

  const pageSizeCheck = parseBoundedIntQuery(query.pageSize, 'pageSize', {
    defaultValue: defaultPageSize,
    min: 1,
    max: PYXIS_ADMIN_MAX_PAGE_SIZE,
  });
  if (pageSizeCheck.error) return { error: pageSizeCheck.error };

  return {
    q: qCheck.value,
    userId,
    status: statusCheck.value,
    fulfillmentStatus: fulfillmentCheck.value,
    currency: currencyCheck.value,
    page: pageCheck.value,
    pageSize: pageSizeCheck.value,
  };
}

export function parseStatusUpdateBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Request body must be a JSON object' };
  }
  if (typeof body.active !== 'boolean') {
    return { error: 'active must be a boolean' };
  }
  let reason = null;
  if (body.reason !== undefined && body.reason !== null) {
    if (typeof body.reason !== 'string' || hasControlChars(body.reason)) {
      return { error: 'reason must be a plain text string' };
    }
    const trimmed = body.reason.trim().replace(/\s+/g, ' ');
    if (trimmed.length > PYXIS_ADMIN_REASON_MAX_LENGTH) {
      return { error: `reason must be ${PYXIS_ADMIN_REASON_MAX_LENGTH} characters or fewer` };
    }
    reason = trimmed || null;
  }
  return { active: body.active, reason };
}

export function buildPaginationMeta({ page, pageSize, total }) {
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  const totalPages = safeTotal === 0 ? 0 : Math.ceil(safeTotal / pageSize);
  return {
    page,
    pageSize,
    total: safeTotal,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  };
}

function serializeSafeAddress(address) {
  if (!address || typeof address !== 'object') return null;
  return {
    line1: typeof address.line1 === 'string' ? address.line1 : null,
    line2: typeof address.line2 === 'string' ? address.line2 : null,
    city: typeof address.city === 'string' ? address.city : null,
    state: typeof address.state === 'string' ? address.state : null,
    postal_code: typeof address.postal_code === 'string' ? address.postal_code : null,
    country: typeof address.country === 'string' ? address.country : null,
  };
}

function serializeBillingContact(customer) {
  if (!customer || typeof customer !== 'object') return null;
  return {
    name: typeof customer.name === 'string' ? customer.name : null,
    email: typeof customer.email === 'string' ? customer.email : null,
    phone: typeof customer.phone === 'string' ? customer.phone : null,
    address: serializeSafeAddress(customer.address),
  };
}

function serializeShippingContact(shipping) {
  if (!shipping || typeof shipping !== 'object') return null;
  return {
    name: typeof shipping.name === 'string' ? shipping.name : null,
    address: serializeSafeAddress(shipping.address),
  };
}

// Number(null) is 0: unpriced manual orders must stay null, never a fabricated 0.
function finiteOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function serializeStaffOrderItem(item) {
  if (!item || typeof item !== 'object') return null;
  const out = {
    rowId: typeof item.rowId === 'string' || Number.isSafeInteger(item.rowId) ? String(item.rowId) : null,
    source: typeof item.source === 'string' ? item.source : null,
    code: typeof item.code === 'string' ? item.code : null,
    amountMg: finiteOrNull(item.amountMg),
    quantity: finiteOrNull(item.quantity),
    unitAmountCents: finiteOrNull(item.unitAmountCents),
    lineTotalCents: finiteOrNull(item.lineTotalCents),
  };
  if (typeof item.leadTime === 'string' && item.leadTime) {
    out.leadTime = item.leadTime;
  }
  return out;
}

export function contactVersion(...values) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

/**
 * Strict allowlist serializer for staff order views.
 * Never exposes payment internals (Stripe session/checkout IDs, checkoutParams,
 * checkoutUrl, fingerprints, offer tokens, card details) or chemical SMILES.
 */
export function serializeStaffOrder(order, accountSummary = null) {
  const items = Array.isArray(order?.items)
    ? order.items.map(serializeStaffOrderItem).filter(Boolean)
    : [];
  const itemCount = items.reduce((sum, entry) => sum + (entry.quantity || 0), 0);
  const totalMg = Number(items.reduce((sum, entry) => sum + ((entry.amountMg || 0) * (entry.quantity || 0)), 0).toFixed(6));

  const serialized = {
    orderId: String(order._id),
    addressVersion: contactVersion(order._id, order.customer, order.shipping),
    status: typeof order.status === 'string' ? order.status : 'awaiting_payment',
    fulfillmentStatus: typeof order.fulfillmentStatus === 'string' ? order.fulfillmentStatus : 'pending',
    fulfillmentUpdatedAt: order.fulfillmentUpdatedAt || null,
    fulfillmentUpdatedBy: order.fulfillmentUpdatedBy || null,
    orderMethod: typeof order.orderMethod === 'string' ? order.orderMethod : null,
    recordedByStaff: typeof order.createdByStaffUserId === 'string' && order.createdByStaffUserId !== '',
    // Manual orders may carry no price (totalCents/currency null); never invent one.
    currency: typeof order.currency === 'string' ? order.currency : (order.orderMethod === 'manual' ? null : 'usd'),
    totalCents: finiteOrNull(order.totalCents) ?? (order.orderMethod === 'manual' ? null : 0),
    lineCount: items.length,
    itemCount,
    totalMg,
    items,
    priceBookVersion: typeof order.priceBookVersion === 'string' ? order.priceBookVersion : null,
    shippingNote: finiteOrNull(order.totalCents) === null && order.orderMethod === 'manual' ? null : SHIPPING_NOTE,
    billingContact: serializeBillingContact(order.customer),
    shippingContact: serializeShippingContact(order.shipping),
    createdAt: order.createdAt || null,
    updatedAt: order.updatedAt || null,
    paidAt: order.paidAt || null,
  };
  if (accountSummary) {
    serialized.account = accountSummary;
  }
  return serialized;
}

/**
 * Strict allowlist serializer for staff account list & detail views.
 * Never exposes password hashes, Stripe internals, or private research data.
 */
export function serializeStaffAccount({
  user,
  company = null,
  memberCount = null,
  orderSummary = null,
  actorUserId = '',
  adminUserIds = new Set(),
  demoUsername = '',
}) {
  const userId = user._id.toString();
  const isolatedCustomer = Boolean(user.isolatedTenant === true || company?.isolatedCustomer === true);
  const isDemo = isDemoAccount(user, demoUsername);
  const isStaff = !isDemo && adminUserIds.has(userId.toLowerCase());
  const toggleCheck = evaluateAccountStatusTarget({
    actorUserId,
    targetUser: user,
    adminUserIds,
    demoUsername,
  });

  const companyId = user.companyId || company?.companyId || null;
  const companyName = company?.name || user.companyName || null;

  const account = {
    userId,
    username: user.username,
    contact: {
      email: user.email || null,
      fullName: (user.contactName ?? user.fullName) || null,
      phone: user.phone || null,
    },
    company: companyId || companyName
      ? {
          companyId,
          name: companyName,
          active: company ? company.active !== false : null,
          isolatedCustomer,
          memberCount: Number.isInteger(memberCount) ? memberCount : null,
        }
      : null,
    accountType: isolatedCustomer || user.accountType === 'customer' ? 'customer' : 'legacy',
    signupSource: user.signupSource || 'legacy',
    role: user.role || 'member',
    active: user.active !== false,
    verified: user.verified === true,
    credits: Number.isFinite(Number(user.simulationTokens)) ? Number(user.simulationTokens) : 0,
    trialClaimed: user.trialClaimed === true,
    lastPlanPurchased: typeof user.lastPlanPurchased === 'string' ? user.lastPlanPurchased : null,
    isPyxisAdmin: isStaff,
    isDemoAccount: isDemo,
    canToggleActive: toggleCheck.allowed,
    createdAt: user.createdAt || null,
    updatedAt: user.updatedAt || null,
  };

  if (orderSummary) {
    account.orderSummary = orderSummary;
  }
  return account;
}

export function serializeStaffAuditEntry(entry) {
  return {
    action: entry.action,
    status: entry.status,
    code: entry.code || null,
    actorUserId: entry.actorUserId || null,
    actorUsername: entry.actorUsername || null,
    targetUserId: entry.targetUserId || null,
    previousActive: typeof entry.previousActive === 'boolean' ? entry.previousActive : null,
    nextActive: typeof entry.nextActive === 'boolean' ? entry.nextActive : null,
    changed: entry.changed === true,
    reason: entry.reason || null,
    timestamp: entry.timestamp || null,
  };
}


export const STAFF_MANUAL_ORDER_MAX_LINES = 25;
export const STAFF_MANUAL_ORDER_MAX_QUANTITY = 1000;
export const STAFF_MANUAL_ORDER_MAX_AMOUNT_MG = 100000;
const MANUAL_ORDER_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,119}$/;
// Compound display codes only: no control characters or markup.
const MANUAL_ORDER_CODE = /^[A-Za-z0-9][A-Za-z0-9 ._:/#+()-]{0,63}$/;

export class StaffManualOrderError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/**
 * Validate a staff manual order body. Prices, totals, currency and payment
 * fields in the body are ignored: staff orders are never priced or paid here.
 * `validateOrderAddresses({billing,shipping})` returns normalized flat contacts
 * or throws; both are injected so this stays pure and testable.
 */
export function parseStaffManualOrderBody(body, { validateOrderAddresses } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new StaffManualOrderError('INVALID_BODY', 'Expected a JSON object.');
  }
  const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
  if (!MANUAL_ORDER_KEY.test(idempotencyKey)) {
    throw new StaffManualOrderError('INVALID_IDEMPOTENCY_KEY', 'idempotencyKey must be 8-120 letters, digits or . _ : -.');
  }
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > STAFF_MANUAL_ORDER_MAX_LINES) {
    throw new StaffManualOrderError('INVALID_ITEMS', `Add between 1 and ${STAFF_MANUAL_ORDER_MAX_LINES} order lines.`);
  }
  const seen = new Set();
  const items = body.items.map((raw, index) => {
    const line = `Line ${index + 1}`;
    if (!raw || typeof raw !== 'object') throw new StaffManualOrderError('INVALID_ITEMS', `${line}: invalid entry.`);
    const code = typeof raw.code === 'string' ? raw.code.trim() : '';
    if (!MANUAL_ORDER_CODE.test(code)) {
      throw new StaffManualOrderError('INVALID_CODE', `${line}: enter a compound code (up to 64 characters).`);
    }
    const amountMg = typeof raw.amountMg === 'number' ? raw.amountMg : (typeof raw.amountMg === 'string' && raw.amountMg.trim() ? Number(raw.amountMg) : NaN);
    if (!Number.isFinite(amountMg) || amountMg <= 0 || amountMg > STAFF_MANUAL_ORDER_MAX_AMOUNT_MG) {
      throw new StaffManualOrderError('INVALID_AMOUNT', `${line}: amount must be greater than 0 mg and at most ${STAFF_MANUAL_ORDER_MAX_AMOUNT_MG} mg.`);
    }
    const quantity = typeof raw.quantity === 'number' ? raw.quantity : (typeof raw.quantity === 'string' && raw.quantity.trim() ? Number(raw.quantity) : NaN);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > STAFF_MANUAL_ORDER_MAX_QUANTITY) {
      throw new StaffManualOrderError('INVALID_QUANTITY', `${line}: quantity must be a whole number from 1 to ${STAFF_MANUAL_ORDER_MAX_QUANTITY}.`);
    }
    const rounded = Number(amountMg.toFixed(6));
    if (rounded <= 0) throw new StaffManualOrderError('INVALID_AMOUNT', `${line}: amount is too small.`);
    const duplicateKey = `${code}\u0000${rounded}`;
    if (seen.has(duplicateKey)) {
      throw new StaffManualOrderError('DUPLICATE_LINE', `${line}: same code and amount already listed; raise its quantity instead.`);
    }
    seen.add(duplicateKey);
    return { code, amountMg: rounded, quantity };
  });

  let contacts;
  try {
    contacts = validateOrderAddresses({ billing: body.billing, shipping: body.shipping });
  } catch (error) {
    throw new StaffManualOrderError('INVALID_ADDRESS', error?.message || 'Billing and shipping details are invalid.');
  }
  if (!contacts?.billing || !contacts?.shipping) {
    throw new StaffManualOrderError('INVALID_ADDRESS', 'Billing and shipping details are required.');
  }
  return { idempotencyKey, items, billing: contacts.billing, shipping: contacts.shipping, normalized: contacts };
}

/** Stable hash of what the staff member submitted, to tell a retry from a conflicting reuse of a key. */
export function staffManualOrderRequestHash({ items, billing, shipping }) {
  return createHash('sha256').update(JSON.stringify({ items, billing, shipping })).digest('hex');
}

/**
 * Account guard for staff-recorded orders: an existing, active, non-demo,
 * non-staff account (never the actor's own) that has a username to own the order.
 */
export function evaluateManualOrderTarget({ actorUserId, targetUser, adminUserIds, demoUsername = '' }) {
  const guard = evaluateAccountStatusTarget({ actorUserId, targetUser, adminUserIds, demoUsername });
  if (!guard.allowed) {
    return { ...guard, error: guard.status === 404 ? guard.error : 'Orders cannot be recorded on this account (own, staff or demo account).' };
  }
  if (!targetUser.username || typeof targetUser.username !== 'string') {
    return { allowed: false, status: 409, code: 'ACCOUNT_HAS_NO_USERNAME', error: 'This account cannot own orders.' };
  }
  if (targetUser.active === false) {
    return { allowed: false, status: 409, code: 'ACCOUNT_INACTIVE', error: 'Enable this account before making changes.' };
  }
  return { allowed: true };
}
