// Older accounts were created unverified and signup no longer mails a link, so sign-in
// refused them forever. Covers asking for a fresh link, its throttling and privacy, and
// using it, against the real server with a local MongoDB and a file instead of a mail host.
//
// Run: bun --cwd=server run test:email-verification
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { VERIFICATION_EMAILS_PER_DAY, claimVerificationEmail, signVerificationToken } from '../utils/emailVerification.js';

const SECRET = 'email_verification_test_secret_32_characters';
const PASSWORD = 'ValidPass1!';
const useNode = process.env.SERVER_RUNTIME === 'node';
const port = 38100 + (process.pid % 500);
const base = `http://127.0.0.1:${port}`;
const workdir = mkdtempSync(path.join(os.tmpdir(), 'pyxis-verify-'));
const outbox = path.join(workdir, 'outbox.jsonl');
const outboxFixture = new URL('./fixtures/mail-outbox.mjs', import.meta.url);

let checks = 0;
const check = (label, condition, detail = '') => {
  assert.ok(condition, `${label} ${JSON.stringify(detail)}`);
  checks += 1;
  console.log(`  PASS ${label}`);
};

const memory = await MongoMemoryServer.create();
const uri = memory.getUri('email_verification');
const mongo = await new MongoClient(uri).connect();
const users = mongo.db().collection('users');
const companies = mongo.db().collection('companies');

