// Faults a customer, company admin or staff member hit in the real server:
// crashes on a database error, contact form behind the sign-in gate, sessions and
// orders that follow a reused username, double-charged docks, the monthly cap,
// credits lost on restart, and shared search datasets open to every account.
//
// Run through `bun run test:pyxis-admin` (isolated-signup-and-pyxis-admin.test.mjs
// imports this file) or directly: SERVER_RUNTIME=bun bun test/account-safety.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import Stripe from 'stripe';
import { compoundOrderId } from '../utils/compoundShopOrders.js';

const SECRET = 'account_safety_test_jwt_secret_32_characters';
const WEBHOOK_SECRET = 'whsec_account_safety_fixture';
const PASSWORD = 'ValidPass1!';
const runtime = process.env.SERVER_RUNTIME === 'node' ? process.execPath : (process.env.BUN_PATH || `${process.env.HOME}/.bun/bin/bun`);
const port = 37500 + (process.pid % 500);
const base = `http://127.0.0.1:${port}`;

let checks = 0;
const check = (label, condition, detail = '') => {
  assert.ok(condition, `${label} ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
  checks += 1;
  console.log(`  PASS ${label}`);
};

const memory = await MongoMemoryReplSet.create({
  replSet: { count: 1 },
  instanceOpts: [{ args: ['--setParameter', 'enableTestCommands=1'] }], // failCommand
});
const uri = memory.getUri('account_safety');
const mongo = await new MongoClient(uri).connect();
const db = mongo.db();
const users = db.collection('users');
const companies = db.collection('companies');
const orders = db.collection('compound_orders');

// One local upstream plays the docking service and the search service.
let dockDelay = 0;
let dockStatus = 200;
const upstreamCalls = [];
const upstream = http.createServer((req, res) => {
  req.resume();
  req.on('end', async () => {
    upstreamCalls.push(`${req.method} ${req.url}`);
    const docking = req.url.startsWith('/dock');
    const status = docking ? dockStatus : 200;
    if (docking) await delay(dockDelay);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ pdb: 'ATOM', sdf: 'pose' }));
  });
});
upstream.listen(0, '127.0.0.1');
await once(upstream, 'listening');
const upstreamBase = `http://127.0.0.1:${upstream.address().port}`;

const staffId = new ObjectId();
let child;
let log = '';
async function start() {
  child = spawn(runtime, ['index.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env, PORT: String(port), BIND_HOST: '127.0.0.1', MONGODB_URI: uri, JWT_SECRET: SECRET, NODE_ENV: 'test',
      STRIPE_SECRET_KEY: 'sk_test_never_called', STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, FRONTEND_DIST: '', BASE_URL: base, FRONTEND_URL: base,
      PYXIS_DEMO_MODE: 'false', PYXIS_STAGING_MODE: 'false', DEMO_USERNAME: '', PYXIS_ADMIN_USER_IDS: String(staffId),
      EMAIL_USER: '', EMAIL_PASS: '', CONTACT_RECIPIENT: '',
      ASINEX_DOCKING_API_URL: `${upstreamBase}/dock`, TANIMOTO_API_BASE: `${upstreamBase}/search`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (data) => { log += data; });
  child.stderr.on('data', (data) => { log += data; });
  for (let i = 0; i < 200; i += 1) {
    try { if ((await fetch(`${base}/health`)).ok) return; } catch { /* booting */ }
    if (child.exitCode !== null) break;
    await delay(200);
  }
  throw new Error(`server did not start:\n${log}`);
}
const running = () => child.exitCode === null && child.signalCode === null;

let caller = 0;
async function api(path, { method = 'GET', token, body } = {}) {
  caller += 1;
  try {
    const response = await fetch(base + path, {
      method,
      headers: {
        'X-Real-IP': `10.1.${caller >> 8}.${caller & 255}`,
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    const text = await response.text();
    try { return { status: response.status, body: JSON.parse(text) }; } catch { return { status: response.status, body: text }; }
  } catch (error) { return { status: 0, body: error.message }; }
}

const passwordHash = await bcrypt.hash(PASSWORD, 4);
async function addUser(username, companyId, extra = {}) {
  const user = {
    _id: new ObjectId(), username, usernameLower: username, email: `${username}@lab.test`, emailLower: `${username}@lab.test`,
    password: passwordHash, verified: true, active: true, role: 'member', simulationTokens: 10, createdAt: new Date(),
    ...(companyId && { companyId, companyName: companyId }), ...extra,
  };
  await users.insertOne(user);
  const token = jwt.sign({ username, email: user.email, userId: String(user._id), companyId: companyId || null, role: user.role }, SECRET);
  return { ...user, token };
}
const credits = async (username) => (await users.findOne({ username })).simulationTokens;
const failNext = (failCommands, times, data) => mongo.db('admin').command({
  configureFailPoint: 'failCommand', mode: { times }, data: { failCommands, ...data },
});
const stopFailing = () => mongo.db('admin').command({ configureFailPoint: 'failCommand', mode: 'off' });
const dock = (token, pdbid, smiles) => api('/api/simulation?includeResult=false', { method: 'POST', token, body: { pdbid, smiles } });

try {
  console.log('\nAccount, credit and order safety (real server):');
  await companies.insertMany(['co-a', 'co-b', 'co-cap'].map((id) => ({ companyId: id, slug: id, name: id, active: true })));
  await start();
  const owner = await addUser('owner', 'co-a', { role: 'owner' });
  const staff = await addUser('staff', 'co-b', { _id: staffId });
  const john = await addUser('john', 'co-a');

  // --- errors must answer, not end the process
  await users.insertOne({ username: 'nohash', email: 'nohash@lab.test', verified: true, active: true });
  check('an account without a password hash gets 401', (await api('/api/signin', { method: 'POST', body: { username: 'nohash', password: 'x' } })).status === 401);
  for (const [path, body] of [
    ['/api/signin', { username: 'john', password: PASSWORD }],
    ['/api/password-reset/request', { email: 'john' }],
    ['/api/validate-token', {}],
  ]) {
    await failNext(['find'], 1, { errorCode: 13, namespace: 'account_safety.users' });
    const result = await api(path, { method: 'POST', token: john.token, body });
    await stopFailing();
    check(`${path} answers 500 to a database error and the server stays up`, result.status === 500 && running(), result);
  }

  // --- contact form
  const contact = { name: 'Visitor', subject: 'Hello', message: 'Question', recipientEmail: 'v@lab.test' };
  const sent = await api('/api/send-email', { method: 'POST', body: contact });
  // No mail account is configured here: reaching that answer proves the route ran.
  check('a signed-out visitor reaches the contact form', sent.status === 500 && sent.body.error === 'Email destination is not configured', sent);
  check('contact fields must be text', (await api('/api/send-email', { method: 'POST', body: { ...contact, name: { a: 1 } } })).status === 400);

  // --- tokens
  const script = '<script>alert(1)</script>';
  const { signVerificationToken } = await import('../utils/emailVerification.js');
  const scripted = await addUser(script, null, { email: 'x@lab.test', verified: false, companyName: script });
  const page = await api(`/api/verify-email?token=${signVerificationToken(scripted, SECRET)}`);
  check('the verification page escapes the account and company names', page.status === 200 && !page.body.toLowerCase().includes('<script>alert'), page);
  const resetToken = jwt.sign({ reset: true, userId: String(john._id), email: john.email, username: 'john' }, SECRET);
  check('a password-reset token is not a session', (await api('/api/compound-searches', { token: resetToken })).status === 401
    && (await api('/api/validate-token', { method: 'POST', token: resetToken })).body.valid === false);
  const { passwordVersionTag } = await import('../utils/customerSignup.js');
  const link = jwt.sign({ reset: true, userId: String(john._id), email: john.email, username: 'john', pwv: passwordVersionTag(passwordHash) }, SECRET);
  const resets = await Promise.all(['FirstPass1!', 'SecondPass1!'].map((password) =>
    api('/api/password-reset/confirm', { method: 'POST', body: { token: link, password } })));
  check('one reset link sets one password', resets.filter(({ status }) => status === 200).length === 1
    && resets.filter(({ status }) => status === 400).length === 1, resets);
  check('the reset ends the session opened before it', (await api('/api/compound-searches', { token: john.token })).status === 401);
  const chosen = resets[0].status === 200 ? 'FirstPass1!' : 'SecondPass1!';
  john.token = (await api('/api/signin', { method: 'POST', body: { username: 'john', password: chosen } })).body.token;

  // --- shared search datasets
  const before = upstreamCalls.length;
  const writes = await Promise.all([
    api('/tanimoto/v1/datasets/1', { method: 'DELETE', token: owner.token }),
    api('/tanimoto/v1/upload', { method: 'POST', token: john.token, body: {} }),
  ]);
  check('customers cannot delete or upload shared search datasets', writes.every(({ status }) => status === 403) && upstreamCalls.length === before, writes);
  check('staff still can', (await api('/tanimoto/v1/datasets/1', { method: 'DELETE', token: staff.token })).status === 200);
  await api('/tanimoto/v1/datasets/..%2F..%2Fadmin', { token: john.token });
  check('a dataset id cannot change the upstream path', !upstreamCalls.some((call) => call.endsWith('/admin') && !call.includes('/v1/datasets/')), upstreamCalls);

  // --- docking credits
  dockDelay = 500;
  const twice = await Promise.all([dock(john.token, '1cx7', 'CCO'), dock(john.token, '1cx7', 'CCO')]);
  check('a double submit docks once, costs one credit and returns one run', twice.every(({ status }) => status === 200)
    && twice[0].body.simulationKey === twice[1].body.simulationKey && await credits('john') === 9
    && upstreamCalls.filter((call) => call.startsWith('POST /dock')).length === 1, twice);
  check('query objects are refused', (await dock(john.token, { $ne: 1 }, { $ne: 1 })).status === 400 && await credits('john') === 9);
  dockStatus = 500;
  const failures = await Promise.all([dock(john.token, '1cx7', 'CCN'), dock(john.token, '1cx7', 'CCN')]);
  check('a failed dock releases the waiting one and refunds both', failures.every(({ status }) => status >= 500) && await credits('john') === 9, failures);
  dockStatus = 200;
  const usage = async (companyId) => (await companies.findOne({ companyId })).monthlyUsage.simulationsRun;
  check('failed docks do not count towards the monthly usage', await usage('co-a') === 1, await usage('co-a'));

  await companies.updateOne({ companyId: 'co-cap' }, { $set: { usagePolicy: { monthlySimulationCap: 2, defaultSimulationTokensPerUser: 5 } } });
  const capped = await addUser('capped', 'co-cap');
  const burst = await Promise.all([1, 2, 3, 4, 5].map((n) => dock(capped.token, '1cx7', 'C'.repeat(n))));
  check('requests in progress cannot pass the monthly cap', burst.filter(({ status }) => status === 200).length === 2
    && burst.filter(({ status }) => status === 403).length === 3 && await credits('capped') === 8 && await usage('co-cap') === 2, burst);
  await companies.insertOne({ companyId: 'co-one', slug: 'co-one', name: 'co-one', active: true, usagePolicy: { monthlySimulationCap: 1, defaultSimulationTokensPerUser: 5 } });
  const single = await addUser('single', 'co-one');
  const firstRun = dock(single.token, '1cx7', 'CCO');
  await delay(250); // the first run holds the only place under the cap
  const staggered = [await dock(single.token, '1cx7', 'CCO'), await firstRun];
  check('a later identical submit gets the saved result even when the cap is used up', staggered.every(({ status }) => status === 200)
    && staggered[0].body.simulationKey === staggered[1].body.simulationKey && await credits('single') === 9 && await usage('co-one') === 1, staggered);
  const reopened = await api('/api/simulation?pdbid=1cx7&smiles=CCO', { token: single.token });
  check('a saved result still opens by GET at the cap', reopened.status === 200 && await credits('single') === 9, reopened);
  check('a new pair is still refused at the cap', (await dock(single.token, '1cx7', 'CCC')).status === 403 && await credits('single') === 9);

  // --- company admin numbers
  const member = (body) => api('/api/company/members/john', { method: 'PATCH', token: owner.token, body });
  const blanks = await Promise.all([null, '', [], true, -1, 1e300, 0.5, 2.7].map((simulationTokens) => member({ simulationTokens })));
  check('a blank or unusable credit balance is refused, not saved as 0', blanks.every(({ status }) => status === 400) && await credits('john') === 9, blanks);
  const issue = (simulationTokens) => api('/api/issueSimulationTokens', { method: 'POST', token: owner.token, body: { username: 'john', simulationTokens } });
  check('setting 0 credits sets 0, not the default 50', (await issue(0)).status === 200 && await credits('john') === 0);
  check('text and negative balances never grant the default', (await issue('abc')).status === 400 && (await issue(-3)).status === 400 && await credits('john') === 0);
  const policy = (body) => api('/api/company/usage-policy', { method: 'PATCH', token: owner.token, body });
  check('a cap below 1 is refused instead of meaning unlimited', (await policy({ monthlySimulationCap: 0.5 })).status === 400);
  check('fractions are refused, not rounded', (await policy({ monthlySimulationCap: 2.7 })).status === 400 && (await policy({ defaultSimulationTokensPerUser: 2.7 })).status === 400);
  check('a blank default balance is refused', (await policy({ defaultSimulationTokensPerUser: null })).status === 400);
  check('valid policy still saves', (await policy({ monthlySimulationCap: 100, defaultSimulationTokensPerUser: 5 })).body.usagePolicy?.monthlySimulationCap === 100);

  // --- a removed member's username is reused
  const address = { line1: 'Old home 1', city: 'Leiden', country: 'NL' };
  const johnOwner = { username: 'john', companyId: 'co-a' };
  const oldOrder = {
    _id: compoundOrderId(johnOwner, 'old'), ...johnOwner, userId: String(john._id), status: 'paid', orderMethod: 'stripe', currency: 'usd', totalCents: 100,
    items: [], customer: { name: 'Old John', address }, shipping: { name: 'Old John', address }, createdAt: new Date(),
  };
  await orders.insertOne(oldOrder);
  check('a member reads their own order', (await api('/api/compound-shop/orders', { token: john.token })).body.orders?.length === 1);
  check('a member is removed', (await api('/api/company/members/john', { method: 'DELETE', token: owner.token })).status === 200);
  const nextJohn = await addUser('john', 'co-a');
  check('the removed member\'s session does not open the new account', (await api('/api/compound-searches', { token: john.token })).status === 403
    && (await api('/api/validate-token', { method: 'POST', token: john.token })).body.valid === false);
  check('the new account does not see the old order or address', (await api('/api/compound-shop/orders', { token: nextJohn.token })).body.orders?.length === 0
    && (await api(`/api/compound-shop/orders/${oldOrder._id}`, { token: nextJohn.token })).status === 404);
  const staffView = await api(`/api/pyxis-admin/accounts/${nextJohn._id}`, { token: staff.token });
  check('staff do not see it on the new account either', staffView.status === 200 && staffView.body.orders.length === 0 && staffView.body.orderSummary.totalOrders === 0, staffView.body);
  await users.deleteOne({ _id: nextJohn._id });
  const otherJohn = await addUser('john', 'co-b');
  check('another company\'s john sees none of the old simulations', (await api('/api/simulation-logs', { token: otherJohn.token })).body.length === 0);
  const queue = await api('/api/pyxis-admin/orders', { token: staff.token });
  const queued = queue.body.orders?.find(({ orderId }) => orderId === oldOrder._id);
  check('the staff queue does not give the order to another customer', queued?.account.userId === null && queued.account.email === null
    && queued.account.companyId === 'co-a', queued?.account);

  // --- accounts without a company
  const solo = await addUser('solo', null);
  const soloOwner = { username: 'solo', companyId: '' };
  const soloOrder = {
    _id: compoundOrderId(soloOwner, 'solo'), ...soloOwner, userId: String(solo._id), status: 'awaiting_payment', fulfillmentStatus: 'pending', currency: 'usd', totalCents: 38800,
    items: [], createdAt: new Date(),
  };
  await orders.insertOne(soloOrder);
  const stripe = new Stripe('sk_test_signing_only');
  // Stripe drops metadata keys whose value is an empty string.
  const payload = JSON.stringify({ id: 'evt_solo', object: 'event', type: 'checkout.session.completed', data: { object: {
    id: 'cs_test_accountsafety01', object: 'checkout.session', mode: 'payment', status: 'complete', payment_status: 'paid', amount_total: 38800, currency: 'usd',
    client_reference_id: soloOrder._id, metadata: { purchaseType: 'pyxis_compounds', orderId: soloOrder._id, username: 'solo', userId: String(solo._id) },
    customer_details: { name: 'Solo', email: 'solo@lab.test', address },
  } } });
  const sendWebhook = async (body) => fetch(`${base}/stripe/webhook`, { method: 'POST', body, headers: {
    'Content-Type': 'application/json', 'Stripe-Signature': await stripe.webhooks.generateTestHeaderStringAsync({ payload: body, secret: WEBHOOK_SECRET }),
  } });
  const webhook = await sendWebhook(payload);
  check('a paid order without a company is marked paid', webhook.status === 200 && (await orders.findOne({ _id: soloOrder._id })).status === 'paid');
  const creditPack = (id, userId) => JSON.stringify({ id: `evt_${id}`, object: 'event', type: 'checkout.session.completed', data: { object: {
    id: `cs_test_${id}`, object: 'checkout.session', mode: 'payment', status: 'complete', payment_status: 'paid', amount_total: 100, currency: 'usd',
    metadata: { purchaseType: 'plan_tokens', plan: 'Standard', credits: '7', username: 'solo', userId },
  } } });
  const wrongHolder = await sendWebhook(creditPack('reusedname01', String(new ObjectId())));
  check('bought credits never go to a new holder of the username', wrongHolder.status >= 500 && await credits('solo') === 10, wrongHolder.status);
  const rightHolder = await sendWebhook(creditPack('samebuyer01', String(solo._id)));
  check('bought credits reach the buyer', rightHolder.status === 200 && await credits('solo') === 17, rightHolder.status);
  const contactCard = { name: 'Solo', line1: 'New lane 1', city: 'Leiden', postal_code: '1234 AB', country: 'NL' };
  const paidOrder = (await api(`/api/pyxis-admin/orders/${soloOrder._id}`, { token: staff.token })).body.order;
  const corrected = await api(`/api/pyxis-admin/orders/${soloOrder._id}/addresses`, {
    method: 'PATCH', token: staff.token, body: { addressVersion: paidOrder.addressVersion, billing: contactCard, shipping: contactCard },
  });
  check('staff can correct its address', corrected.status === 200, corrected);

  // --- public molecule list
  await db.collection('mol_price').insertMany(Array.from({ length: 300 }, (_, i) => ({ ASINEX_ID: `A${i}` })));
  const lists = await Promise.all(['limit=0', 'limit=abc', 'limit=99999', 'skip=-1'].map((query) => api(`/api/mol-price?${query}`)));
  check('the public molecule list is always bounded', lists.every(({ status, body }) => status === 200 && body.molecules.length <= 100), lists.map(({ status, body }) => [status, body.count]));

  // --- malformed bodies are the caller's mistake (400), not an outage
  const badPlan = await api('/create-checkout-session-onetime', { method: 'POST', token: owner.token, body: { planName: 'constructor' } });
  check('an inherited property name is not a plan', badPlan.body?.code === 'CATALOG_RETIRED', badPlan);
  const badFold = await api('/api/folding-history', { method: 'POST', token: owner.token, body: {
    name: 'x', structures: [{ text: 'ATOM' }], request: { entities: [null] },
  } });
  check('a prediction with a malformed entity is a 400', badFold.status === 400, badFold);

  // --- database failover: one ping fails while many requests arrive
  await delay(15500); // the last successful ping is reused for 15 s
  await failNext(['ping'], 1, { errorCode: 189 });
  const during = await Promise.all(Array.from({ length: 12 }, () => api('/api/simulation-logs', { token: owner.token })));
  await stopFailing();
  check('one failed ping does not fail the other requests', during.every(({ status }) => status === 200), during.map(({ status }) => status));

  // --- restart during paid work
  dockDelay = 30000;
  await companies.updateOne({ companyId: 'co-cap' }, { $set: { 'usagePolicy.monthlySimulationCap': 10 } });
  const interrupted = dock(capped.token, '2abc', 'CCCCCC');
  for (let i = 0; i < 50 && await credits('capped') !== 7; i += 1) await delay(100);
  check('the interrupted dock was charged', await credits('capped') === 7 && await usage('co-cap') === 3);
  child.kill('SIGTERM');
  const [code] = await once(child, 'exit');
  await interrupted;
  check('a restart refunds the credit and the monthly run', code === 0 && await credits('capped') === 8 && await usage('co-cap') === 2, `exit ${code}`);
  await start();
  const stopping = Date.now();
  child.kill('SIGTERM');
  await once(child, 'exit');
  check('an idle server stops at once', Date.now() - stopping < 2500, `${Date.now() - stopping} ms`);
  console.log(`\nAccount safety: ${checks} checks passed`);
} catch (error) {
  console.error(log.slice(-3000));
  throw error;
} finally {
  if (child && running()) child.kill('SIGKILL');
  upstream.closeAllConnections();
  upstream.close();
  await mongo.close();
  await memory.stop();
}
