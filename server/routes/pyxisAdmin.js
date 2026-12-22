import express from 'express';
import { ObjectId } from 'mongodb';
import { COMPOUND_ORDER_ID, compoundOrderId, manualOrderContacts } from '../utils/compoundShopOrders.js';
import { serializeOrderAddresses, validateAddressDefaults, validateOrderAddresses } from '../utils/orderAddresses.js';
import { CONTACT_NAME_MAX_LENGTH, PHONE_MAX_LENGTH, escapeRegexLiteral, validateOptionalText } from '../utils/customerSignup.js';
import {
  buildPaginationMeta,
  contactVersion,
  evaluateAccountStatusTarget,
  evaluateManualOrderTarget,
  isAuthorizedPyxisAdmin,
  isCanonicalObjectId,
  parseAccountsListQuery,
  orderStatusCondition,
  parseOrdersListQuery,
  parsePyxisAdminUserIds,
  parseStaffManualOrderBody,
  parseStatusUpdateBody,
  PYXIS_ADMIN_DEFAULT_ORDERS_PAGE_SIZE,
  serializeStaffAccount,
  serializeStaffAuditEntry,
  serializeStaffOrder,
  STAFF_COMPANY_PROJECTION,
  STAFF_ORDER_PROJECTION,
  STAFF_USER_PROJECTION,
  StaffManualOrderError,
  staffManualOrderRequestHash,
} from '../utils/pyxisAdmin.js';

const profileProjection = { ...STAFF_USER_PROJECTION, orderAddresses: 1 };
const profileVersion = (user) => contactVersion(user._id, user.contactName, user.fullName, user.phone, user.orderAddresses);
const conflict = (res) => res.status(409).json({ error: 'These details have changed. Refresh the account before saving again.' });

function buildAccountOrdersFilter(user) {
  const userId = user._id.toString();
  const companyId = String(user.companyId || '');
  // Match by name only when the order names no account: a removed member's
  // username can be reused by someone else.
  const byName = { username: user.username, userId: { $in: ['', null] } };
  const clauses = [{ ...byName, companyId }, { userId }];
  // Cover legacy accounts that placed orders before companyId was backfilled.
  if (companyId) {
    clauses.push({ ...byName, companyId: '' });
  }
  return { $or: clauses };
}

function emptyOrderSummary({ includeCurrencyTotals = false } = {}) {
  const base = { totalOrders: 0, paidOrders: 0, latestOrderAt: null };
  if (includeCurrencyTotals) base.paidTotalsByCurrency = {};
  return base;
}

