// Regression tests for:
//   1. Isolated public customer signup (no org reuse, no owner/team powers, race-safe, no dangling docs)
//   2. Legacy company compatibility and invite/reset/admin pathway guards
//   3. Server-authorized Pyxis staff API (/api/pyxis-admin/*) via immutable PYXIS_ADMIN_USER_IDS
//   4. Bounded searchable accounts & compound order visibility, strict response privacy, customer order isolation
//   5. Audited activate/deactivate with self/staff/demo protection and shared-company safety
//
// Run: SERVER_RUNTIME=bun bun server/test/isolated-signup-and-pyxis-admin.test.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

import {
  buildIsolatedCustomerRecords,
  passwordVersionTag,
  validatePublicSignupBody,
} from '../utils/customerSignup.js';
import { resolveSoleCompanyId } from '../utils/ensureUserTenant.js';
import {
  evaluateAccountStatusTarget,
  isAuthorizedPyxisAdmin,
  parseAccountsListQuery,
  parseOrdersListQuery,
  parsePyxisAdminUserIds,
  serializeStaffAccount,
  serializeStaffOrder,
} from '../utils/pyxisAdmin.js';
import { compoundOrderId } from '../utils/compoundShopOrders.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.resolve(__dirname, '..');
const BUN_PATH = process.env.BUN_PATH || `${process.env.HOME}/.bun/bin/bun`;
const serverRuntime = process.env.SERVER_RUNTIME || 'bun';
const runtimeBin = serverRuntime === 'bun' ? BUN_PATH : process.execPath;

const JWT_SECRET = 'isolated_signup_pyxis_admin_test_jwt_secret_32chars';
const PASSWORD = 'ValidPass1!';
const PASSWORD_POLICY = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]).{8,}$/;

const BASE_PORT = 36200 + (process.pid % 500);
let passed = 0;
let failed = 0;

function check(label, condition, extra = '') {
  if (condition) {
    console.log(`  PASS ${label}`);
    passed += 1;
  } else {
    console.error(`  FAIL ${label}${extra ? ` — ${extra}` : ''}`);
    failed += 1;
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth(baseUrl, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return true;
    } catch {
      // Server still booting
    }
    await delay(200);
  }
  return false;
}

function spawnServer({ port, uri, extraEnv = {} }) {
  let log = '';
  const child = spawn(runtimeBin, ['index.js'], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      BIND_HOST: '127.0.0.1',
      MONGODB_URI: uri,
      JWT_SECRET,
      STRIPE_SECRET_KEY: 'sk_test_dummy_key_never_calls_api',
      STRIPE_WEBHOOK_SECRET: '',
      FRONTEND_DIST: '',
      BASE_URL: `http://127.0.0.1:${port}`,
      FRONTEND_URL: `http://127.0.0.1:${port}`,
      PYXIS_DEMO_MODE: 'false',
      PYXIS_STAGING_MODE: 'false',
      ALLOW_PUBLIC_SIGNUP: '',
      PYXIS_ADMIN_USER_IDS: '',
      DEMO_USERNAME: '',
      NODE_ENV: 'test',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { log += d.toString(); });
  child.stderr.on('data', (d) => { log += d.toString(); });
  return { child, baseUrl: `http://127.0.0.1:${port}`, getLog: () => log };
}

async function stopServer(server) {
  if (!server?.child || server.child.exitCode !== null) return;
  server.child.kill('SIGTERM');
  await Promise.race([once(server.child, 'exit'), delay(3000)]);
  if (server.child.exitCode === null) {
    server.child.kill('SIGKILL');
    await Promise.race([once(server.child, 'exit'), delay(1000)]);
  }
}

