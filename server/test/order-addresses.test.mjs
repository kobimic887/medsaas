// Optional billing/shipping addresses at public signup: validation, private
// storage, no exposure through auth responses, owner-only GET /api/compound-shop/addresses.
// Ephemeral MongoDB only (never Atlas/Stripe).
//
// Run: SERVER_RUNTIME=bun bun server/test/order-addresses.test.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { validateOrderAddresses, validateOptionalOrderAddresses } from '../utils/orderAddresses.js';
import { validatePublicSignupBody } from '../utils/customerSignup.js';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JWT_SECRET = 'order_addresses_test_jwt_secret_at_least_32_chars';
const BUN_PATH = process.env.BUN_PATH || `${process.env.HOME}/.bun/bin/bun`;
const serverRuntime = process.env.SERVER_RUNTIME || 'bun';
const runtimeBin = serverRuntime === 'bun' ? BUN_PATH : process.execPath;
const POLICY = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;

const contact = (over = {}) => ({
  name: ' Ada  Lovelace ', line1: '1 Lab Street', line2: '', city: 'Leiden',
  state: '', postal_code: '2333 CA', country: 'nl', ...over,
});

let passed = 0;
async function test(label, fn) { await fn(); passed += 1; console.log(`  PASS ${label}`); }

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

async function withServer(uri, fn) {
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let logs = '';
  const child = spawn(runtimeBin, ['index.js'], {
    cwd: SERVER_DIR,
    env: {
      ...process.env, MONGODB_URI: uri, JWT_SECRET, ALLOW_PUBLIC_SIGNUP: 'true',
      STRIPE_SECRET_KEY: 'sk_test_fixture_disabled', STRIPE_WEBHOOK_SECRET: 'whsec_fixture_disabled',
      PORT: String(port), BASE_URL: baseUrl, FRONTEND_URL: baseUrl, FRONTEND_DIST: '',
      NODE_ENV: 'test', NVIDIA_MOLMIM_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { logs += d; });
  child.stderr.on('data', (d) => { logs += d; });
  try {
    const deadline = Date.now() + 40000;
    let ready = false;
    while (Date.now() < deadline && !ready) {
      try { ready = (await fetch(`${baseUrl}/health`)).ok; } catch { /* booting */ }
      if (!ready) await new Promise((r) => setTimeout(r, 200));
    }
    if (!ready) throw new Error(`server not healthy\n${logs}`);
    return await fn(baseUrl);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => { const t = setTimeout(() => { child.kill('SIGKILL'); r(); }, 4000); child.once('exit', () => { clearTimeout(t); r(); }); });
  }
}

async function post(url, body, token) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text || 'null') };
}