export function createPyxisAdminRouter({
  getUsers,
  getCompanies,
  getOrders,
  getStaffAuditLogs,
  middleware = [],
  readRateLimit = (_req, _res, next) => next(),
  writeRateLimit = (_req, _res, next) => next(),
  getRawAdminUserIds = () => process.env.PYXIS_ADMIN_USER_IDS || '',
  getDemoUsername = () => process.env.DEMO_USERNAME || '',
  getClientIp = (req) => req?.ip || null,
  demoMode = false,
  // Injectable for tests; the defaults are the shared order-address contract.
  validateAddresses = validateOrderAddresses,
  toManualContacts = manualOrderContacts,
}) {
  const router = express.Router();

  let cachedRawIds = null;
  let cachedIdSet = new Set();
  function resolveAdminUserIds() {
    const raw = String(getRawAdminUserIds() || '');
    if (raw !== cachedRawIds) {
      cachedRawIds = raw;
      cachedIdSet = parsePyxisAdminUserIds(raw, {
        onInvalidEntry(entry) {
          console.warn(`[pyxis-admin] ignoring invalid PYXIS_ADMIN_USER_IDS entry (must be a 24-hex Mongo ObjectId): ${entry.slice(0, 64)}`);
        },
      });
    }
    return cachedIdSet;
  }

  function checkIsPyxisAdmin(req) {
    return isAuthorizedPyxisAdmin({
      reqUser: req.user,
      dbUser: req.dbUser,
      adminUserIds: resolveAdminUserIds(),
      demoMode,
      demoUsername: getDemoUsername(),
    });
  }

  function requirePyxisAdmin(req, res, next) {
    if (!checkIsPyxisAdmin(req)) {
      return res.status(403).json({
        error: 'Pyxis staff access required',
        code: 'PYXIS_ADMIN_REQUIRED',
      });
    }
    req.pyxisAdminUserId = req.dbUser._id.toString();
    next();
  }

  async function loadCompaniesAndCounts(companyIds) {
    const uniqueIds = Array.from(new Set(companyIds.filter((id) => typeof id === 'string' && id.trim())));
    const companyMap = new Map();
    const memberCountMap = new Map();
    if (uniqueIds.length === 0) return { companyMap, memberCountMap };

    const companies = getCompanies();
    const users = getUsers();
    const objectIds = uniqueIds.filter(isCanonicalObjectId).map((id) => new ObjectId(id));
    const companyQuery = objectIds.length > 0
      ? { $or: [{ companyId: { $in: uniqueIds } }, { _id: { $in: objectIds } }] }
      : { companyId: { $in: uniqueIds } };

    const [companyDocs, countRows] = await Promise.all([
      companies.find(companyQuery, { projection: STAFF_COMPANY_PROJECTION }).toArray(),
      users.aggregate([
        { $match: { companyId: { $in: uniqueIds } } },
        { $group: { _id: '$companyId', count: { $sum: 1 } } },
      ]).toArray(),
    ]);

    for (const company of companyDocs) {
      const normalizedId = company.companyId || company._id.toString();
      companyMap.set(normalizedId, company);
      companyMap.set(company._id.toString(), company);
    }
    for (const row of countRows) {
      if (row._id) memberCountMap.set(row._id, row.count);
    }
    return { companyMap, memberCountMap };
  }

  async function loadOrderSummariesForUsers(userDocs) {
    const summaryMap = new Map();
    if (userDocs.length === 0) return summaryMap;

    const usernames = Array.from(new Set(userDocs.map((u) => u.username).filter(Boolean)));
    const userIds = Array.from(new Set(userDocs.map((u) => u._id.toString())));
    const orders = getOrders();
    const grouped = await orders.aggregate([
      {
        $match: {
          $or: [
            { username: { $in: usernames } },
            { userId: { $in: userIds } },
          ],
        },
      },
      {
        $group: {
          _id: {
            username: '$username',
            companyId: '$companyId',
            userId: '$userId',
          },
          totalOrders: { $sum: 1 },
          paidOrders: {
            $sum: { $cond: [{ $eq: ['$status', 'paid'] }, 1, 0] },
          },
          latestOrderAt: { $max: '$createdAt' },
        },
      },
    ]).toArray();

    for (const user of userDocs) {
      const uid = user._id.toString();
      const cid = String(user.companyId || '');
      const summary = emptyOrderSummary();
      for (const bucket of grouped) {
        const key = bucket._id || {};
        const matchesUserId = key.userId && key.userId === uid;
        const matchesUsernameCompany = !key.userId && key.username === user.username && (String(key.companyId || '') === cid || String(key.companyId || '') === '');
        if (!matchesUserId && !matchesUsernameCompany) continue;
        summary.totalOrders += bucket.totalOrders || 0;
        summary.paidOrders += bucket.paidOrders || 0;
        if (bucket.latestOrderAt && (!summary.latestOrderAt || new Date(bucket.latestOrderAt) > new Date(summary.latestOrderAt))) {
          summary.latestOrderAt = bucket.latestOrderAt;
        }
      }
      summaryMap.set(uid, summary);
    }
    return summaryMap;
  }

  async function loadAccountOrderSummary(user) {
    const orders = getOrders();
    const rows = await orders.aggregate([
      { $match: buildAccountOrdersFilter(user) },
      {
        $group: {
          _id: { status: '$status', currency: '$currency' },
          count: { $sum: 1 },
          totalCents: { $sum: '$totalCents' },
          latestOrderAt: { $max: '$createdAt' },
        },
      },
    ]).toArray();

    const summary = emptyOrderSummary({ includeCurrencyTotals: true });
    for (const row of rows) {
      summary.totalOrders += row.count || 0;
      if (row._id?.status === 'paid') {
        summary.paidOrders += row.count || 0;
        const currency = typeof row._id.currency === 'string' ? row._id.currency : 'usd';
        summary.paidTotalsByCurrency[currency] = (summary.paidTotalsByCurrency[currency] || 0) + (row.totalCents || 0);
      }
      if (row.latestOrderAt && (!summary.latestOrderAt || new Date(row.latestOrderAt) > new Date(summary.latestOrderAt))) {
        summary.latestOrderAt = row.latestOrderAt;
      }
    }
    return summary;
  }

  async function resolveOrderAccountSummaries(orderDocs) {
    const summaryByOrderId = new Map();
    if (orderDocs.length === 0) return summaryByOrderId;

    const usernames = Array.from(new Set(orderDocs.map((o) => o.username).filter(Boolean)));
    const objectIds = Array.from(new Set(orderDocs.map((o) => o.userId).filter(isCanonicalObjectId))).map((id) => new ObjectId(id));
    const userFilterClauses = [];
    if (usernames.length > 0) userFilterClauses.push({ username: { $in: usernames } });
    if (objectIds.length > 0) userFilterClauses.push({ _id: { $in: objectIds } });

    const userDocs = userFilterClauses.length > 0
      ? await getUsers().find({ $or: userFilterClauses }, { projection: STAFF_USER_PROJECTION }).toArray()
      : [];

    const { companyMap } = await loadCompaniesAndCounts(
      [...userDocs.map((u) => u.companyId), ...orderDocs.map((o) => o.companyId)],
    );

    const byId = new Map(userDocs.map((u) => [u._id.toString(), u]));
    const byUsername = new Map(userDocs.map((u) => [u.username, u]));

    for (const order of orderDocs) {
      // Same rule as buildAccountOrdersFilter: never show one customer's order
      // under another account that now has the same username.
      const namesake = byUsername.get(order.username);
      const sameCompany = !order.companyId || order.companyId === namesake?.companyId;
      const matchedUser = (order.userId ? byId.get(String(order.userId)) : sameCompany && namesake) || null;
      const cid = matchedUser?.companyId || order.companyId || null;
      const company = cid ? companyMap.get(cid) || null : null;
      summaryByOrderId.set(String(order._id), {
        userId: matchedUser ? matchedUser._id.toString() : null,
        username: matchedUser?.username || order.username || null,
        email: matchedUser?.email || null,
        companyId: cid,
        companyName: company?.name || matchedUser?.companyName || null,
        active: matchedUser ? matchedUser.active !== false : null,
      });
    }
    return summaryByOrderId;
  }

  async function recordStaffAudit(req, entry) {
    try {
      const collection = getStaffAuditLogs();
      const doc = {
        scope: 'pyxis_admin',
        action: entry.action,
        ...(entry.orderId && { orderId: entry.orderId }),
        status: entry.status,
        code: entry.code || null,
        actorUserId: req.dbUser._id.toString(),
        actorUsername: req.dbUser.username,
        targetUserId: entry.targetUserId,
        targetUsername: entry.targetUsername || null,
        targetCompanyId: entry.targetCompanyId || null,
        previousActive: entry.previousActive,
        nextActive: entry.nextActive,
        changed: entry.changed === true,
        reason: entry.reason || null,
        ipAddress: getClientIp(req),
        userAgent: typeof req.headers?.['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 256) : null,
        timestamp: entry.timestamp || new Date(),
      };
      await collection.insertOne(doc);
      return serializeStaffAuditEntry(doc);
    } catch (error) {
      console.error('[pyxis-admin] failed to record staff audit log:', error.message);
      return null;
    }
  }

  // Available to any active authenticated user; fails closed to false.
  router.get('/status', ...middleware, readRateLimit, (req, res) => {
    res.json({ isPyxisAdmin: checkIsPyxisAdmin(req) });
  });

  // Bounded, searchable, paginated global account list for Pyxis staff.
  router.get('/accounts', ...middleware, requirePyxisAdmin, readRateLimit, async (req, res) => {
    try {
      const parsed = parseAccountsListQuery(req.query);
      if (parsed.error) {
        return res.status(400).json({ error: parsed.error, code: 'INVALID_QUERY' });
      }

      const users = getUsers();
      const companies = getCompanies();
      const conditions = [];

      if (parsed.active === 'true') conditions.push({ active: { $ne: false } });
      else if (parsed.active === 'false') conditions.push({ active: false });

      if (parsed.accountType === 'customer') {
        conditions.push({ $or: [{ isolatedTenant: true }, { accountType: 'customer' }] });
      } else if (parsed.accountType === 'legacy') {
        conditions.push({ isolatedTenant: { $ne: true }, accountType: { $ne: 'customer' } });
      }

      if (parsed.q) {
        const regex = { $regex: escapeRegexLiteral(parsed.q), $options: 'i' };
        const matchedCompanies = await companies.find(
          { $or: [{ name: regex }, { companyId: regex }] },
          { projection: { _id: 1, companyId: 1 } },
        ).limit(200).toArray();
        const matchedCompanyIds = Array.from(new Set(
          matchedCompanies.flatMap((c) => [c.companyId, c._id.toString()].filter(Boolean)),
        ));
        const searchClauses = [
          { username: regex },
          { email: regex },
          { companyName: regex },
          { contactName: regex },
          { fullName: regex },
          { companyId: regex },
        ];
        if (matchedCompanyIds.length > 0) {
          searchClauses.push({ companyId: { $in: matchedCompanyIds } });
        }
        if (isCanonicalObjectId(parsed.q)) {
          searchClauses.push({ _id: new ObjectId(parsed.q) });
        }
        conditions.push({ $or: searchClauses });
      }

      const filter = conditions.length === 0 ? {} : (conditions.length === 1 ? conditions[0] : { $and: conditions });
      const skip = (parsed.page - 1) * parsed.pageSize;

      const [total, userDocs] = await Promise.all([
        users.countDocuments(filter),
        users.find(filter, { projection: STAFF_USER_PROJECTION })
          .sort(parsed.sortSpec)
          .skip(skip)
          .limit(parsed.pageSize)
          .toArray(),
      ]);

      const [{ companyMap, memberCountMap }, orderSummaries] = await Promise.all([
        loadCompaniesAndCounts(userDocs.map((u) => u.companyId)),
        loadOrderSummariesForUsers(userDocs),
      ]);

      const adminUserIds = resolveAdminUserIds();
      const demoUsername = getDemoUsername();
      const accounts = userDocs.map((user) => {
        const company = user.companyId ? companyMap.get(user.companyId) || null : null;
        const memberCount = user.companyId ? (memberCountMap.get(user.companyId) ?? null) : null;
        return serializeStaffAccount({
          user,
          company,
          memberCount,
          orderSummary: orderSummaries.get(user._id.toString()) || emptyOrderSummary(),
          actorUserId: req.pyxisAdminUserId,
          adminUserIds,
          demoUsername,
        });
      });

      res.json({
        accounts,
        pagination: buildPaginationMeta({ page: parsed.page, pageSize: parsed.pageSize, total }),
        filters: {
          q: parsed.q,
          active: parsed.active,
          accountType: parsed.accountType,
          sort: parsed.sort,
        },
      });
    } catch (error) {
      console.error('[pyxis-admin] accounts list failed:', error.message);
      res.status(500).json({ error: 'Unable to load accounts.' });
    }
  });

  // Account detail including company info, contact, credits, bounded orders & recent status audit.
  router.get('/accounts/:userId', ...middleware, requirePyxisAdmin, readRateLimit, async (req, res) => {
    try {
      const rawUserId = typeof req.params.userId === 'string' ? req.params.userId.trim() : '';
      if (!isCanonicalObjectId(rawUserId)) {
        return res.status(400).json({ error: 'Invalid user ID', code: 'INVALID_USER_ID' });
      }

      const ordersQuery = parseOrdersListQuery({
        page: req.query.ordersPage,
        pageSize: req.query.ordersPageSize,
        status: req.query.orderStatus,
      }, { defaultPageSize: PYXIS_ADMIN_DEFAULT_ORDERS_PAGE_SIZE });
      if (ordersQuery.error) {
        return res.status(400).json({ error: ordersQuery.error, code: 'INVALID_QUERY' });
      }

      const targetObjectId = new ObjectId(rawUserId);
      const user = await getUsers().findOne({ _id: targetObjectId }, { projection: profileProjection });
      if (!user) {
        return res.status(404).json({ error: 'Account not found', code: 'ACCOUNT_NOT_FOUND' });
      }

      const orderFilterConditions = [buildAccountOrdersFilter(user)];
      const accountOrderStatus = orderStatusCondition(ordersQuery.status);
      if (accountOrderStatus) orderFilterConditions.push(accountOrderStatus);
      const orderFilter = orderFilterConditions.length === 1
        ? orderFilterConditions[0]
        : { $and: orderFilterConditions };
      const orderSkip = (ordersQuery.page - 1) * ordersQuery.pageSize;

      const [{ companyMap, memberCountMap }, orderSummary, totalOrders, orderDocs, auditDocs] = await Promise.all([
        loadCompaniesAndCounts(user.companyId ? [user.companyId] : []),
        loadAccountOrderSummary(user),
        getOrders().countDocuments(orderFilter),
        getOrders().find(orderFilter, { projection: STAFF_ORDER_PROJECTION })
          .sort({ createdAt: -1, _id: -1 })
          .skip(orderSkip)
          .limit(ordersQuery.pageSize)
          .toArray(),
        getStaffAuditLogs().find({
          targetUserId: user._id.toString(),
          action: { $in: ['pyxis_admin.account.activate', 'pyxis_admin.account.deactivate'] },
        })
          .sort({ timestamp: -1, _id: -1 })
          .limit(10)
          .toArray(),
      ]);

      const company = user.companyId ? companyMap.get(user.companyId) || null : null;
      const memberCount = user.companyId ? (memberCountMap.get(user.companyId) ?? null) : null;
      const account = serializeStaffAccount({
        user,
        company,
        memberCount,
        actorUserId: req.pyxisAdminUserId,
        adminUserIds: resolveAdminUserIds(),
        demoUsername: getDemoUsername(),
      });

      res.set('Cache-Control', 'private, no-store');
      res.json({
        account,
        orderAddresses: serializeOrderAddresses(user.orderAddresses),
        profileVersion: profileVersion(user),
        orderSummary,
        orders: orderDocs.map((order) => serializeStaffOrder(order)),
        ordersPagination: buildPaginationMeta({
          page: ordersQuery.page,
          pageSize: ordersQuery.pageSize,
          total: totalOrders,
        }),
        recentStatusAudit: auditDocs.map(serializeStaffAuditEntry),
      });
    } catch (error) {
      console.error('[pyxis-admin] account detail failed:', error.message);
      res.status(500).json({ error: 'Unable to load account details.' });
    }
  });

  function editableCustomer(req, res, user) {
    const guard = evaluateManualOrderTarget({
      actorUserId: req.pyxisAdminUserId, targetUser: user,
      adminUserIds: resolveAdminUserIds(), demoUsername: getDemoUsername(),
    });
    if (!guard.allowed) res.status(guard.status).json({ error: guard.error, code: guard.code });
    return guard.allowed;
  }

  function auditEdit(req, user, action, orderId) {
    return recordStaffAudit(req, {
      action, orderId, status: 'success', changed: true, targetUserId: String(user._id),
      targetUsername: user.username, targetCompanyId: user.companyId,
    });
  }

  router.patch('/accounts/:userId/profile', ...middleware, requirePyxisAdmin, writeRateLimit, async (req, res) => {
    const { userId } = req.params;
    const body = req.body || {};
    if (!isCanonicalObjectId(userId) ||
        !['profileVersion', 'contactName', 'phone', 'billing', 'shipping'].every(key => Object.hasOwn(body, key))) {
      return res.status(400).json({ error: 'Expected a customer ID and complete contact form.' });
    }
    const name = validateOptionalText(body.contactName, 'Contact name', CONTACT_NAME_MAX_LENGTH);
    const phone = validateOptionalText(body.phone, 'Phone', PHONE_MAX_LENGTH);
    if (name.error || phone.error) return res.status(400).json({ error: name.error || phone.error });
    let defaults;
    try { defaults = validateAddressDefaults(body); }
    catch (error) { return res.status(400).json({ error: error.message }); }
    try {
      const users = getUsers();
      const user = await users.findOne({ _id: new ObjectId(userId) }, { projection: profileProjection });
      if (!editableCustomer(req, res, user)) return;
      if (body.profileVersion !== profileVersion(user)) return conflict(res);
      const now = new Date();
      // Match the fields read above as well as the browser version to guard concurrent saves.
      const result = await users.updateOne({
        _id: user._id, active: { $ne: false }, contactName: user.contactName ?? null,
        phone: user.phone ?? null, fullName: user.fullName ?? null, orderAddresses: user.orderAddresses ?? null,
      }, { $set: {
        contactName: name.value || '', phone: phone.value,
        orderAddresses: { ...defaults, updatedAt: now }, updatedAt: now,
      } });
      if (!result.matchedCount) return conflict(res);
      await auditEdit(req, user, 'pyxis_admin.account.profile');
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to update customer details.' });
    }
  });

  router.patch('/orders/:orderId/addresses', ...middleware, requirePyxisAdmin, writeRateLimit, async (req, res) => {
    const { orderId } = req.params;
    if (!COMPOUND_ORDER_ID.test(orderId)) return res.status(400).json({ error: 'Invalid order ID.' });
    let contacts;
    try { contacts = manualOrderContacts(validateOrderAddresses(req.body || {})); }
    catch (error) { return res.status(400).json({ error: error.message }); }
    try {
      const orders = getOrders();
      const saved = await orders.findOne({ _id: orderId }, { projection: STAFF_ORDER_PROJECTION });
      if (!saved) return res.status(404).json({ error: 'Order not found.' });
      if (saved.status !== 'paid' && !(saved.status === 'submitted' && saved.orderMethod === 'manual')) {
        return res.status(409).json({ error: 'Only submitted manual orders and paid orders can be edited.' });
      }
      if (!saved.username || (saved.userId && !isCanonicalObjectId(saved.userId))) {
        return res.status(409).json({ error: 'Order ownership cannot be verified.' });
      }
      // Orders from before companyId was backfilled carry none.
      const owner = { username: saved.username, ...(saved.companyId && { companyId: saved.companyId }) };
      if (saved.userId) owner._id = new ObjectId(saved.userId);
      const user = await getUsers().findOne(owner, { projection: STAFF_USER_PROJECTION });
      if (!editableCustomer(req, res, user)) return;
      if (req.body.addressVersion !== contactVersion(orderId, saved.customer, saved.shipping)) return conflict(res);
      const updated = await orders.findOneAndUpdate({
        _id: orderId, status: saved.status, customer: saved.customer ?? null, shipping: saved.shipping ?? null,
        username: saved.username, companyId: saved.companyId ?? null, userId: saved.userId ?? null,
      }, { $set: {
        customer: { ...saved.customer, ...contacts.customer },
        shipping: { ...saved.shipping, ...contacts.shipping }, updatedAt: new Date(),
      } }, { returnDocument: 'after', projection: STAFF_ORDER_PROJECTION });
      if (!updated) return conflict(res);
      await auditEdit(req, user, 'pyxis_admin.order.addresses', orderId);
      res.json({ order: serializeStaffOrder(updated) });
    } catch {
      res.status(500).json({ error: 'Unable to update order addresses.' });
    }
  });

  // Staff-recorded manual order for a customer account (e.g. taken by email).
  // Unpriced and unpaid by design: status 'submitted', orderMethod 'manual',
  // totalCents/currency/lineTotalCents null. Never touches Stripe or credits.
  // Idempotent per (account, idempotencyKey): the order _id is derived from both.
  router.post('/accounts/:userId/orders', ...middleware, requirePyxisAdmin, writeRateLimit, async (req, res) => {
    try {
      const rawUserId = typeof req.params.userId === 'string' ? req.params.userId.trim() : '';
      if (!isCanonicalObjectId(rawUserId)) {
        return res.status(400).json({ error: 'Invalid user ID', code: 'INVALID_USER_ID' });
      }
      let parsed;
      try {
        parsed = parseStaffManualOrderBody(req.body, { validateOrderAddresses: validateAddresses });
      } catch (error) {
        if (error instanceof StaffManualOrderError) {
          return res.status(error.status).json({ error: error.message, code: error.code });
        }
        throw error;
      }

      const targetUser = await getUsers().findOne(
        { _id: new ObjectId(rawUserId) },
        { projection: STAFF_USER_PROJECTION },
      );
      const guard = evaluateManualOrderTarget({
        actorUserId: req.pyxisAdminUserId,
        targetUser,
        adminUserIds: resolveAdminUserIds(),
        demoUsername: getDemoUsername(),
      });
      if (!guard.allowed) {
        return res.status(guard.status).json({ error: guard.error, code: guard.code });
      }

      const owner = { username: String(targetUser.username), companyId: String(targetUser.companyId || '') };
      const orderId = compoundOrderId(owner, `staff-manual:${parsed.idempotencyKey}`);
      const requestHash = staffManualOrderRequestHash(parsed);
      const contacts = toManualContacts(parsed.normalized);
      // Nested { name, address:{line1,line2,city,state,postal_code,country} } for both.
      const customer = contacts?.customer || contacts?.billing;
      const shipping = contacts?.shipping;
      if (!customer || !shipping) throw new Error('manualOrderContacts returned no billing/shipping contacts');
      const now = new Date();
      const doc = {
        _id: orderId,
        username: owner.username,
        companyId: owner.companyId,
        userId: targetUser._id.toString(),
        status: 'submitted',
        orderMethod: 'manual',
        fulfillmentStatus: 'pending',
        currency: null,
        totalCents: null,
        items: parsed.items.map((item, index) => ({
          key: `manual-${index + 1}`,
          source: 'manual',
          code: item.code,
          amountMg: item.amountMg,
          quantity: item.quantity,
          unitAmountCents: null,
          lineTotalCents: null,
        })),
        customer,
        shipping,
        createdByStaffUserId: req.pyxisAdminUserId,
        staffRequestHash: requestHash,
        createdAt: now,
        updatedAt: now,
      };

      const orders = getOrders();
      try {
        await orders.insertOne(doc);
      } catch (error) {
        if (error?.code !== 11000) throw error;
        const existing = await orders.findOne({ _id: orderId }, { projection: { ...STAFF_ORDER_PROJECTION, staffRequestHash: 1 } });
        if (!existing || existing.staffRequestHash !== requestHash) {
          return res.status(409).json({
            error: 'This idempotency key was already used for a different order.',
            code: 'IDEMPOTENCY_CONFLICT',
          });
        }
        return res.status(200).json({ order: serializeStaffOrder(existing), idempotent: true });
      }
      res.status(201).json({ order: serializeStaffOrder(doc), idempotent: false });
    } catch (error) {
      console.error('[pyxis-admin] manual order failed:', error.message);
      res.status(500).json({ error: 'Unable to record the order.' });
    }
  });

  // Audited user-level activate/deactivate. Never deletes users, never issues
  // impersonation tokens, and never disables a shared company record.
  router.patch('/accounts/:userId/status', ...middleware, requirePyxisAdmin, writeRateLimit, async (req, res) => {
    try {
      const rawUserId = typeof req.params.userId === 'string' ? req.params.userId.trim() : '';
      if (!isCanonicalObjectId(rawUserId)) {
        return res.status(400).json({ error: 'Invalid user ID', code: 'INVALID_USER_ID' });
      }

      const parsedBody = parseStatusUpdateBody(req.body);
      if (parsedBody.error) {
        return res.status(400).json({ error: parsedBody.error, code: 'INVALID_STATUS_UPDATE' });
      }

      const targetObjectId = new ObjectId(rawUserId);
      const users = getUsers();
      const targetUser = await users.findOne({ _id: targetObjectId }, { projection: STAFF_USER_PROJECTION });
      if (!targetUser) {
        return res.status(404).json({ error: 'Account not found', code: 'ACCOUNT_NOT_FOUND' });
      }

      const adminUserIds = resolveAdminUserIds();
      const demoUsername = getDemoUsername();
      const action = parsedBody.active ? 'pyxis_admin.account.activate' : 'pyxis_admin.account.deactivate';
      const previousActive = targetUser.active !== false;

      const guard = evaluateAccountStatusTarget({
        actorUserId: req.pyxisAdminUserId,
        targetUser,
        adminUserIds,
        demoUsername,
      });
      if (!guard.allowed) {
        await recordStaffAudit(req, {
          action,
          status: 'failure',
          code: guard.code,
          targetUserId: targetUser._id.toString(),
          targetUsername: targetUser.username,
          targetCompanyId: targetUser.companyId || null,
          previousActive,
          nextActive: parsedBody.active,
          changed: false,
          reason: parsedBody.reason,
        });
        return res.status(guard.status).json({ error: guard.error, code: guard.code });
      }

      const now = new Date();
      const changed = previousActive !== parsedBody.active;
      if (changed) {
        await users.updateOne(
          { _id: targetUser._id },
          { $set: { active: parsedBody.active, updatedAt: now } },
        );
      }

      const updatedUser = {
        ...targetUser,
        active: parsedBody.active,
        updatedAt: changed ? now : targetUser.updatedAt,
      };
      const [{ companyMap, memberCountMap }, audit] = await Promise.all([
        loadCompaniesAndCounts(updatedUser.companyId ? [updatedUser.companyId] : []),
        recordStaffAudit(req, {
          action,
          status: 'success',
          targetUserId: updatedUser._id.toString(),
          targetUsername: updatedUser.username,
          targetCompanyId: updatedUser.companyId || null,
          previousActive,
          nextActive: parsedBody.active,
          changed,
          reason: parsedBody.reason,
          timestamp: now,
        }),
      ]);

      const company = updatedUser.companyId ? companyMap.get(updatedUser.companyId) || null : null;
      const memberCount = updatedUser.companyId ? (memberCountMap.get(updatedUser.companyId) ?? null) : null;

      res.json({
        message: parsedBody.active ? 'Account activated' : 'Account deactivated',
        account: serializeStaffAccount({
          user: updatedUser,
          company,
          memberCount,
          actorUserId: req.pyxisAdminUserId,
          adminUserIds,
          demoUsername,
        }),
        audit,
      });
    } catch (error) {
      console.error('[pyxis-admin] account status update failed:', error.message);
      res.status(500).json({ error: 'Unable to update account status.' });
    }
  });

  // Bounded, searchable, paginated global compound orders visibility for Pyxis staff.
  router.get('/orders', ...middleware, requirePyxisAdmin, readRateLimit, async (req, res) => {
    try {
      const parsed = parseOrdersListQuery(req.query);
      if (parsed.error) {
        return res.status(400).json({ error: parsed.error, code: 'INVALID_QUERY' });
      }

      const conditions = [];
      if (parsed.userId) {
        const targetUser = await getUsers().findOne(
          { _id: new ObjectId(parsed.userId) },
          { projection: { _id: 1, username: 1, companyId: 1 } },
        );
        if (!targetUser) {
          return res.json({
            orders: [],
            pagination: buildPaginationMeta({ page: parsed.page, pageSize: parsed.pageSize, total: 0 }),
            filters: {
              q: parsed.q,
              userId: parsed.userId,
              status: parsed.status,
              fulfillmentStatus: parsed.fulfillmentStatus,
              currency: parsed.currency,
            },
          });
        }
        conditions.push(buildAccountOrdersFilter(targetUser));
      }

      const statusCondition = orderStatusCondition(parsed.status);
      if (statusCondition) conditions.push(statusCondition);
      if (parsed.fulfillmentStatus === 'pending') {
        conditions.push({
          $or: [
            { fulfillmentStatus: 'pending' },
            { fulfillmentStatus: { $exists: false } },
            { fulfillmentStatus: null },
          ],
        });
      } else if (parsed.fulfillmentStatus !== 'all') {
        conditions.push({ fulfillmentStatus: parsed.fulfillmentStatus });
      }
      if (parsed.currency !== 'all') conditions.push({ currency: parsed.currency });

      if (parsed.q) {
        const regex = { $regex: escapeRegexLiteral(parsed.q), $options: 'i' };
        conditions.push({
          $or: [
            { _id: regex },
            { username: regex },
            { companyId: regex },
            { 'items.code': regex },
            { 'customer.name': regex },
            { 'customer.email': regex },
            { 'shipping.name': regex },
          ],
        });
      }

      const filter = conditions.length === 0 ? {} : (conditions.length === 1 ? conditions[0] : { $and: conditions });
      const skip = (parsed.page - 1) * parsed.pageSize;
      const orders = getOrders();

      const [total, orderDocs] = await Promise.all([
        orders.countDocuments(filter),
        orders.find(filter, { projection: STAFF_ORDER_PROJECTION })
          .sort({ createdAt: -1, _id: -1 })
          .skip(skip)
          .limit(parsed.pageSize)
          .toArray(),
      ]);

      const accountMap = await resolveOrderAccountSummaries(orderDocs);
      res.json({
        orders: orderDocs.map((order) => serializeStaffOrder(order, accountMap.get(String(order._id)) || null)),
        pagination: buildPaginationMeta({ page: parsed.page, pageSize: parsed.pageSize, total }),
        filters: {
          q: parsed.q,
          userId: parsed.userId || null,
          status: parsed.status,
          fulfillmentStatus: parsed.fulfillmentStatus,
          currency: parsed.currency,
        },
      });
    } catch (error) {
      console.error('[pyxis-admin] orders list failed:', error.message);
      res.status(500).json({ error: 'Unable to load compound orders.' });
    }
  });

  router.patch('/orders/:orderId/fulfillment', ...middleware, requirePyxisAdmin, writeRateLimit, async (req, res) => {
    const { orderId } = req.params;
    const fulfillmentStatus = req.body?.fulfillmentStatus;
    if (!COMPOUND_ORDER_ID.test(orderId) || !['completed', 'pending'].includes(fulfillmentStatus)) {
      return res.status(400).json({ error: 'Expected an order ID and a pending or completed status.' });
    }
    try {
      const now = new Date();
      const orders = getOrders();
      const order = await orders.findOneAndUpdate(
        { _id: orderId, status: 'paid', fulfillmentStatus: { $ne: 'cancelled' } },
        { $set: {
          fulfillmentStatus,
          fulfillmentUpdatedBy: req.pyxisAdminUserId,
          fulfillmentUpdatedAt: now,
          updatedAt: now,
        } },
        { returnDocument: 'after', projection: STAFF_ORDER_PROJECTION },
      );
      if (!order) {
        const exists = await orders.findOne({ _id: orderId }, { projection: { _id: 1 } });
        if (!exists) return res.status(404).json({ error: 'Order not found.' });
        return res.status(409).json({ error: 'Only paid, non-cancelled orders can be updated.' });
      }
      res.json({ order: serializeStaffOrder(order) });
    } catch (error) {
      console.error('[pyxis-admin] fulfillment update failed:', error.message);
      res.status(500).json({ error: 'Unable to update order fulfillment.' });
    }
  });

  // Single compound order detail for Pyxis staff.
  router.get('/orders/:orderId', ...middleware, requirePyxisAdmin, readRateLimit, async (req, res) => {
    try {
      const orderId = typeof req.params.orderId === 'string' ? req.params.orderId.trim() : '';
      if (!COMPOUND_ORDER_ID.test(orderId)) {
        return res.status(400).json({ error: 'Invalid order ID', code: 'INVALID_ORDER_ID' });
      }
      const order = await getOrders().findOne({ _id: orderId }, { projection: STAFF_ORDER_PROJECTION });
      if (!order) {
        return res.status(404).json({ error: 'Order not found', code: 'ORDER_NOT_FOUND' });
      }
      const accountMap = await resolveOrderAccountSummaries([order]);
      res.json({
        order: serializeStaffOrder(order, accountMap.get(String(order._id)) || null),
      });
    } catch (error) {
      console.error('[pyxis-admin] order detail failed:', error.message);
      res.status(500).json({ error: 'Unable to load compound order.' });
    }
  });

  return router;
}