async function api(baseUrl, pathname, { method = 'GET', token, body, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  if (body !== undefined) reqHeaders['Content-Type'] = 'application/json';
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: reqHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  return { status: response.status, body: json, text };
}

async function runUnitChecks() {
  console.log('\n1. Unit checks (validation, allowlist fail-closed, serializers):');

  const invalidEntries = [];
  const validIdA = new ObjectId().toHexString();
  const validIdB = new ObjectId().toHexString().toUpperCase();
  const parsed = parsePyxisAdminUserIds(
    ` ${validIdA}, admin@pyxis.test, *, legacyowner, ${validIdB}, 12345 `,
    { onInvalidEntry: (e) => invalidEntries.push(e) },
  );
  check('allowlist keeps only canonical 24-hex ObjectIds', parsed.size === 2 && parsed.has(validIdA) && parsed.has(validIdB.toLowerCase()));
  check('allowlist rejects emails, wildcards, usernames, and short strings', invalidEntries.length === 4);
  check('empty/unset PYXIS_ADMIN_USER_IDS fails closed', parsePyxisAdminUserIds('').size === 0 && parsePyxisAdminUserIds(undefined).size === 0);

  const dbStaff = { _id: new ObjectId(validIdA), username: 'staff1', email: 'staff1@pyxis.test', role: 'member', active: true, verified: true };
  check('authorized staff succeeds with exact Mongo _id match', isAuthorizedPyxisAdmin({
    reqUser: { username: 'staff1', userId: validIdA, role: 'member' },
    dbUser: dbStaff,
    adminUserIds: parsed,
  }));
  check('demoMode always fails closed', !isAuthorizedPyxisAdmin({
    reqUser: { username: 'staff1', userId: validIdA },
    dbUser: dbStaff,
    adminUserIds: parsed,
    demoMode: true,
  }));
  check('demo JWT always fails closed', !isAuthorizedPyxisAdmin({
    reqUser: { username: 'staff1', userId: validIdA, demo: true },
    dbUser: dbStaff,
    adminUserIds: parsed,
  }));
  check('configured DEMO_USERNAME always fails closed even if _id is in allowlist', !isAuthorizedPyxisAdmin({
    reqUser: { username: 'staff1', userId: validIdA },
    dbUser: dbStaff,
    adminUserIds: parsed,
    demoUsername: 'staff1',
  }));
  check('inactive user fails closed', !isAuthorizedPyxisAdmin({
    reqUser: { username: 'staff1', userId: validIdA },
    dbUser: { ...dbStaff, active: false },
    adminUserIds: parsed,
  }));
  check('mismatched JWT userId fails closed', !isAuthorizedPyxisAdmin({
    reqUser: { username: 'staff1', userId: validIdB.toLowerCase() },
    dbUser: dbStaff,
    adminUserIds: parsed,
  }));
  check('company owner outside allowlist fails closed', !isAuthorizedPyxisAdmin({
    reqUser: { username: 'orgowner', userId: new ObjectId().toHexString(), role: 'owner', isPyxisAdmin: true },
    dbUser: { _id: new ObjectId(), username: 'orgowner', role: 'owner', active: true, verified: true },
    adminUserIds: parsed,
  }));

  check('self-status toggle is blocked', evaluateAccountStatusTarget({
    actorUserId: validIdA,
    targetUser: dbStaff,
    adminUserIds: parsed,
  }).code === 'PYXIS_ADMIN_SELF_PROTECTED');
  check('other staff status toggle is blocked', evaluateAccountStatusTarget({
    actorUserId: validIdA,
    targetUser: { _id: new ObjectId(validIdB.toLowerCase()), username: 'staff2' },
    adminUserIds: parsed,
  }).code === 'PYXIS_ADMIN_STAFF_PROTECTED');
  check('demo account status toggle is blocked', evaluateAccountStatusTarget({
    actorUserId: validIdA,
    targetUser: { _id: new ObjectId(), username: 'Demo_Tester' },
    adminUserIds: parsed,
    demoUsername: 'demo_tester',
  }).code === 'PYXIS_ADMIN_DEMO_PROTECTED');

  check('signup validation rejects @ in username', Boolean(validatePublicSignupBody({
    username: 'bad@user', email: 'ok@lab.test', password: PASSWORD, organization: 'Acme Lab',
  }, PASSWORD_POLICY).error));
  check('signup validation rejects overlong password', Boolean(validatePublicSignupBody({
    username: 'okuser', email: 'ok@lab.test', password: `${PASSWORD}${'a'.repeat(130)}`, organization: 'Acme Lab',
  }, PASSWORD_POLICY).error));
  check('signup validation rejects invalid email', Boolean(validatePublicSignupBody({
    username: 'okuser', email: 'not-an-email', password: PASSWORD, organization: 'Acme Lab',
  }, PASSWORD_POLICY).error));
  const goodSignup = validatePublicSignupBody({
    username: '  Lab_User.1 ', email: '  User@Lab.Test ', password: PASSWORD, organization: '  Acme   Bio  ',
    contactName: '  Dr. Jane Doe ', phone: ' +31 20 555 0100 ',
  }, PASSWORD_POLICY);
  check('signup validation trims and normalizes fields', !goodSignup.error
    && goodSignup.username === 'Lab_User.1'
    && goodSignup.usernameLower === 'lab_user.1'
    && goodSignup.email === 'user@lab.test'
    && goodSignup.organization === 'Acme Bio'
    && goodSignup.contactName === 'Dr. Jane Doe');

  const records = buildIsolatedCustomerRecords({
    username: goodSignup.username,
    usernameLower: goodSignup.usernameLower,
    email: goodSignup.email,
    emailLower: goodSignup.emailLower,
    passwordHash: 'hash',
    organization: goodSignup.organization,
    defaultUsagePolicy: { monthlySimulationCap: null, defaultSimulationTokensPerUser: 50 },
    monthKey: '2026-12',
  });
  check('isolated records create cust_ tenant and member role', records.companyId.startsWith('cust_')
    && records.companyDoc.isolatedCustomer === true
    && records.companyDoc.allowMemberInvites === false
    && records.userDoc.role === 'member'
    && records.userDoc.isolatedTenant === true);

  check('query parser bounds pageSize <= 50 and page <= 1000', Boolean(parseAccountsListQuery({ pageSize: '51' }).error)
    && Boolean(parseAccountsListQuery({ page: '1001' }).error)
    && Boolean(parseOrdersListQuery({ q: 'x'.repeat(101) }).error));

  const safeOrder = serializeStaffOrder({
    _id: 'pc_' + 'a'.repeat(64),
    status: 'paid',
    fulfillmentStatus: 'pending',
    currency: 'usd',
    totalCents: 38800,
    sessionId: 'cs_test_secret_session_id',
    checkoutUrl: 'https://checkout.stripe.com/secret',
    checkoutParams: { secret: true },
    fingerprint: 'secret_fp',
    requestFingerprint: 'secret_req_fp',
    payment_method_details: { card: { last4: '4242' } },
    items: [{ source: 'stock', code: 'LAS123', smiles: 'SECRET_SMILES', offerToken: 'secret_offer', amountMg: 1, quantity: 2, unitAmountCents: 19400, lineTotalCents: 38800 }],
    customer: { name: 'Billing Name', email: 'ap@acme.test', phone: '+1234', address: { line1: '1 Main', city: 'NY', country: 'US' }, stripeInternal: 'nope' },
    shipping: { name: 'Lab Desk', address: { line1: '2 Lab Rd', city: 'Leiden', country: 'NL' }, internal: 'nope' },
  });
  const safeOrderText = JSON.stringify(safeOrder);
  check('staff order serializer strips all payment internals, offer tokens, and SMILES',
    !safeOrderText.includes('cs_test_') && !safeOrderText.includes('checkoutUrl') && !safeOrderText.includes('checkoutParams')
    && !safeOrderText.includes('secret_fp') && !safeOrderText.includes('secret_offer') && !safeOrderText.includes('SECRET_SMILES')
    && !safeOrderText.includes('4242') && !safeOrderText.includes('stripeInternal')
    && safeOrder.billingContact.email === 'ap@acme.test' && safeOrder.shippingContact.address.country === 'NL');

  const safeAccount = serializeStaffAccount({
    user: {
      _id: new ObjectId(),
      username: 'cust1',
      email: 'cust1@acme.test',
      password: '$2a$10$secretpasswordhash',
      lastStripeSessionId: 'cs_test_plan_secret',
      companyId: 'cust_123',
      companyName: 'Acme',
      role: 'member',
      isolatedTenant: true,
      active: true,
      verified: true,
      simulationTokens: 42,
    },
    company: {
      companyId: 'cust_123',
      name: 'Acme',
      active: true,
      isolatedCustomer: true,
      ligandUpload: { contentBase64: 'U0VDUkVU' },
      ligandServiceConfig: { dockingApiUrl: 'https://internal.secret' },
    },
    memberCount: 1,
    actorUserId: validIdA,
    adminUserIds: parsed,
  });
  const safeAccountText = JSON.stringify(safeAccount);
  check('staff account serializer strips password hash, Stripe IDs, and private company configs',
    !safeAccountText.includes('secretpasswordhash') && !safeAccountText.includes('cs_test_plan_secret')
    && !safeAccountText.includes('U0VDUkVU') && !safeAccountText.includes('internal.secret')
    && safeAccount.credits === 42 && safeAccount.company.isolatedCustomer === true);
}

async function main() {
  console.log(`[isolated-signup-and-pyxis-admin] runtime: ${serverRuntime} (${runtimeBin})`);
  await runUnitChecks();

  const memory = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const dbName = 'isolated_signup_pyxis_admin_test';
  const uri = memory.getUri(dbName);
  const mongo = new MongoClient(uri);
  let serverClosed = null;
  let serverOpen = null;
  let serverDemo = null;

  try {
    await mongo.connect();
    const db = mongo.db(dbName);
    const users = db.collection('users');
    const companies = db.collection('companies');
    const orders = db.collection('compound_orders');
    const simLogs = db.collection('simulation_logs');
    const foldHistory = db.collection('folding_history');
    const staffAudits = db.collection('pyxis_admin_audit_logs');

    const passwordHash = await bcrypt.hash(PASSWORD, 10);
    const now = new Date();

    // Seed a legacy shared company ("Legacy Pharma") with owner + 2 members,
    // plus two Pyxis staff users and one configured demo user.
    const legacyCompanyId = 'company_legacy_pharma';
    await companies.insertOne({
      companyId: legacyCompanyId,
      name: 'Legacy Pharma',
      slug: 'legacy-pharma',
      active: true,
      ligandUpload: { fileName: 'secret.sdf', contentType: 'text/plain', sizeBytes: 12, contentBase64: 'U0VDUkVUX0xJR0FORA==' },
      usagePolicy: { monthlySimulationCap: null, defaultSimulationTokensPerUser: 12 },
      createdAt: now,
      updatedAt: now,
    });

    const staffCompanyId = 'company_pyxis_staff';
    await companies.insertOne({
      companyId: staffCompanyId,
      name: 'Pyxis Internal',
      slug: 'pyxis-internal',
      active: true,
      usagePolicy: { monthlySimulationCap: null, defaultSimulationTokensPerUser: 50 },
      createdAt: now,
      updatedAt: now,
    });

    const legacyOwnerId = new ObjectId();
    const legacyAdminId = new ObjectId();
    const legacyMember1Id = new ObjectId();
    const legacyMember2Id = new ObjectId();
    const staff1Id = new ObjectId();
    const staff2Id = new ObjectId();
    const demoUserId = new ObjectId();

    await users.insertMany([
      {
        _id: legacyOwnerId,
        username: 'legacyowner',
        email: 'owner@legacy.test',
        password: passwordHash,
        verified: true,
        active: true,
        role: 'owner',
        companyId: legacyCompanyId,
        // Intentionally omit companyName on legacy user to test company-table search!
        simulationTokens: 25,
        lastStripeSessionId: 'cs_test_legacy_owner_secret',
        createdAt: new Date(now.getTime() - 10_000),
      },
      {
        _id: legacyAdminId,
        username: 'legacyadmin',
        email: 'admin@legacy.test',
        password: passwordHash,
        verified: true,
        active: true,
        role: 'admin',
        companyId: legacyCompanyId,
        companyName: 'Legacy Pharma',
        simulationTokens: 15,
        createdAt: new Date(now.getTime() - 9_000),
      },
      {
        _id: legacyMember1Id,
        username: 'legacymember1',
        email: 'member1@legacy.test',
        password: passwordHash,
        verified: true,
        active: true,
        role: 'member',
        companyId: legacyCompanyId,
        companyName: 'Legacy Pharma',
        simulationTokens: 10,
        createdAt: new Date(now.getTime() - 8_000),
      },
      {
        _id: legacyMember2Id,
        username: 'legacymember2',
        email: 'member2@legacy.test',
        password: passwordHash,
        verified: true,
        active: true,
        role: 'member',
        companyId: legacyCompanyId,
        companyName: 'Legacy Pharma',
        simulationTokens: 10,
        createdAt: new Date(now.getTime() - 7_000),
      },
      {
        _id: staff1Id,
        username: 'pyxis_staff1',
        email: 'staff1@pyxis.test',
        password: passwordHash,
        verified: true,
        active: true,
        role: 'member', // Notice: staff access does NOT require company owner/admin role!
        companyId: staffCompanyId,
        companyName: 'Pyxis Internal',
        simulationTokens: 100,
        createdAt: new Date(now.getTime() - 6_000),
      },
      {
        _id: staff2Id,
        username: 'pyxis_staff2',
        email: 'staff2@pyxis.test',
        password: passwordHash,
        verified: true,
        active: true,
        role: 'member',
        companyId: staffCompanyId,
        companyName: 'Pyxis Internal',
        simulationTokens: 100,
        createdAt: new Date(now.getTime() - 5_000),
      },
      {
        _id: demoUserId,
        username: 'demo_tester',
        email: 'demo@pyxis.test',
        password: passwordHash,
        verified: true,
        active: true,
        role: 'member',
        companyId: legacyCompanyId,
        companyName: 'Legacy Pharma',
        simulationTokens: 20,
        createdAt: new Date(now.getTime() - 4_000),
      },
    ]);

    // Seed private research data that must NEVER appear in Pyxis staff responses.
    await simLogs.insertOne({
      simulationKey: 'sim_legacy_secret',
      pdbid: '9XYZ_PRIVATE',
      smiles: 'CC(=O)Oc1ccccc1C(=O)O',
      username: 'legacyowner',
      companyId: legacyCompanyId,
      companyName: 'Legacy Pharma',
      user: { username: 'legacyowner' },
      timestamp: now,
    });
    await foldHistory.insertOne({
      runId: 'fold_secret_1',
      ownerUserId: legacyOwnerId.toHexString(),
      ownerCompanyId: legacyCompanyId,
      name: 'SECRET_FOLD_RUN',
      entitySummary: 'A protein (100 aa)',
      createdAt: now.toISOString(),
    });

    // --- Test Group 2: Fail-closed defaults (ALLOW_PUBLIC_SIGNUP unset, invalid PYXIS_ADMIN_USER_IDS) ---
    console.log('\n2. Fail-closed defaults (signup closed + invalid/unset PYXIS_ADMIN_USER_IDS):');
    serverClosed = spawnServer({
      port: BASE_PORT,
      uri,
      extraEnv: {
        ALLOW_PUBLIC_SIGNUP: 'false',
        // Deliberately populate invalid non-ObjectId entries: email, username, wildcard, companyId
        PYXIS_ADMIN_USER_IDS: `owner@legacy.test,legacyowner,*,${legacyCompanyId}`,
      },
    });
    if (!await waitForHealth(serverClosed.baseUrl)) {
      throw new Error(`Closed server failed to boot:\n${serverClosed.getLog()}`);
    }

    const closedSignup = await api(serverClosed.baseUrl, '/api/signup', {
      method: 'POST',
      body: { username: 'blockeduser', email: 'blocked@acme.test', password: PASSWORD, organization: 'Acme Bio' },
    });
    check('ALLOW_PUBLIC_SIGNUP=false rejects /api/signup with 403', closedSignup.status === 403);
    check('rejected signup creates no user or company',
      (await users.findOne({ username: 'blockeduser' })) === null
      && (await companies.findOne({ name: 'Acme Bio' })) === null);

    const ownerLoginClosed = await api(serverClosed.baseUrl, '/api/signin', {
      method: 'POST',
      body: { username: 'legacyowner', password: PASSWORD },
    });
    const ownerTokenClosed = ownerLoginClosed.body.token;
    check('unauthenticated /api/pyxis-admin/status returns 401',
      (await api(serverClosed.baseUrl, '/api/pyxis-admin/status')).status === 401);
    const closedStatus = await api(serverClosed.baseUrl, '/api/pyxis-admin/status', { token: ownerTokenClosed });
    check('non-ObjectId PYXIS_ADMIN_USER_IDS fails closed on /status',
      closedStatus.status === 200 && closedStatus.body.isPyxisAdmin === false);
    const closedAccounts = await api(serverClosed.baseUrl, '/api/pyxis-admin/accounts', { token: ownerTokenClosed });
    check('non-staff owner gets 403 (not 401) on /api/pyxis-admin/accounts',
      closedAccounts.status === 403 && closedAccounts.body.code === 'PYXIS_ADMIN_REQUIRED');

    await stopServer(serverClosed);
    serverClosed = null;

    // --- Test Group 3: Full live server with ALLOW_PUBLIC_SIGNUP=true + explicit PYXIS_ADMIN_USER_IDS ---
    console.log('\n3. Isolated public signup, legacy compatibility, and Pyxis staff API:');
    serverOpen = spawnServer({
      port: BASE_PORT + 1,
      uri,
      extraEnv: {
        ALLOW_PUBLIC_SIGNUP: 'true',
        // Deliberately include demoUserId too — demo accounts must STILL fail closed!
        PYXIS_ADMIN_USER_IDS: `${staff1Id.toHexString()},${staff2Id.toHexString()},${demoUserId.toHexString()}`,
        DEMO_USERNAME: 'demo_tester',
      },
    });
    if (!await waitForHealth(serverOpen.baseUrl)) {
      throw new Error(`Open server failed to boot:\n${serverOpen.getLog()}`);
    }

    const B = serverOpen.baseUrl;

    // 3a. Public signup using an existing legacy company's exact name/slug MUST NOT join or touch it!
    const signupCollision = await api(B, '/api/signup', {
      method: 'POST',
      headers: { 'X-Real-IP': '10.0.0.1' },
      body: {
        username: 'cust_collision',
        email: 'Collision@Example.Test',
        password: PASSWORD,
        organization: 'Legacy Pharma', // Exact match to seeded legacy company!
        contactName: 'Dr. Alice Collision',
        phone: '+31 20 111 2222',
        // Attempted privilege escalation fields must be ignored:
        role: 'owner',
        companyId: legacyCompanyId,
        simulationTokens: 999999,
        isPyxisAdmin: true,
      },
    });
    check('signup with existing org display name succeeds with isolated tenant',
      signupCollision.status === 200
      && signupCollision.body.user?.companyId?.startsWith('cust_')
      && signupCollision.body.user?.companyId !== legacyCompanyId
      && signupCollision.body.user?.role === 'member'
      && signupCollision.body.role === 'member'
      && signupCollision.body.user?.email === 'collision@example.test'
      && signupCollision.body.user?.simulationTokens === 50);

    const legacyCompanyAfter = await companies.findOne({ companyId: legacyCompanyId });
    check('legacy company record was not modified or claimed',
      legacyCompanyAfter?.slug === 'legacy-pharma' && legacyCompanyAfter?.name === 'Legacy Pharma');
    const custCollisionToken = signupCollision.body.token;
    const custCollisionUserId = signupCollision.body.user.userId;

    // 3b. Two public customers with the EXACT SAME display name ("Acme Biotech") get distinct isolated tenants!
    const signupAcme1 = await api(B, '/api/signup', {
      method: 'POST',
      headers: { 'X-Real-IP': '10.0.0.2' },
      body: { username: 'acme_one', email: 'one@acme.test', password: PASSWORD, organization: 'Acme Biotech' },
    });
    const signupAcme2 = await api(B, '/api/signup', {
      method: 'POST',
      headers: { 'X-Real-IP': '10.0.0.2' },
      body: { username: 'acme_two', email: 'two@acme.test', password: PASSWORD, organization: 'Acme Biotech' },
    });
    check('two customers with identical company display name both succeed without linking',
      signupAcme1.status === 200 && signupAcme2.status === 200
      && signupAcme1.body.user.companyName === 'Acme Biotech'
      && signupAcme2.body.user.companyName === 'Acme Biotech'
      && signupAcme1.body.user.companyId !== signupAcme2.body.user.companyId);

    let acme1Token = signupAcme1.body.token;
    const acme2Token = signupAcme2.body.token;
    const acme1CompanyId = signupAcme1.body.user.companyId;
    const acme1UserId = signupAcme1.body.user.userId;

    // 3c. Verify ensureUserTenantOnLogin NEVER assigns isolatedCustomer tenants to legacy users
    const soleTenantCheck = await resolveSoleCompanyId(companies);
    check('resolveSoleCompanyId skips isolated customer tenants cleanly', soleTenantCheck === null);
    // Test with 1 legacy company + 1 isolated customer company in a separate scratch collection
    const scratchCompanies = db.collection('scratch_companies');
    await scratchCompanies.insertMany([
      { companyId: 'sole_legacy', name: 'Sole Legacy' },
      { companyId: 'cust_isolated', name: 'Customer Co', isolatedCustomer: true },
    ]);
    check('resolveSoleCompanyId still resolves sole legacy company alongside isolated customers',
      (await resolveSoleCompanyId(scratchCompanies)) === 'sole_legacy');
    await scratchCompanies.deleteOne({ companyId: 'sole_legacy' });
    check('resolveSoleCompanyId never returns an isolated customer tenant when no legacy org exists',
      (await resolveSoleCompanyId(scratchCompanies)) === null);

    // 3d. Input validation on /api/signup
    for (const [label, payload] of [
      ['array body', []],
      ['missing organization', { username: 'validu1', email: 'v1@lab.test', password: PASSWORD }],
      ['@ in username', { username: 'a@b.test', email: 'v2@lab.test', password: PASSWORD, organization: 'Lab' }],
      ['whitespace username', { username: 'two words', email: 'v3@lab.test', password: PASSWORD, organization: 'Lab' }],
      ['weak password', { username: 'validu4', email: 'v4@lab.test', password: 'weak', organization: 'Lab' }],
      ['invalid email', { username: 'validu5', email: 'bad-email', password: PASSWORD, organization: 'Lab' }],
    ]) {
      const r = await api(B, '/api/signup', { method: 'POST', headers: { 'X-Real-IP': '10.0.0.3' }, body: payload });
      check(`signup rejects ${label} with 400`, r.status === 400, `got ${r.status}`);
    }

    // 3e. Race-safe identity uniqueness & ZERO dangling company/user records!
    const usersBeforeRace = await users.countDocuments();
    const companiesBeforeRace = await companies.countDocuments();
    const raceUsernameResults = await Promise.all([
      'RaceUser', 'raceuser', 'RACEUSER', 'rAcEuSeR', 'raceUser',
    ].map((uname, idx) => api(B, '/api/signup', {
      method: 'POST',
      headers: { 'X-Real-IP': `10.0.1.${idx + 1}` },
      body: { username: uname, email: `race_u_${idx}@lab.test`, password: PASSWORD, organization: 'Race Lab' },
    })));
    const usernameWins = raceUsernameResults.filter((r) => r.status === 200).length;
    const usernameConflicts = raceUsernameResults.filter((r) => r.status === 409).length;
    check('concurrent case-variant duplicate username yields exactly 1 success and 4 conflicts',
      usernameWins === 1 && usernameConflicts === 4,
      `statuses: ${raceUsernameResults.map((r) => r.status).join(',')}`);
    check('concurrent username race leaves zero dangling user or company records',
      (await users.countDocuments()) === usersBeforeRace + 1
      && (await companies.countDocuments()) === companiesBeforeRace + 1);

    const usersBeforeEmailRace = await users.countDocuments();
    const companiesBeforeEmailRace = await companies.countDocuments();
    const raceEmailResults = await Promise.all([
      'RaceEmail@Lab.test', 'raceemail@lab.test', 'RACEEMAIL@LAB.TEST', 'RaceEmail@lab.TEST',
    ].map((em, idx) => api(B, '/api/signup', {
      method: 'POST',
      headers: { 'X-Real-IP': `10.0.2.${idx + 1}` },
      body: { username: `race_em_${idx}`, email: em, password: PASSWORD, organization: 'Race Email Lab' },
    })));
    const emailWins = raceEmailResults.filter((r) => r.status === 200).length;
    const emailConflicts = raceEmailResults.filter((r) => r.status === 409).length;
    check('concurrent case-variant duplicate email yields exactly 1 success and 3 conflicts',
      emailWins === 1 && emailConflicts === 3,
      `statuses: ${raceEmailResults.map((r) => r.status).join(',')}`);
    check('concurrent email race leaves zero dangling user or company records',
      (await users.countDocuments()) === usersBeforeEmailRace + 1
      && (await companies.countDocuments()) === companiesBeforeEmailRace + 1);

    // 3f. Rate limit on /api/signup
    let saw429 = false;
    for (let i = 0; i < 32; i += 1) {
      const rl = await api(B, '/api/signup', {
        method: 'POST',
        headers: { 'X-Real-IP': '10.99.99.99' },
        body: { username: 'x', email: 'bad', password: 'x', organization: 'x' },
      });
      if (rl.status === 429) { saw429 = true; break; }
    }
    check('signup route enforces auth rate limit (429)', saw429);

    // 3g. Public signup customer has NO owner/team/company-admin powers
    for (const [method, endpoint, body] of [
      ['GET', '/api/company/members', undefined],
      ['POST', '/api/company/members', { username: 'subuser', email: 'sub@acme.test' }],
      ['GET', '/api/company/usage', undefined],
      ['PATCH', '/api/company/branding', { palette: { primary: '#111111', accent: '#222222', light: '#eeeeee', dark: '#000000' } }],
      ['GET', '/api/company/audit-logs', undefined],
      ['POST', '/api/issueSimulationTokens', { username: 'acme_one', simulationTokens: 999 }],
      ['POST', '/create-checkout-session', { planName: 'Standard' }],
      ['GET', '/api/test-user/acme_one', undefined],
    ]) {
      const r = await api(B, endpoint, { method, token: acme1Token, body });
      check(`isolated customer denied ${method} ${endpoint} with 403`, r.status === 403, `got ${r.status}`);
    }

    // Defense-in-depth: even if role were tampered to 'admin' in DB on an isolated tenant, requireCompanyAdmin still blocks!
    await users.updateOne({ _id: new ObjectId(acme1UserId) }, { $set: { role: 'admin' } });
    const tamperedInvite = await api(B, '/api/company/members', {
      method: 'POST',
      token: acme1Token,
      body: { username: 'sneaky_sub', email: 'sneaky@acme.test' },
    });
    check('isolated tenant blocks company-admin/invites even if user role is tampered in DB', tamperedInvite.status === 403);
    await users.updateOne({ _id: new ObjectId(acme1UserId) }, { $set: { role: 'member' } });

    // 3h. Public signup customer RETAINS personal plans, trial, purchases, branding read, workspace, searches, and isolation
    const mixedLogin = await api(B, '/api/signin', {
      method: 'POST', headers: { 'X-Real-IP': '10.0.7.77' },
      body: { username: 'Acme_One', password: PASSWORD },
    });
    check('normalized customer username accepts phone capitalization', mixedLogin.status === 200);
    await users.updateOne({ _id: new ObjectId(acme1UserId) },
      { $set: { creditedCheckoutKeys: ['private-key'], lastStripeSessionId: 'private-session' } });
    const validateCust = await api(B, '/api/validate-token', { method: 'POST', token: acme1Token });
    check('isolated customer token validates cleanly', validateCust.status === 200 && validateCust.body.valid === true);
    check('session excludes billing internals', !('creditedCheckoutKeys' in validateCust.body.user)
      && !('lastStripeSessionId' in validateCust.body.user));
    const brandingRead = await api(B, '/api/company/branding', { token: acme1Token });
    check('isolated customer can read default branding', brandingRead.status === 200 && brandingRead.body.branding?.isCustom === false);
    const claimTrial = await api(B, '/api/billing/claim-trial', { method: 'POST', token: acme1Token });
    check('isolated customer can claim trial credits', claimTrial.status === 200 && claimTrial.body.credits === 4);
    // Personal plan checkout route (/create-checkout-session-onetime) accepts active member; Trial hits 400 validation (not 403!)
    const personalPlanRoute = await api(B, '/create-checkout-session-onetime', {
      method: 'POST',
      token: acme1Token,
      body: { planName: 'Trial' },
    });
    check('isolated customer retains access to personal plan checkout route',
      personalPlanRoute.status === 400 && /Trial/i.test(personalPlanRoute.body.error || ''));
    const shopConfig = await api(B, '/api/compound-shop/config', { token: acme1Token });
    check('isolated customer retains access to compound shop', shopConfig.status === 200);

    // Cross-customer isolation across activity, simulation logs, workspace, and compound searches
    const wsCreate = await api(B, '/api/workspace/projects', {
      method: 'POST',
      token: acme1Token,
      body: { name: 'SECRET_WORKSPACE_PROJ' },
    });
    check('isolated customer can create workspace project', wsCreate.status === 201);
    const wsOther = await api(B, '/api/workspace/projects', { token: acme2Token });
    check('second customer with same company name cannot see first customer workspace',
      wsOther.status === 200 && wsOther.body.projects.length === 0);

    const csCreate = await api(B, '/api/compound-searches', {
      method: 'POST',
      token: acme1Token,
      body: { source: 'stock', mode: 'similarity', queries: ['SECRET_SEARCH_SMILES'], settings: { threshold: 0.7 } },
    });
    check('isolated customer can save compound search', csCreate.status === 201 || csCreate.status === 200);
    const csOther = await api(B, '/api/compound-searches', { token: acme2Token });
    check('second customer with same company name cannot see first customer searches',
      csOther.status === 200 && Array.isArray(csOther.body.items) && csOther.body.items.length === 0);

    await simLogs.insertOne({
      simulationKey: 'sim_acme1_private',
      pdbid: '1ABC_ACME1',
      smiles: 'CCO',
      username: 'acme_one',
      companyId: acme1CompanyId,
      companyName: 'Acme Biotech',
      user: { username: 'acme_one' },
      timestamp: new Date(),
    });
    const acme2Sims = await api(B, '/api/simulation-logs', { token: acme2Token });
    const custCollisionSims = await api(B, '/api/simulation-logs', { token: custCollisionToken });
    const acme2Activity = await api(B, '/api/activity', { token: acme2Token });
    check('same-name customer and collision customer see zero foreign simulation logs or activity',
      acme2Sims.status === 200 && acme2Sims.body.length === 0
      && custCollisionSims.status === 200 && custCollisionSims.body.length === 0
      && acme2Activity.status === 200 && acme2Activity.body.users.length === 1
      && acme2Activity.body.users[0].username === 'acme_two');

    // 3i. Seed compound orders (with billing/shipping contacts + sensitive Stripe internals) & verify customer isolation
    const acme1OrderId = compoundOrderId({ username: 'acme_one', companyId: acme1CompanyId }, 'order-1');
    const acme2OrderId = compoundOrderId({ username: 'acme_two', companyId: signupAcme2.body.user.companyId }, 'order-2');
    const legacyOrderId = compoundOrderId({ username: 'legacyowner', companyId: legacyCompanyId }, 'order-3');

    await orders.insertMany([
      {
        _id: acme1OrderId,
        username: 'acme_one',
        userId: acme1UserId,
        companyId: acme1CompanyId,
        status: 'paid',
        fulfillmentStatus: 'processing',
        currency: 'eur',
        totalCents: 34134,
        priceBookVersion: '2026-01',
        sessionId: 'cs_test_acme1_private_session',
        checkoutUrl: 'https://checkout.stripe.com/c/pay/acme1_secret',
        checkoutParams: { mode: 'payment', secret_internal: true },
        fingerprint: 'fp_acme1_secret',
        requestFingerprint: 'reqfp_acme1_secret',
        payment_method_details: { card: { last4: '4242' } },
        items: [
          { source: 'stock', rowId: '123', code: 'LAS123', smiles: 'CC(=O)Oc1ccccc1C(=O)O', offerToken: 'ot_secret', amountMg: 1, quantity: 2, unitAmountCents: 17067, lineTotalCents: 34134, leadTime: '5 days' },
        ],
        customer: {
          name: 'Acme Billing Desk',
          email: 'billing@acme.test',
          phone: '+31 20 555 0199',
          address: { line1: '10 Finance St', line2: 'Floor 3', city: 'Amsterdam', state: 'NH', postal_code: '1011AA', country: 'NL' },
        },
        shipping: {
          name: 'Acme Wet Lab',
          address: { line1: '20 Science Park', line2: 'Dock B', city: 'Leiden', state: 'ZH', postal_code: '2333AA', country: 'NL' },
        },
        createdAt: new Date(now.getTime() + 1000),
        updatedAt: new Date(now.getTime() + 2000),
        paidAt: new Date(now.getTime() + 2000),
      },
      {
        _id: acme2OrderId,
        username: 'acme_two',
        userId: signupAcme2.body.user.userId,
        companyId: signupAcme2.body.user.companyId,
        status: 'awaiting_payment',
        fulfillmentStatus: 'pending',
        currency: 'usd',
        totalCents: 19400,
        priceBookVersion: '2026-01',
        sessionId: 'cs_test_acme2_private_session',
        items: [
          { source: 'real', rowId: '7', code: 'RPX777', smiles: 'C1CCCCC1', amountMg: 2, quantity: 1, unitAmountCents: 19400, lineTotalCents: 19400, leadTime: '28 days' },
        ],
        customer: null,
        shipping: null,
        createdAt: new Date(now.getTime() + 3000),
        updatedAt: new Date(now.getTime() + 3000),
      },
      {
        _id: legacyOrderId,
        username: 'legacyowner',
        userId: legacyOwnerId.toHexString(),
        companyId: legacyCompanyId,
        status: 'paid',
        fulfillmentStatus: 'shipped',
        currency: 'usd',
        totalCents: 58200,
        priceBookVersion: '2026-01',
        items: [
          { source: 'virtual', rowId: '99', code: 'VPX999', smiles: 'c1ccccc1O', amountMg: 5, quantity: 1, unitAmountCents: 58200, lineTotalCents: 58200 },
        ],
        customer: { name: 'Legacy AP', email: 'ap@legacy.test', phone: '+1-617-555-0100', address: { line1: '1 Kendall Sq', city: 'Cambridge', state: 'MA', postal_code: '02139', country: 'US' } },
        shipping: { name: 'Legacy Lab', address: { line1: '2 Kendall Sq', city: 'Cambridge', state: 'MA', postal_code: '02139', country: 'US' } },
        createdAt: new Date(now.getTime() + 4000),
        updatedAt: new Date(now.getTime() + 4000),
        paidAt: new Date(now.getTime() + 4000),
      },
    ]);

    const acme1OwnOrders = await api(B, '/api/compound-shop/orders', { token: acme1Token });
    const acme2CrossOrder = await api(B, `/api/compound-shop/orders/${acme1OrderId}`, { token: acme2Token });
    check('customer order isolation preserved between same-name customers',
      acme1OwnOrders.status === 200 && acme1OwnOrders.body.orders.length === 1
      && acme1OwnOrders.body.orders[0].orderId === acme1OrderId
      && acme2CrossOrder.status === 404);

    // 3j. Legacy company roles & flows remain fully functional
    const legacyOwnerLogin = await api(B, '/api/signin', {
      method: 'POST',
      headers: { 'X-Real-IP': '10.0.3.1' },
      body: { username: 'legacyowner', password: PASSWORD },
    });
    const legacyOwnerToken = legacyOwnerLogin.body.token;
    const legacyAdminLogin = await api(B, '/api/signin', {
      method: 'POST',
      headers: { 'X-Real-IP': '10.0.3.1' },
      body: { username: 'legacyadmin', password: PASSWORD },
    });
    const legacyAdminToken = legacyAdminLogin.body.token;

    const legacyInvite = await api(B, '/api/company/members', {
      method: 'POST',
      headers: { 'X-Real-IP': '10.0.3.2' },
      token: legacyOwnerToken,
      body: { username: 'legacy_new_hire', email: 'NewHire@Legacy.Test', role: 'member', password: PASSWORD },
    });
    check('legacy company owner can still invite team members',
      legacyInvite.status === 201 && legacyInvite.body.member?.email === 'newhire@legacy.test' && legacyInvite.body.member?.simulationTokens === 12);
    const legacyInviteDup = await api(B, '/api/company/members', {
      method: 'POST',
      headers: { 'X-Real-IP': '10.0.3.2' },
      token: legacyOwnerToken,
      body: { username: 'another_name', email: 'NEWHIRE@LEGACY.TEST' },
    });
    check('legacy invite enforces case-insensitive email uniqueness (409)', legacyInviteDup.status === 409);
    const legacyUsage = await api(B, '/api/company/usage', { token: legacyAdminToken });
    check('legacy company admin can still access /api/company/usage', legacyUsage.status === 200);

    // 3k. Demo session guards & Pyxis admin authorization tests
    const demoSession = await api(B, '/api/demo-session', { method: 'POST', headers: { 'X-Real-IP': '10.0.4.1' } });
    const demoToken = demoSession.body.token;
    check('demo session starts cleanly', demoSession.status === 200 && Boolean(demoToken));
    const demoPasswordToken = jwt.sign({ username: 'demo_tester', companyId: demoSession.body.user.companyId }, JWT_SECRET, { expiresIn: '1h' });
    for (const token of [demoToken, demoPasswordToken]) {
      for (const [method, route] of [
        ['GET', '/api/compound-shop/orders'],
        ['GET', '/api/compound-shop/orders/pc_' + 'a'.repeat(64)],
        ['POST', '/api/compound-shop/checkout'],
        ['POST', '/create-checkout-session-onetime'],
        ['GET', '/checkout-session/cs_test_demo'],
        ['POST', '/api/billing/claim-trial'],
      ]) {
        const result = await api(B, route, { method, token });
        check(`shared demo account denied ${route} before billing access`, result.status === 403 && result.body.code === 'DEMO_BILLING_DISABLED');
      }
    }
    check('demo session cannot change account password (403)',
      (await api(B, '/api/change-password', { method: 'POST', token: demoToken, body: { currentPassword: PASSWORD, newPassword: 'ChangedPass1!' } })).status === 403);

    // Sign in Pyxis staff1 and staff2
    const staff1Login = await api(B, '/api/signin', {
      method: 'POST',
      headers: { 'X-Real-IP': '10.0.5.1' },
      body: { username: 'pyxis_staff1', password: PASSWORD },
    });
    const staff1Token = staff1Login.body.token;
    const staff2Login = await api(B, '/api/signin', {
      method: 'POST',
      headers: { 'X-Real-IP': '10.0.5.1' },
      body: { username: 'pyxis_staff2', password: PASSWORD },
    });
    const staff2Token = staff2Login.body.token;

    // Customer order isolation STILL applies to Pyxis staff calling /api/compound-shop/orders!
    const staffShopOrders = await api(B, '/api/compound-shop/orders', { token: staff1Token });
    const staffShopSingle = await api(B, `/api/compound-shop/orders/${acme1OrderId}`, { token: staff1Token });
    check('Pyxis staff calling customer /api/compound-shop/orders only sees own personal orders',
      staffShopOrders.status === 200 && staffShopOrders.body.orders.length === 0 && staffShopSingle.status === 404);

    // Forged JWT claim (with isPyxisAdmin: true) and forged header for a non-staff user
    const forgedOwnerToken = jwt.sign(
      { username: 'legacyowner', userId: legacyOwnerId.toHexString(), companyId: legacyCompanyId, role: 'owner', isPyxisAdmin: true },
      JWT_SECRET,
      { expiresIn: '10m' },
    );

    console.log('\n4. Pyxis staff authorization, accounts/orders visibility, and privacy:');
    for (const [label, tok] of [
      ['isolated customer', acme1Token],
      ['legacy company owner', legacyOwnerToken],
      ['legacy company admin', legacyAdminToken],
      ['forged JWT isPyxisAdmin claim', forgedOwnerToken],
      ['demo session (even with demoUserId in PYXIS_ADMIN_USER_IDS)', demoToken],
    ]) {
      const st = await api(B, '/api/pyxis-admin/status', { token: tok, headers: { 'X-Pyxis-Admin': 'true' } });
      const acc = await api(B, '/api/pyxis-admin/accounts', { token: tok, headers: { 'X-Pyxis-Admin': 'true' } });
      const ord = await api(B, '/api/pyxis-admin/orders', { token: tok, headers: { 'X-Pyxis-Admin': 'true' } });
      const pat = await api(B, `/api/pyxis-admin/accounts/${acme1UserId}/status`, {
        method: 'PATCH', token: tok, headers: { 'X-Pyxis-Admin': 'true' }, body: { active: false },
      });
      check(`${label} -> /status is false and staff routes return 403`,
        st.status === 200 && st.body.isPyxisAdmin === false
        && acc.status === 403 && ord.status === 403 && pat.status === 403);
    }

    const staffStatus = await api(B, '/api/pyxis-admin/status', { token: staff1Token });
    check('allowlisted Pyxis staff receives {isPyxisAdmin: true}',
      staffStatus.status === 200 && staffStatus.body.isPyxisAdmin === true);

    // Searchable paginated accounts list
    const listPage1 = await api(B, '/api/pyxis-admin/accounts?page=1&pageSize=3', { token: staff1Token });
    check('staff accounts list paginates cleanly',
      listPage1.status === 200
      && listPage1.body.accounts.length === 3
      && listPage1.body.pagination.total >= 10
      && listPage1.body.pagination.hasNextPage === true);

    const searchByLegacyCompany = await api(B, '/api/pyxis-admin/accounts?q=Legacy%20Pharma&accountType=legacy', { token: staff1Token });
    check('staff search matches legacy users via companies.name even when user.companyName is absent',
      searchByLegacyCompany.status === 200
      && searchByLegacyCompany.body.accounts.some((a) => a.username === 'legacyowner' && a.company?.name === 'Legacy Pharma' && a.company?.memberCount >= 5));

    const searchByCustomer = await api(B, '/api/pyxis-admin/accounts?q=Acme%20Biotech&accountType=customer', { token: staff1Token });
    check('staff search separates coinciding customer tenants cleanly',
      searchByCustomer.status === 200
      && searchByCustomer.body.accounts.length === 2
      && searchByCustomer.body.accounts.every((a) => a.accountType === 'customer' && a.company?.isolatedCustomer === true && a.company?.memberCount === 1));

    const searchByObjectId = await api(B, `/api/pyxis-admin/accounts?q=${custCollisionUserId}`, { token: staff1Token });
    check('staff search supports exact Mongo userId lookup',
      searchByObjectId.status === 200
      && searchByObjectId.body.accounts.length === 1
      && searchByObjectId.body.accounts[0].contact?.fullName === 'Dr. Alice Collision'
      && searchByObjectId.body.accounts[0].contact?.phone === '+31 20 111 2222');

    // Query bound validation
    check('accounts list rejects pageSize > 50 (400)', (await api(B, '/api/pyxis-admin/accounts?pageSize=51', { token: staff1Token })).status === 400);
    check('accounts list rejects invalid active enum (400)', (await api(B, '/api/pyxis-admin/accounts?active=maybe', { token: staff1Token })).status === 400);

    // Account detail with orders, amounts, billing/shipping contacts, statuses
    const detailInvalid = await api(B, '/api/pyxis-admin/accounts/acme_one', { token: staff1Token });
    check('account detail rejects non-ObjectId userId (400)', detailInvalid.status === 400);
    const detailMissing = await api(B, `/api/pyxis-admin/accounts/${new ObjectId().toHexString()}`, { token: staff1Token });
    check('account detail returns 404 for unknown ObjectId', detailMissing.status === 404);

    const acme1Detail = await api(B, `/api/pyxis-admin/accounts/${acme1UserId}`, { token: staff1Token });
    check('account detail includes contact, company, active, created, credits, and orders with contacts/amounts/statuses',
      acme1Detail.status === 200
      && acme1Detail.body.account.userId === acme1UserId
      && acme1Detail.body.account.contact.email === 'one@acme.test'
      && acme1Detail.body.account.company.name === 'Acme Biotech'
      && acme1Detail.body.account.active === true
      && acme1Detail.body.account.credits === 54 // 50 start + 4 trial
      && acme1Detail.body.orderSummary.totalOrders === 1
      && acme1Detail.body.orderSummary.paidOrders === 1
      && acme1Detail.body.orderSummary.paidTotalsByCurrency.eur === 34134
      && acme1Detail.body.orders.length === 1
      && acme1Detail.body.orders[0].orderId === acme1OrderId
      && acme1Detail.body.orders[0].status === 'paid'
      && acme1Detail.body.orders[0].fulfillmentStatus === 'processing'
      && acme1Detail.body.orders[0].totalCents === 34134
      && acme1Detail.body.orders[0].billingContact.name === 'Acme Billing Desk'
      && acme1Detail.body.orders[0].billingContact.address.city === 'Amsterdam'
      && acme1Detail.body.orders[0].shippingContact.name === 'Acme Wet Lab'
      && acme1Detail.body.orders[0].shippingContact.address.city === 'Leiden');

    // Global staff orders list & single order detail
    const globalOrders = await api(B, '/api/pyxis-admin/orders?page=1&pageSize=10', { token: staff1Token });
    check('staff global orders list sees orders across isolated and legacy customers',
      globalOrders.status === 200 && globalOrders.body.orders.length === 3 && globalOrders.body.pagination.total === 3);
    const filteredOrders = await api(B, '/api/pyxis-admin/orders?status=paid&currency=eur&q=LAS123', { token: staff1Token });
    check('staff orders list supports status, currency, and q filtering',
      filteredOrders.status === 200 && filteredOrders.body.orders.length === 1 && filteredOrders.body.orders[0].orderId === acme1OrderId);
    const idsFor = async (query) => (await api(B, `/api/pyxis-admin/orders?${query}`, { token: staff1Token })).body.orders?.map((order) => order.orderId);
    const submittedOrderId = compoundOrderId({ username: 'legacyowner', companyId: legacyCompanyId }, 'order-needs-action');
    await orders.insertOne({ _id: submittedOrderId, username: 'legacyowner', companyId: legacyCompanyId, status: 'submitted', orderMethod: 'manual', fulfillmentStatus: 'pending', items: [], totalCents: null, currency: null, createdAt: now, updatedAt: now });
    const needsAction = await idsFor('status=needs_action');
    check('needs_action lists submitted and paid orders and leaves out unpaid checkouts',
      needsAction.length === 3 && !needsAction.includes(acme2OrderId) && [acme1OrderId, legacyOrderId, submittedOrderId].every((id) => needsAction.includes(id)));
    check('needs_action combines with fulfillment and search',
      JSON.stringify(await idsFor('status=needs_action&fulfillmentStatus=pending')) === JSON.stringify([submittedOrderId])
      && JSON.stringify(await idsFor('status=needs_action&q=LAS123')) === JSON.stringify([acme1OrderId]));
    const accountNeedsAction = await api(B, `/api/pyxis-admin/accounts/${signupAcme2.body.user.userId}?orderStatus=needs_action`, { token: staff1Token });
    check('account order history accepts the same filter', accountNeedsAction.status === 200 && accountNeedsAction.body.orders.length === 0);
    check('a single payment status and an unknown one behave as before',
      JSON.stringify(await idsFor('status=submitted')) === JSON.stringify([submittedOrderId])
      && (await api(B, '/api/pyxis-admin/orders?status=submitted,paid', { token: staff1Token })).status === 400);
    await orders.deleteOne({ _id: submittedOrderId });
    const singleOrder = await api(B, `/api/pyxis-admin/orders/${legacyOrderId}`, { token: staff1Token });
    check('staff single order detail returns order and safe account summary',
      singleOrder.status === 200
      && singleOrder.body.order.orderId === legacyOrderId
      && singleOrder.body.order.account.username === 'legacyowner'
      && singleOrder.body.order.billingContact.email === 'ap@legacy.test');

    const setFulfillment = (id, fulfillmentStatus, token = staff1Token) =>
      api(B, `/api/pyxis-admin/orders/${id}/fulfillment`, { method: 'PATCH', token, body: { fulfillmentStatus } });
    check('customers cannot mark orders complete',
      (await setFulfillment(acme1OrderId, 'completed', acme2Token)).status === 403);
    check('staff cannot complete unpaid orders or set payment statuses',
      (await setFulfillment(acme2OrderId, 'completed')).status === 409
      && (await setFulfillment(acme1OrderId, 'paid')).status === 400);
    const completed = await setFulfillment(acme1OrderId, 'completed');
    const completedOrders = await api(B, '/api/pyxis-admin/orders?fulfillmentStatus=completed', { token: staff1Token });
    check('staff completion persists and filters independently of payment',
      completed.status === 200 && completed.body.order.fulfillmentStatus === 'completed'
      && completedOrders.body.orders.length === 1 && completedOrders.body.orders[0].orderId === acme1OrderId);
    const reopened = await setFulfillment(acme1OrderId, 'pending');
    const storedOrder = await orders.findOne({ _id: acme1OrderId });
    check('reopening retains the verified payment and records staff identity',
      reopened.status === 200 && storedOrder.fulfillmentStatus === 'pending'
      && storedOrder.status === 'paid' && storedOrder.paidAt.getTime() === now.getTime() + 2000
      && storedOrder.fulfillmentUpdatedBy === completed.body.order.fulfillmentUpdatedBy && !!storedOrder.fulfillmentUpdatedBy);

    // Strict response privacy audit across ALL staff payloads!
    const allStaffText = [
      listPage1.text,
      searchByLegacyCompany.text,
      searchByCustomer.text,
      acme1Detail.text,
      globalOrders.text,
      singleOrder.text,
      completed.text,
    ].join('\n');
    const forbiddenTokens = [
      'password', '$2a$', '$2b$',
      'cs_test_', 'checkoutUrl', 'checkoutParams', 'sessionId', 'lastStripeSessionId',
      'fp_acme1_secret', 'reqfp_acme1_secret', 'offerToken', 'ot_secret', 'payment_method_details', '"4242"',
      'CC(=O)Oc1ccccc1C(=O)O', '9XYZ_PRIVATE', 'SECRET_FOLD_RUN', 'SECRET_WORKSPACE_PROJ', 'SECRET_SEARCH_SMILES', 'U0VDUkVUX0xJR0FORA==',
    ];
    const leaked = forbiddenTokens.filter((token) => allStaffText.includes(token));
    check('staff responses contain zero secrets, payment internals, or private research data',
      leaked.length === 0, `leaked: ${leaked.join(', ')}`);

    // --- Test Group 5: Audited activate/deactivate, protections, no deletes/impersonation, shared company safety ---
    console.log('\n5. Audited activate/deactivate, protections, and shared-company safety:');

    const selfBlock = await api(B, `/api/pyxis-admin/accounts/${staff1Id.toHexString()}/status`, {
      method: 'PATCH', token: staff1Token, body: { active: false, reason: 'self test' },
    });
    check('staff cannot deactivate own account (403 PYXIS_ADMIN_SELF_PROTECTED)',
      selfBlock.status === 403 && selfBlock.body.code === 'PYXIS_ADMIN_SELF_PROTECTED');

    const otherStaffBlock = await api(B, `/api/pyxis-admin/accounts/${staff2Id.toHexString()}/status`, {
      method: 'PATCH', token: staff1Token, body: { active: false, reason: 'peer staff test' },
    });
    check('staff cannot deactivate another Pyxis staff account (403 PYXIS_ADMIN_STAFF_PROTECTED)',
      otherStaffBlock.status === 403 && otherStaffBlock.body.code === 'PYXIS_ADMIN_STAFF_PROTECTED');

    const demoBlock = await api(B, `/api/pyxis-admin/accounts/${demoUserId.toHexString()}/status`, {
      method: 'PATCH', token: staff1Token, body: { active: false, reason: 'demo test' },
    });
    check('staff cannot deactivate configured demo account (403 PYXIS_ADMIN_DEMO_PROTECTED)',
      demoBlock.status === 403 && demoBlock.body.code === 'PYXIS_ADMIN_DEMO_PROTECTED');

    check('bad status payload rejected with 400',
      (await api(B, `/api/pyxis-admin/accounts/${acme1UserId}/status`, { method: 'PATCH', token: staff1Token, body: { active: 'false' } })).status === 400);
    check('no delete endpoint exposed under /api/pyxis-admin',
      (await api(B, `/api/pyxis-admin/accounts/${acme1UserId}`, { method: 'DELETE', token: staff1Token })).status === 404);
    check('no impersonation endpoint exposed under /api/pyxis-admin',
      (await api(B, `/api/pyxis-admin/accounts/${acme1UserId}/impersonate`, { method: 'POST', token: staff1Token })).status === 404);

    // Deactivate isolated customer (acme_one) and verify immediate enforcement + audit isolation
    const deactivateCust = await api(B, `/api/pyxis-admin/accounts/${acme1UserId}/status`, {
      method: 'PATCH', token: staff1Token, body: { active: false, reason: 'Compliance hold' },
    });
    check('staff can deactivate customer account with audit record',
      deactivateCust.status === 200
      && deactivateCust.body.account.active === false
      && deactivateCust.body.audit?.action === 'pyxis_admin.account.deactivate'
      && deactivateCust.body.audit?.changed === true
      && deactivateCust.body.audit?.reason === 'Compliance hold');

    check('deactivated customer existing JWT is blocked with 403',
      (await api(B, '/api/compound-shop/orders', { token: acme1Token })).status === 403);
    check('deactivated customer validate-token reports valid: false',
      (await api(B, '/api/validate-token', { method: 'POST', token: acme1Token })).body.valid === false);
    check('deactivated customer signin is blocked with 403',
      (await api(B, '/api/signin', { method: 'POST', headers: { 'X-Real-IP': '10.0.6.1' }, body: { username: 'acme_one', password: PASSWORD } })).status === 403);

    // Password reset confirm must refuse disabled accounts and demo accounts, and enforce single-use pwv tokens!
    const acme1Doc = await users.findOne({ _id: new ObjectId(acme1UserId) });
    const disabledResetJwt = jwt.sign(
      { reset: true, userId: acme1UserId, email: acme1Doc.email, username: acme1Doc.username, pwv: passwordVersionTag(acme1Doc.password) },
      JWT_SECRET,
      { expiresIn: '10m' },
    );
    check('password reset confirm refuses deactivated user with 403',
      (await api(B, '/api/password-reset/confirm', {
        method: 'POST', headers: { 'X-Real-IP': '10.0.6.2' },
        body: { token: disabledResetJwt, password: 'NewResetPass1!' },
      })).status === 403);

    const demoDoc = await users.findOne({ _id: demoUserId });
    const demoResetJwt = jwt.sign(
      { reset: true, userId: demoUserId.toHexString(), email: demoDoc.email, username: demoDoc.username, pwv: passwordVersionTag(demoDoc.password) },
      JWT_SECRET,
      { expiresIn: '10m' },
    );
    check('password reset confirm refuses configured demo account with 403',
      (await api(B, '/api/password-reset/confirm', {
        method: 'POST', headers: { 'X-Real-IP': '10.0.6.3' },
        body: { token: demoResetJwt, password: 'NewResetPass1!' },
      })).status === 403);

    // Reactivate customer and verify access restored + single-use password reset works once and rejects replay
    const reactivateCust = await api(B, `/api/pyxis-admin/accounts/${acme1UserId}/status`, {
      method: 'PATCH', token: staff1Token, body: { active: true, reason: 'Hold cleared' },
    });
    check('staff can reactivate customer account',
      reactivateCust.status === 200 && reactivateCust.body.account.active === true && reactivateCust.body.audit?.action === 'pyxis_admin.account.activate');
    check('reactivated customer immediately regains API access',
      (await api(B, '/api/compound-shop/orders', { token: acme1Token })).status === 200);

    const resetOnce = await api(B, '/api/password-reset/confirm', {
      method: 'POST', headers: { 'X-Real-IP': '10.0.6.4' },
      body: { token: disabledResetJwt, password: 'NewResetPass1!' },
    });
    const resetReplay = await api(B, '/api/password-reset/confirm', {
      method: 'POST', headers: { 'X-Real-IP': '10.0.6.4' },
      body: { token: disabledResetJwt, password: 'AnotherPass1!' },
    });
    check('password reset succeeds once for active user and rejects token replay',
      resetOnce.status === 200 && resetReplay.status === 400);
    check('the reset ends the session opened before it',
      (await api(B, '/api/compound-shop/orders', { token: acme1Token })).status === 401);
    acme1Token = (await api(B, '/api/signin', {
      method: 'POST', headers: { 'X-Real-IP': '10.0.6.5' }, body: { username: 'acme_one', password: 'NewResetPass1!' },
    })).body.token;

    // Verify staff audit logs live in dedicated collection and do NOT leak into company audit logs
    const staffAuditCount = await staffAudits.countDocuments({ targetUserId: acme1UserId });
    const legacyCompanyAudits = await api(B, '/api/company/audit-logs', { token: legacyOwnerToken });
    check('staff status mutations are audited in dedicated pyxis_admin_audit_logs and isolated from company audit logs',
      staffAuditCount === 2 && !JSON.stringify(legacyCompanyAudits.body).includes('pyxis_admin.account'));

    // The audit table shows stored dotted names with spaces and capitals.
    const auditActions = async (action) => (await api(B, `/api/company/audit-logs?limit=500&action=${encodeURIComponent(action)}`, { token: legacyOwnerToken })).body.logs.map((log) => log.action);
    const stored = await auditActions('company.member.create');
    check('the exact stored audit action still filters', stored.length > 0 && stored.every((action) => action === 'company.member.create'));
    for (const typed of ['Company Member Create', ' company  member create ', 'member create', 'MEMBER']) {
      const found = await auditActions(typed);
      check(`audit filter finds "${typed}" as it is shown`, found.length >= stored.length
        && found.every((action) => action.includes('member')) && found.includes('company.member.create'));
    }
    await db.collection('audit_logs').insertOne({ companyId: legacyCompanyId, action: 'company.usage_policy.update', timestamp: new Date() });
    const policyActions = await Promise.all(['company usage_policy update', 'usage policy'].map(auditActions));
    check('audit filter treats spaces, dots and underscores alike', policyActions.every((found) => found.length === 1 && found[0] === 'company.usage_policy.update'));
    check('typed regex characters are plain text', (await auditActions('.*member$')).length === 0 && (await auditActions('(')).length === 0);
    const allActions = await auditActions('');
    check('an empty action filter returns every action', allActions.length > stored.length);

    // Address defaults, direct orders and paid order snapshots are independent.
    const staffApi = (path, body, token = staff1Token, method = 'PATCH') =>
      api(B, '/api/pyxis-admin/' + path, { token, method, body });
    const accountPath = `accounts/${acme1UserId}`;
    const bill = { name: 'Finance', line1: 'New billing lane', city: 'Leiden', postal_code: '1234 AB', country: 'nl' };
    const ship = { ...bill, name: 'Warehouse', line1: 'New shipping lane' };
    const profile = { profileVersion: acme1Detail.body.profileVersion, contactName: 'New contact', phone: '+31 123',
      billing: bill, shipping: null, email: 'ignore@example.test', simulationTokens: 100000 };
    check('only staff can edit contact defaults',
      (await staffApi(accountPath + '/profile', profile, acme1Token)).status === 403 &&
      (await staffApi(`accounts/${staff1Id}/profile`, profile)).status === 403);
    check('invalid phone and incomplete defaults fail before saving',
      (await staffApi(accountPath + '/profile', { ...profile, phone: {} })).status === 400 &&
      (await staffApi(accountPath + '/profile', { ...profile, shipping: { line1: 'incomplete' } })).status === 400);
    const added = await staffApi(accountPath + '/profile', profile);
    const defaults = await api(B, '/api/compound-shop/addresses', { token: acme1Token });
    const refreshed = (await api(B, '/api/pyxis-admin/' + accountPath, { token: staff1Token })).body;
    check('billing alone is saved for checkout without changing email, credits or prior orders',
      added.status === 200 && defaults.body.billing?.country === 'NL' && defaults.body.shipping === null &&
      refreshed.account.contact.fullName === 'New contact' && refreshed.account.contact.phone === '+31 123' &&
      refreshed.account.contact.email === 'one@acme.test' && refreshed.account.credits === 54 &&
      refreshed.orders[0].billingContact.address.line1 === '10 Finance St');
    check('stale profile update refused and current version allows shipping to be added',
      (await staffApi(accountPath + '/profile', profile)).status === 409 &&
      (await staffApi(accountPath + '/profile', { ...profile, profileVersion: refreshed.profileVersion, shipping: ship })).status === 200);
    const dest = { addressVersion: refreshed.orders[0].addressVersion, billing: { ...bill, name: 'Accounts' }, shipping: ship,
      status: 'submitted', totalCents: 1, items: [] };
    const orderPath = `orders/${acme1OrderId}/addresses`;
    check('address writes reject customers, incomplete destinations and pending card orders',
      (await staffApi(orderPath, dest, acme1Token)).status === 403 &&
      (await staffApi(orderPath, { ...dest, billing: null })).status === 400 &&
      (await staffApi(`orders/${acme2OrderId}/addresses`, dest)).status === 409);
    const edited = await staffApi(orderPath, dest);
    const afterEdit = await orders.findOne({ _id: acme1OrderId });
    check('paid order corrections keep contacts, line items, money, fulfillment and customer defaults',
      edited.status === 200 && afterEdit.customer.name === 'Accounts' && afterEdit.shipping.address.line1 === ship.line1 &&
      afterEdit.customer.email === storedOrder.customer.email && afterEdit.customer.phone === storedOrder.customer.phone &&
      afterEdit.status === 'paid' && afterEdit.totalCents === storedOrder.totalCents && afterEdit.fulfillmentStatus === 'pending' &&
      JSON.stringify(afterEdit.items) === JSON.stringify(storedOrder.items) &&
      (await api(B, '/api/compound-shop/addresses', { token: acme1Token })).body.billing.name === 'Finance');
    check('a second editor cannot overwrite a newer order address', (await staffApi(orderPath, dest)).status === 409);
    const recorded = await staffApi(accountPath + '/orders', {
      billing: bill, shipping: ship, items: [{ code: 'A01', amountMg: 1, quantity: 2 }], idempotencyKey: 'contact-edit-test',
    }, staff1Token, 'POST');
    const manual = recorded.body.order;
    const corrected = await staffApi(`orders/${manual.orderId}/addresses`, { ...dest, addressVersion: manual.addressVersion });
    check('staff order corrections preserve unpaid status and unpriced amounts',
      corrected.status === 200 && corrected.body.order.status === 'submitted' && corrected.body.order.totalCents === null &&
      corrected.body.order.billingContact.name === 'Accounts' && corrected.body.order.items[0].quantity === 2);
    const changes = await staffAudits.find({ targetUserId: acme1UserId, action: { $in: ['pyxis_admin.account.profile', 'pyxis_admin.order.addresses'] } }).toArray();
    check('audit tracks edits without copying addresses', changes.length === 4 &&
      changes.some(x => x.orderId === manual.orderId) && !JSON.stringify(changes).includes(bill.line1));

    const history = await api(B, '/api/pyxis-admin/' + accountPath, { token: staff1Token });
    check('contact edits never appear as access changes', history.body.recentStatusAudit.length === 2);

    // Shared legacy company safety: deactivating ONE member must NOT disable the shared company or other members!
    const deactivateLegacyMember = await api(B, `/api/pyxis-admin/accounts/${legacyMember1Id.toHexString()}/status`, {
      method: 'PATCH', token: staff1Token, body: { active: false, reason: 'Individual offboarding' },
    });
    check('staff can deactivate one member of a shared legacy company',
      deactivateLegacyMember.status === 200 && deactivateLegacyMember.body.account.active === false);
    const sharedCompanyDoc = await companies.findOne({ companyId: legacyCompanyId });
    check('shared legacy company stays active when one member is deactivated', sharedCompanyDoc?.active !== false);

    const member1Login = await api(B, '/api/signin', {
      method: 'POST', headers: { 'X-Real-IP': '10.0.7.1' }, body: { username: 'legacymember1', password: PASSWORD },
    });
    const member2Login = await api(B, '/api/signin', {
      method: 'POST', headers: { 'X-Real-IP': '10.0.7.1' }, body: { username: 'legacymember2', password: PASSWORD },
    });
    const ownerStillWorks = await api(B, '/api/company/members', { token: legacyOwnerToken });
    check('deactivated shared-company member is blocked while siblings and owner keep working',
      member1Login.status === 403 && member2Login.status === 200 && ownerStillWorks.status === 200);

    // Deactivated Pyxis staff loses access immediately (even while in PYXIS_ADMIN_USER_IDS)
    await users.updateOne({ _id: staff2Id }, { $set: { active: false } });
    check('deactivated Pyxis staff gets 403 on /status and /accounts',
      (await api(B, '/api/pyxis-admin/status', { token: staff2Token })).status === 403
      && (await api(B, '/api/pyxis-admin/accounts', { token: staff2Token })).status === 403);

    await stopServer(serverOpen);
    serverOpen = null;

    // --- Test Group 6: PYXIS_DEMO_MODE=true safety ---
    console.log('\n6. Demo mode (PYXIS_DEMO_MODE=true) fail-closed staff checks:');
    serverDemo = spawnServer({
      port: BASE_PORT + 2,
      uri,
      extraEnv: {
        PYXIS_DEMO_MODE: 'true',
        PYXIS_ADMIN_USER_IDS: staff1Id.toHexString(),
      },
    });
    if (!await waitForHealth(serverDemo.baseUrl)) {
      throw new Error(`Demo server failed to boot:\n${serverDemo.getLog()}`);
    }
    const demoAuthRes = await api(serverDemo.baseUrl, '/api/demo-session', { method: 'POST' });
    const demoModeToken = demoAuthRes.body.token;
    check('demo mode /api/pyxis-admin/status requires auth (401)',
      (await api(serverDemo.baseUrl, '/api/pyxis-admin/status')).status === 401);
    const demoModeStatus = await api(serverDemo.baseUrl, '/api/pyxis-admin/status', { token: demoModeToken });
    check('demo mode /api/pyxis-admin/status returns {isPyxisAdmin: false}',
      demoModeStatus.status === 200 && demoModeStatus.body.isPyxisAdmin === false);
    const demoModeAccounts = await api(serverDemo.baseUrl, '/api/pyxis-admin/accounts', { token: demoModeToken });
    check('demo mode refuses /api/pyxis-admin/accounts with 403',
      demoModeAccounts.status === 403 && demoModeAccounts.body.code === 'DEMO_MODE_DISABLED');

    await stopServer(serverDemo);
    serverDemo = null;
  } finally {
    await stopServer(serverClosed);
    await stopServer(serverOpen);
    await stopServer(serverDemo);
    await mongo.close();
    await memory.stop();
  }

  console.log('\n================================================');
  console.log(`Result: ${passed} passed, ${failed} failed`);
  console.log('================================================');
  assert.equal(failed, 0, `${failed} assertion(s) failed`);
}

main()
  .then(() => import('./account-safety.test.mjs')) // separate server and database, same command
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