let log = '';
const child = spawn(
  useNode ? process.execPath : (process.env.BUN_PATH || `${process.env.HOME}/.bun/bin/bun`),
  [...(useNode ? ['--import', outboxFixture.href] : ['--preload', fileURLToPath(outboxFixture)]), 'index.js'],
  {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env, PORT: String(port), BIND_HOST: '127.0.0.1', MONGODB_URI: uri, JWT_SECRET: SECRET, NODE_ENV: 'test',
      STRIPE_SECRET_KEY: 'sk_test_never_called', FRONTEND_DIST: '', BASE_URL: base, FRONTEND_URL: base,
      PYXIS_DEMO_MODE: 'false', PYXIS_STAGING_MODE: 'false', DEMO_USERNAME: 'demo', TRUST_PROXY: '1',
      MAIL_OUTBOX: outbox, EMAIL_HOST: '127.0.0.1', EMAIL_PORT: '1', EMAIL_USER: 'fixture', EMAIL_PASS: 'fixture', EMAIL_FROM: 'fixture@lab.test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);
child.stdout.on('data', (data) => { log += data; });
child.stderr.on('data', (data) => { log += data; });

const mails = () => (existsSync(outbox) ? readFileSync(outbox, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
const mailsTo = (address) => mails().filter(({ to }) => to === address);
async function until(read, what) {
  for (let i = 0; i < 100; i += 1) {
    if (await read()) return;
    await delay(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

let caller = 0;
async function api(url, { body, token, ip } = {}) {
  caller += 1;
  const started = Date.now();
  const response = await fetch(new URL(url, base), {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'X-Real-IP': ip || `10.2.${caller >> 8}.${caller & 255}`,
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed = text;
  try { parsed = JSON.parse(text); } catch { /* an HTML page */ }
  return { status: response.status, body: parsed, text, ms: Date.now() - started };
}
const request = (identifier, ip) => api('/api/verify-email/request', { body: { identifier }, ip });
const signIn = (username, password = PASSWORD) => api('/api/signin', { body: { username, password } });
const linkIn = (mail) => mail.text.match(/https?:\S+/)[0];

const passwordHash = await bcrypt.hash(PASSWORD, 4);
async function addUser(username, extra = {}) {
  const user = {
    _id: new ObjectId(), username, email: `${username}@lab.test`, password: passwordHash, verified: false,
    companyId: 'lab', companyName: 'Legacy Lab', role: 'member', simulationTokens: 10, createdAt: new Date('2026-01-05'), ...extra,
  };
  for (const key of Object.keys(user)) if (user[key] === undefined) delete user[key];
  await users.insertOne(user);
  return user;
}
const stored = (user) => users.findOne({ _id: user._id });

try {
  console.log(`\nEmail verification links (${useNode ? 'node' : 'bun'} server):`);
  await companies.insertMany([
    { companyId: 'lab', slug: 'lab', name: 'Legacy Lab', active: true },
    { companyId: 'closed', slug: 'closed', name: 'Closed Lab', active: false },
  ]);
  for (let i = 0; ; i += 1) {
    try { if ((await fetch(`${base}/health/db`)).ok) break; } catch { /* booting */ }
    if (i > 200 || child.exitCode !== null) throw new Error('server did not start');
    await delay(200);
  }

  // --- the whole path of a stuck account
  const legacy = await addUser('legacy');
  const wrong = await signIn('legacy', 'NotThePassword1!');
  const nobody = await signIn('nobody', 'NotThePassword1!');
  check('a wrong password does not reveal an unverified account', wrong.status === 401 && wrong.text === nobody.text, [wrong, nobody]);
  const refused = await signIn('legacy');
  check('the right password says the address needs verifying, without ending a session', refused.status === 403 && refused.body.code === 'EMAIL_NOT_VERIFIED', refused);

  const asked = await request('  LEGACY@lab.test ');
  check('a link can be requested without signing in', asked.status === 200, asked);
  check('the answer does not wait for the mail host', asked.ms < 600 && mails().length === 0, asked.ms);
  await until(() => mailsTo('legacy@lab.test').length, 'the verification mail');
  const [mail] = mailsTo('legacy@lab.test');
  check('the mail goes to the stored address and carries the same link in both parts',
    linkIn(mail).startsWith(`${base}/api/verify-email?token=`) && mail.html.includes(linkIn(mail)) && mail.subject.includes('Legacy Lab'), mail.subject);

  const token = new URL(linkIn(mail)).searchParams.get('token');
  check('the link is not a session', (await api('/api/simulation-logs', { token })).status === 401);
  check('the link cannot reset a password', (await api('/api/password-reset/confirm', { body: { token, password: 'Another1!x' } })).status === 400);
  check('the link verifies the account', (await api(linkIn(mail))).status === 200 && (await stored(legacy)).verified === true);
  check('send times are dropped once verified', !('verificationEmailSends' in await stored(legacy)));
  check('opening the link again still succeeds', (await api(linkIn(mail))).status === 200);
  check('the account can sign in', (await signIn('legacy')).status === 200);

  // --- privacy
  await addUser('verified', { verified: true });
  await addUser('disabled', { active: false });
  await addUser('closed', { companyId: 'closed' });
  await addUser('demo');
  await addUser('nomail', { email: undefined });
  await addUser('oldest', { verified: undefined });
  const answers = [];
  for (const name of ['verified', 'disabled', 'closed', 'demo', 'nomail', 'nobody', 'oldest', '.*']) answers.push(await request(name));
  check('every account state gets the same answer', answers.every(({ status, text }) => status === 200 && text === asked.text), answers);
  await until(() => mailsTo('oldest@lab.test').length, 'the mail for an account with no verified field');
  await delay(1000);
  check('only the account that needs a link is mailed', mails().length === 2, mails().map(({ to }) => to));
  check('requests from verified accounts store nothing', !('verificationEmailSends' in await users.findOne({ username: 'verified' })));
  const bad = await Promise.all([{}, { identifier: '' }, { identifier: { $ne: null } }, { identifier: 'x'.repeat(255) }]
    .map((body) => api('/api/verify-email/request', { body })));
  check('missing, object and overlong identifiers are 400', bad.every(({ status }) => status === 400), bad);

  // --- throttling per account, from different addresses
  await addUser('busy');
  const burst = await Promise.all(Array.from({ length: 8 }, () => request('busy')));
  await until(() => mailsTo('busy@lab.test').length, 'the first mail');
  await delay(1000);
  check('a burst from many addresses sends one mail and looks the same', mailsTo('busy@lab.test').length === 1 && burst.every(({ text }) => text === asked.text));

  const start = Date.now();
  const at = (minutes) => claimVerificationEmail(users, capped._id, new Date(start + minutes * 60_000));
  const capped = await addUser('capped');
  check('a second link waits five minutes', await at(0) && !await at(4) && await at(6));
  for (let i = 2; i < VERIFICATION_EMAILS_PER_DAY; i += 1) assert.ok(await at(i * 6));
  check('the daily limit holds after the cooldown', !await at(60) && !await at(23 * 60));
  check('a link is available again a day after the first one', await at(24 * 60 + 1) && (await stored(capped)).verificationEmailSends.length === VERIFICATION_EMAILS_PER_DAY);

  // --- a failed send is not counted
  const unlucky = await addUser('unlucky');
  writeFileSync(`${outbox}.down`, '');
  check('a mail failure gives the same answer', (await request('unlucky')).text === asked.text);
  await until(() => log.includes('Verification email failed'), 'the failed send');
  await until(async () => (await stored(unlucky)).verificationEmailSends?.length === 0, 'the released send');
  rmSync(`${outbox}.down`);
  await request('unlucky');
  await until(() => mailsTo('unlucky@lab.test').length, 'the retried mail');
  check('the user can retry at once after a mail failure', true);

  // --- throttling per caller, apart from the sign-in limit
  const flood = [];
  for (let i = 0; i < 11; i += 1) flood.push((await request(`guess${i}`, '10.9.9.9')).status);
  check('one caller is limited to 10 requests', flood.slice(0, 10).every((status) => status === 200) && flood[10] === 429, flood);
  check('that caller can still sign in', (await api('/api/signin', { ip: '10.9.9.9', body: { username: 'legacy', password: PASSWORD } })).status === 200);

  // --- links that must not verify anything
  const target = await addUser('target');
  const id = String(target._id);
  const refusedLinks = {
    'a session token': jwt.sign({ username: 'target', email: target.email, userId: id }, SECRET),
    'a reset token': jwt.sign({ reset: true, userId: id, email: target.email }, SECRET),
    'another secret': signVerificationToken(target, 'x'.repeat(40)),
    'an expired link': jwt.sign({ purpose: 'verify-email', userId: id, email: target.email, exp: 1 }, SECRET),
    'an old address': signVerificationToken({ ...target, email: 'before@lab.test' }, SECRET),
    'a deleted account': signVerificationToken({ ...target, _id: new ObjectId() }, SECRET),
    'a malformed id': signVerificationToken({ ...target, _id: 'zzz' }, SECRET),
  };
  for (const [label, value] of Object.entries(refusedLinks)) {
    const page = await api(`/api/verify-email?token=${encodeURIComponent(value)}`);
    check(`${label} does not verify`, page.status === 400 && page.text.includes('/auth/sign-in?verifyEmail=1') && (await stored(target)).verified === false, page.status);
  }
  check('a disabled account is not verified by its link',
    (await api(`/api/verify-email?token=${signVerificationToken(await users.findOne({ username: 'disabled' }), SECRET)}`)).status === 400
    && (await users.findOne({ username: 'disabled' })).verified === false);
  check('identifiers, addresses and links stay out of the log', !log.includes('@lab.test') && !log.includes(token));

  console.log(`\nEmail verification: ${checks} checks passed`);
} catch (error) {
  console.error(log.slice(-3000));
  throw error;
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await once(child, 'exit');
  }
  await mongo.close();
  await memory.stop();
  rmSync(workdir, { recursive: true, force: true });
}
