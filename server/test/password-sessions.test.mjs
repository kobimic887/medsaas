// A password change or reset ends every other session of that account, on the real
// server against an ephemeral MongoDB (never Atlas, no email, no Stripe calls).
//
// Run: bun --cwd=server run test:password-sessions
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { passwordVersionTag, sessionPasswordIsCurrent } from '../utils/customerSignup.js';

const SECRET = 'password_sessions_test_jwt_secret_32_chars';
const FIRST = 'FirstPass1!';
const SECOND = 'SecondPass1!';
const THIRD = 'ThirdPass1!';
const runtime = process.env.SERVER_RUNTIME === 'node' ? process.execPath : (process.env.BUN_PATH || `${process.env.HOME}/.bun/bin/bun`);

let checks = 0;
const check = (label, condition, detail = '') => {
  assert.ok(condition, `${label} ${JSON.stringify(detail)}`);
  checks += 1;
  console.log(`  PASS ${label}`);
};

const port = await new Promise((resolve) => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => {
    const free = probe.address().port;
    probe.close(() => resolve(free));
  });
});
const base = `http://127.0.0.1:${port}`;

let memory;
let mongo;
let child;
let log = '';
let caller = 0;

async function api(path, { method = 'GET', token, body } = {}) {
  caller += 1; // a new address each time, so the sign-in rate limit stays out of the way
  const response = await fetch(base + path, {
    method,
    headers: {
      'X-Real-IP': `10.2.${caller >> 8}.${caller & 255}`,
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await response.text();
  try { return { status: response.status, body: JSON.parse(text) }; } catch { return { status: response.status, body: text }; }
}
const signIn = (username, password) => api('/api/signin', { method: 'POST', body: { username, password } });
const change = (token, body) => api('/api/change-password', { method: 'POST', token, body });
const validate = (token) => api('/api/validate-token', { method: 'POST', token });
const search = (token) => api('/api/compound-searches', { token });
const members = (token) => api('/api/company/members', { token });
const dead = async (token) => (await search(token)).status === 401 && (await validate(token)).body.valid === false;
const alive = async (token) => (await search(token)).status === 200 && (await validate(token)).body.valid === true;

try {
  console.log('\nPassword changes end other sessions (real server):');

  // --- rule for sessions issued before the tag existed
  const changedAt = new Date('2026-01-01T00:00:10.500Z');
  const second = changedAt.getTime() / 1000;
  check('an untagged session survives until the password changes', sessionPasswordIsCurrent({ iat: 1 }, { password: 'h' }));
  check('an untagged session is judged by its issue time',
    !sessionPasswordIsCurrent({ iat: Math.floor(second) }, { password: 'h', passwordChangedAt: changedAt })
    && !sessionPasswordIsCurrent({}, { password: 'h', passwordChangedAt: changedAt })
    && sessionPasswordIsCurrent({ iat: Math.ceil(second) }, { password: 'h', passwordChangedAt: changedAt }));

  memory = await MongoMemoryServer.create();
  const uri = memory.getUri('password_sessions');
  mongo = await new MongoClient(uri).connect();
  const users = mongo.db().collection('users');
  await mongo.db().collection('companies').insertOne({ companyId: 'co-a', slug: 'co-a', name: 'Co A', active: true });
  const hash = await bcrypt.hash(FIRST, 4);
  const user = (username, extra = {}) => ({
    _id: new ObjectId(), username, usernameLower: username, email: `${username}@lab.test`, emailLower: `${username}@lab.test`,
    password: hash, verified: true, active: true, role: 'member', companyId: 'co-a', companyName: 'Co A', simulationTokens: 5, createdAt: new Date(), ...extra,
  });
  const olga = user('olga', { role: 'owner' });
  await users.insertMany([olga, user('mia'), user('invited', { mustChangePassword: true }), user('demo')]);

  child = spawn(runtime, ['index.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env, PORT: String(port), BIND_HOST: '127.0.0.1', MONGODB_URI: uri, JWT_SECRET: SECRET, NODE_ENV: 'test',
      STRIPE_SECRET_KEY: 'sk_test_never_called', STRIPE_WEBHOOK_SECRET: '', FRONTEND_DIST: '', BASE_URL: base, FRONTEND_URL: base,
      PYXIS_DEMO_MODE: 'false', PYXIS_STAGING_MODE: 'false', DEMO_USERNAME: 'demo', ALLOW_PUBLIC_SIGNUP: 'true',
      PYXIS_ADMIN_USER_IDS: '', EMAIL_USER: '', EMAIL_PASS: '', CONTACT_RECIPIENT: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (data) => { log += data; });
  child.stderr.on('data', (data) => { log += data; });
  let up = false;
  for (let i = 0; i < 200 && !up && child.exitCode === null; i += 1) {
    try { up = (await fetch(`${base}/health`)).ok; } catch { await delay(200); }
  }
  assert.ok(up, 'server did not start');

  // --- authenticated change
  const laptop = (await signIn('olga', FIRST)).body.token;
  const phone = (await signIn('olga', FIRST)).body.token;
  const claims = { username: 'olga', email: olga.email, userId: String(olga._id), companyId: 'co-a', role: 'owner' };
  const untagged = jwt.sign(claims, SECRET, { expiresIn: '1h' }); // as the previous build issued them
  const mia = (await signIn('mia', FIRST)).body.token;
  check('sessions work before the change, untagged ones included', await alive(laptop) && await alive(phone) && await alive(untagged)
    && (await members(phone)).status === 200);
  const seen = await validate(laptop);
  check('validate-token never returns the password hash', seen.body.user.username === 'olga' && !('password' in seen.body.user), seen.body);

  const typo = await change(laptop, { currentPassword: 'WrongPass1!', newPassword: SECOND });
  check('a wrong current password is a 400 and ends nothing', typo.status === 400 && !typo.body.token && await alive(phone), typo);

  const changed = await change(laptop, { currentPassword: FIRST, newPassword: SECOND });
  const renewed = changed.body.token;
  check('a change returns a new session', changed.status === 200 && typeof renewed === 'string', changed);
  check('the device that changed the password stays signed in, admin access included', await alive(renewed) && (await members(renewed)).status === 200);
  const { iat, exp, pwv, ...kept } = jwt.decode(renewed);
  const { iat: _iat, exp: _exp, pwv: oldTag, ...before } = jwt.decode(laptop);
  assert.deepEqual(kept, before);
  check('the new session is the same account with a new tag', exp > iat && pwv && pwv !== oldTag);
  check('other devices are signed out', await dead(phone));
  check('admin routes refuse a revoked session with 401, not 403', (await members(phone)).status === 401);
  check('the token used for the change is dead too', await dead(laptop));
  check('untagged sessions issued earlier are dead too', await dead(untagged) && (await members(untagged)).status === 401);
  check('a revoked session cannot change the password again', (await change(phone, { currentPassword: SECOND, newPassword: THIRD })).status === 401);
  check('other accounts are untouched', await alive(mia));
  check('only the new password signs in', (await signIn('olga', FIRST)).status === 401 && await alive((await signIn('olga', SECOND)).body.token));

  // --- reset link
  const { password: stored } = await users.findOne({ _id: olga._id });
  const link = jwt.sign({ reset: true, userId: String(olga._id), email: olga.email, username: 'olga', pwv: passwordVersionTag(stored) }, SECRET, { expiresIn: '30m' });
  check('a reset link is not a session, though it carries the same tag', await dead(link));
  const reset = await api('/api/password-reset/confirm', { method: 'POST', body: { token: link, password: THIRD } });
  check('a reset signs every device out and hands out no session', reset.status === 200 && !reset.body.token && await dead(renewed), reset);
  check('the new password signs in after a reset', await alive((await signIn('olga', THIRD)).body.token));

  // --- two changes at once
  const pair = await Promise.all([(await signIn('mia', FIRST)).body.token, mia].map((token, index) =>
    change(token, { currentPassword: FIRST, newPassword: [SECOND, THIRD][index] })));
  const winners = pair.filter(({ status }) => status === 200);
  check('of two simultaneous changes one wins and its session lives', winners.length === 1 && await alive(winners[0].body.token)
    && pair.every(({ status }) => [200, 400, 401, 409].includes(status)), pair);

  // --- first sign-in with a temporary password
  const temporary = (await signIn('invited', FIRST)).body.token;
  const first = await change(temporary, { newPassword: SECOND });
  check('replacing a temporary password follows the same rule', first.status === 200 && await alive(first.body.token) && await dead(temporary), first);

  // --- the other places that issue sessions
  const signup = await api('/api/signup', { method: 'POST', body: {
    username: 'walkin', password: FIRST, email: 'walkin@lab.test', organization: 'Walk-in Lab',
  } });
  check('a signup session is tagged', signup.status === 200 && Boolean(jwt.decode(signup.body.token).pwv) && await alive(signup.body.token), signup);
  const demo = (await api('/api/demo-session', { method: 'POST' })).body.token;
  check('a demo session is tagged and still cannot change the password', Boolean(jwt.decode(demo).pwv) && await alive(demo)
    && (await change(demo, { currentPassword: FIRST, newPassword: SECOND })).status === 403);

  console.log(`\nPassword sessions: ${checks} checks passed`);
} catch (error) {
  console.error(log.slice(-3000));
  throw error;
} finally {
  child?.kill('SIGKILL');
  await mongo?.close();
  await memory?.stop();
}