async function main() {
  console.log('Unit — validateOrderAddresses');
  await test('normalizes whitespace, uppercases ISO2 country, fills optional fields with ""', () => {
    const out = validateOrderAddresses({ billing: contact(), shipping: contact({ country: 'DE' }) });
    assert.deepEqual(out.billing, {
      name: 'Ada Lovelace', line1: '1 Lab Street', line2: '', city: 'Leiden', state: '', postal_code: '2333 CA', country: 'NL',
    });
    assert.equal(out.shipping.country, 'DE');
  });
  await test('throws safe messages for missing, malformed and oversized fields', () => {
    const bad = (billing, shipping = contact()) => {
      try { validateOrderAddresses({ billing, shipping }); } catch (e) { return e.message; }
      return null;
    };
    assert.equal(bad(contact({ name: '' })), 'Billing name is required');
    assert.equal(bad(contact({ country: 'NLD' })), 'Billing country must be a two-letter ISO country code');
    assert.equal(bad(contact({ country: '1x' })), 'Billing country must be a two-letter ISO country code');
    assert.equal(bad(contact({ city: 5 })), 'Billing city is invalid');
    assert.equal(bad(contact({ line1: 'a\u0000b' })), 'Billing address line 1 is invalid');
    assert.match(bad(contact({ line1: 'x'.repeat(201) })), /Billing address line 1 must be 200 characters or fewer/);
    assert.equal(bad(contact(), null), 'Shipping address is required');
    assert.equal(bad(contact(), contact({ postal_code: ' ' })), 'Shipping postal code is required');
    assert.throws(() => validateOrderAddresses(), /Billing address is required/);
  });
  await test('optional variant: blank/absent -> null, partial -> error, complete -> normalized', () => {
    assert.equal(validateOptionalOrderAddresses(undefined), null);
    assert.equal(validateOptionalOrderAddresses({ billing: {}, shipping: contact({ name: '', line1: '', city: '', postal_code: '', country: '' }) }), null);
    assert.throws(() => validateOptionalOrderAddresses({ billing: contact(), shipping: {} }), /Shipping name is required/);
    assert.equal(validateOptionalOrderAddresses({ billing: contact(), shipping: contact() }).billing.country, 'NL');
  });
  await test('signup validator carries addresses and rejects partial ones', () => {
    const base = { username: 'ada_l', email: 'ada@example.com', password: 'StrongPassword1!', organization: 'Lab Co' };
    assert.equal(validatePublicSignupBody(base, POLICY).orderAddresses, null);
    assert.equal(validatePublicSignupBody({ ...base, addresses: { billing: contact(), shipping: contact() } }, POLICY).orderAddresses.shipping.name, 'Ada Lovelace');
    assert.match(validatePublicSignupBody({ ...base, addresses: { billing: contact(), shipping: { name: 'x' } } }, POLICY).error, /^Shipping /);
  });

  const mem = await MongoMemoryServer.create();
  const uri = mem.getUri('order_addresses');
  const mongo = await new MongoClient(uri).connect();
  try {
    console.log('\nServer — signup + GET /api/compound-shop/addresses');
    await withServer(uri, async (base) => {
      const withAddr = { username: 'ada_l', email: 'ada@example.com', password: 'StrongPassword1!', organization: 'Lab Co' };
      let token = '';
      await test('signup with addresses succeeds; response never carries them', async () => {
        const res = await post(`${base}/api/signup`, { ...withAddr, addresses: { billing: contact(), shipping: contact({ line1: '9 Ship Road', country: 'DE' }) } });
        assert.equal(res.status, 200);
        assert.ok(!/orderAddresses|Ship Road|Leiden/.test(res.text), 'signup response must not expose addresses');
        token = res.json.token;
        const stored = await mongo.db().collection('users').findOne({ username: 'ada_l' });
        assert.equal(stored.orderAddresses.billing.city, 'Leiden');
        assert.equal(stored.orderAddresses.shipping.country, 'DE');
      });
      await test('validate-token and signin do not expose saved addresses', async () => {
        const v = await post(`${base}/api/validate-token`, {}, token);
        assert.equal(v.json.valid, true);
        assert.ok(!/orderAddresses|Ship Road|Leiden/.test(v.text));
        const s = await post(`${base}/api/signin`, { username: 'ada_l', password: 'StrongPassword1!' });
        assert.equal(s.status, 200);
        assert.ok(!/orderAddresses|Ship Road|Leiden/.test(s.text));
      });
      await test('GET addresses returns the owner\'s saved {billing, shipping}', async () => {
        const res = await fetch(`${base}/api/compound-shop/addresses`, { headers: { Authorization: `Bearer ${token}` } });
        assert.equal(res.status, 200);
        assert.match(res.headers.get('cache-control') || '', /no-store/);
        const body = await res.json();
        assert.deepEqual(Object.keys(body).sort(), ['billing', 'shipping']);
        assert.equal(body.billing.name, 'Ada Lovelace');
        assert.equal(body.shipping.line1, '9 Ship Road');
        assert.equal(body.shipping.country, 'DE');
        assert.equal(body.billing.updatedAt, undefined);
      });
      await test('GET addresses requires a session (401) and is per-owner', async () => {
        assert.equal((await fetch(`${base}/api/compound-shop/addresses`)).status, 401);
        const other = await post(`${base}/api/signup`, { username: 'bob_b', email: 'bob@example.com', password: 'StrongPassword1!', organization: 'Other Lab' });
        assert.equal(other.status, 200);
        const res = await fetch(`${base}/api/compound-shop/addresses`, { headers: { Authorization: `Bearer ${other.json.token}` } });
        assert.deepEqual(await res.json(), { billing: null, shipping: null });
        const stored = await mongo.db().collection('users').findOne({ username: 'bob_b' });
        assert.equal(stored.orderAddresses, undefined);
      });
      await test('signup stays valid with blank address sections and rejects partial/invalid ones with 400', async () => {
        const blank = { name: '', line1: '', line2: '', city: '', state: '', postal_code: '', country: '' };
        const ok = await post(`${base}/api/signup`, { username: 'cy_c', email: 'cy@example.com', password: 'StrongPassword1!', organization: 'Cy Lab', addresses: { billing: blank, shipping: blank } });
        assert.equal(ok.status, 200);
        const partial = await post(`${base}/api/signup`, { username: 'di_d', email: 'di@example.com', password: 'StrongPassword1!', organization: 'Di Lab', addresses: { billing: contact(), shipping: blank } });
        assert.equal(partial.status, 400);
        assert.equal(partial.json.error, 'Shipping name is required');
        const badCountry = await post(`${base}/api/signup`, { username: 'ed_e', email: 'ed@example.com', password: 'StrongPassword1!', organization: 'Ed Lab', addresses: { billing: contact({ country: 'Netherlands' }), shipping: contact() } });
        assert.equal(badCountry.status, 400);
        assert.equal(await mongo.db().collection('users').countDocuments({ username: { $in: ['di_d', 'ed_e'] } }), 0);
      });
    });
    console.log(`\nPASS: order-addresses (${passed} tests)`);
  } finally {
    await mongo.close();
    await mem.stop();
  }
}

main().catch((err) => { console.error('[order-addresses] FAILED:', err); process.exit(1); });
