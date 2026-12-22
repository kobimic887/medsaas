// Runs the real server and the built client against an in-memory MongoDB and a
// local stub, and gives each flow a clean browser. A flow fails on any page
// error, unexpected failed request or outside connection, not only on its own
// assertions, and leaves a screenshot and a log in e2e/artifacts/.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PASSWORD, seed } from './seed.mjs';
import { startStub } from './stub.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'client/dist');
const ARTIFACTS = path.join(ROOT, 'e2e/artifacts');
const BUN = process.env.BUN_PATH || 'bun';
// The installed Chrome. E2E_BROWSER names another Playwright channel (msedge) or
// the full path of a Chromium-based browser, for a machine without Chrome.
const onMac = Object.entries({ chrome: 'Google Chrome', msedge: 'Microsoft Edge', 'msedge-beta': 'Microsoft Edge Beta' })
  .find(([, name]) => existsSync(`/Applications/${name}.app`))?.[0];
const chosen = process.env.E2E_BROWSER || onMac || 'chrome';
const BROWSER = path.isAbsolute(chosen) ? { executablePath: chosen } : { channel: chosen };
const WEBHOOK_SECRET = 'whsec_browser_flows';
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
export const TIMEOUT = 15_000;

const serverRequire = createRequire(path.join(ROOT, 'server/package.json'));
const { MongoClient, ObjectId } = serverRequire('mongodb');
const { MongoMemoryReplSet } = serverRequire('mongodb-memory-server');
const bcrypt = serverRequire('bcryptjs');

async function freePort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

/** Repeats `read` until it returns something truthy; for stored state, which has no event to wait on. */
export async function until(read, what, timeout = TIMEOUT) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await delay(50);
  }
}

export async function startApp() {
  if (!existsSync(path.join(DIST, 'index.html'))) throw new Error('client/dist is missing. Run `bun run build` first.');
  await rm(ARTIFACTS, { recursive: true, force: true });
  await mkdir(ARTIFACTS, { recursive: true });
  const closers = [];
  const close = async () => { for (const closer of closers.splice(0).reverse()) await closer().catch(() => {}); };
  try {
    // The server runs in an empty folder, and the guard hides .env files from it.
    const workdir = await mkdtemp(path.join(os.tmpdir(), 'pyxis-e2e-'));
    closers.push(() => rm(workdir, { recursive: true, force: true }));
    const blockedLog = path.join(workdir, 'blocked.log');
    writeFileSync(blockedLog, '');

    const mongod = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
    closers.push(() => mongod.stop());
    const uri = mongod.getUri('pyxis_e2e');
    const mongo = await new MongoClient(uri).connect();
    closers.push(() => mongo.close());
    const db = mongo.db('pyxis_e2e');
    const { staffUserId } = await seed(db, { ObjectId, hashPassword: (value) => bcrypt.hash(value, 4) });

    const stub = await startStub({ webhookSecret: WEBHOOK_SECRET });
    closers.push(stub.close);

    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    let log = '';
    const child = spawn(BUN, ['--preload', path.join(ROOT, 'e2e/server-guard.mjs'), path.join(ROOT, 'server/index.js')], {
      cwd: workdir,
      // Named one by one: nothing from the developer's shell may configure the server.
      env: {
        PATH: process.env.PATH, HOME: workdir, NODE_ENV: 'test',
        PORT: String(port), BIND_HOST: '127.0.0.1', FRONTEND_DIST: DIST, BASE_URL: origin, FRONTEND_URL: origin,
        MONGODB_URI: uri, JWT_SECRET: 'browser_flows_signing_secret_at_least_32_chars',
        STRIPE_SECRET_KEY: 'sk_test_browser_flows', STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
        ALLOW_PUBLIC_SIGNUP: 'true', PYXIS_ADMIN_USER_IDS: staffUserId,
        STOCK_SEARCH_BASE: stub.origin, STOCK_SEARCH_DATASET_NAME: 'Stock compounds (Anna export)',
        MACROCYCLE_SEARCH_BASE: stub.origin, OWNED_SEARCH_BASE: stub.origin, TANIMOTO_API_BASE: stub.origin,
        LINK_FRAGMENTS_BASE: stub.origin, SDF_CONVERTER_URL: `${stub.origin}/convertSTR`,
        E2E_STUB_URL: stub.origin, E2E_BLOCKED_LOG: blockedLog,
        HTTP_PROXY: stub.origin, HTTPS_PROXY: stub.origin, NO_PROXY: '127.0.0.1,localhost',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (data) => { log += data; });
    child.stderr.on('data', (data) => { log += data; });
    closers.push(async () => {
      if (child.exitCode !== null || child.signalCode) return;
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(timer);
    });
    await until(async () => {
      if (child.exitCode !== null) throw new Error(`The server stopped while starting:\n${log}`);
      return fetch(`${origin}/health/db`).then((response) => response.ok, () => false);
    }, 'the server to start', 40_000).catch((error) => { throw new Error(`${error.message}\n${log}`); });

    const browser = await chromium.launch({ ...BROWSER, args: ['--enable-unsafe-swiftshader', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
    closers.push(() => browser.close());

    return {
      browser, db, stub, origin, close, sessions: new Map(),
      outside: () => [...stub.problems.splice(0), ...takeLines(blockedLog)],
      serverLog: () => log,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

function takeLines(file) {
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  writeFileSync(file, '');
  return lines.map((line) => `the server tried to reach ${line}`);
}

export async function signIn(page, username, password = PASSWORD) {
  await page.getByLabel('Email or username').fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
}

/** One browser visitor. `as` starts it signed in; each account signs in through the form once per run. */
async function openVisitor(app, { as, width = 1440, height = 900 } = {}) {
  let storageState;
  if (as) {
    if (!app.sessions.has(as)) {
      const first = await openVisitor(app);
      await first.page.goto('/auth/sign-in');
      await signIn(first.page, as);
      await first.page.getByRole('heading', { name: 'Find compounds' }).waitFor();
      app.sessions.set(as, await first.context.storageState());
      await first.context.close();
      if (first.problems.length) throw new Error(`Signing in as ${as}:\n${first.problems.join('\n')}`);
    }
    storageState = app.sessions.get(as);
  }
  const context = await app.browser.newContext({
    baseURL: app.origin, storageState, viewport: { width, height }, serviceWorkers: 'block', reducedMotion: 'reduce',
  });
  context.setDefaultTimeout(TIMEOUT);
  const problems = [];
  const expected = [];
  const local = (url) => [app.origin, app.stub.origin].includes(new URL(url).origin.replace(/^ws/, 'http'));
  // Routes miss WebSockets and later redirect hops; both are caught separately below.
  await context.routeWebSocket((url) => !local(url), (socket) => {
    problems.push(`the page tried to open ${socket.url()}`);
    return socket.close();
  });
  await context.route((url) => /^https?:$/.test(url.protocol) && !local(url), (route) => {
    problems.push(`the page tried to reach ${route.request().url()}`);
    return route.abort();
  });
  // Docking results draw their ligands as PubChem pictures. Answer those here.
  await context.route(/^https:\/\/pubchem\.ncbi\.nlm\.nih\.gov\/.*\/PNG\?/, (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }));
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(`uncaught page error: ${error.stack || error}`));
  page.on('response', (response) => {
    if (response.status() < 400) return;
    const line = `${response.status()} ${response.request().method()} ${new URL(response.url()).pathname}`;
    if (!expected.includes(line)) problems.push(`failed request: ${line}`);
  });
  page.on('requestfailed', (request) => {
    // Leaving a page cancels what it was still loading.
    const reason = request.failure()?.errorText;
    if (reason !== 'net::ERR_ABORTED') problems.push(`failed request: ${reason} ${request.method()} ${request.url()}`);
  });
  // Playwright's own "networkidle" can miss an idle page after an in-app move.
  const loading = new Set();
  page.on('request', (request) => {
    loading.add(request);
    if (request.redirectedFrom() && /^https?:/.test(request.url()) && !local(request.url())) problems.push(`a redirect led to ${request.url()}`);
  });
  for (const event of ['requestfinished', 'requestfailed']) page.on(event, (request) => loading.delete(request));
  const busy = () => [...loading].filter((request) => !request.frame().isDetached());
  /** Waits until everything the page asked for has arrived and been drawn. */
  const settled = () => until(async () => {
    if (busy().length) return false;
    await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
    return !busy().length;
  }, 'the page to finish loading').catch((error) => {
    throw new Error(`${error.message}. Still open: ${busy().map((request) => request.url()).join(', ')}`);
  });
  return { context, page, problems, settled, expect: (...lines) => expected.push(...lines) };
}

/**
 * Registers one flow. It receives `{ app, page, visitor, expect, settled }`: `page` when
 * `as` or `width` is enough, `visitor()` for more people, `expect('403 GET /api/x')` for
 * a refusal the flow is about.
 */
export function flow(getApp, name, options, run) {
  test(name, { timeout: 180_000 }, async () => {
    const app = getApp();
    const visitors = [];
    const visitor = async (settings) => {
      const next = await openVisitor(app, settings);
      visitors.push(next);
      return next;
    };
    const logStart = app.serverLog().length;
    let failure;
    try {
      const first = await visitor(options);
      await run({ app, visitor, ...first });
    } catch (error) {
      failure = error;
    }
    const problems = [...visitors.flatMap((entry) => entry.problems), ...app.outside()];
    if (failure || problems.length) {
      const file = path.join(ARTIFACTS, name.replace(/[^a-z0-9]+/gi, '-').toLowerCase());
      const report = [failure?.stack, problems.length && `Problems on the page:\n- ${problems.join('\n- ')}`].filter(Boolean);
      for (const [index, { page }] of visitors.entries()) {
        const image = `${file}-${index + 1}.png`;
        await page.screenshot({ path: image }).catch(() => {});
        report.push(`Page ${index + 1}: ${page.url()}\nScreenshot: ${path.relative(ROOT, image)}`);
      }
      await writeFile(`${file}.log`, `${report.join('\n\n')}\n\nServer log:\n${app.serverLog().slice(logStart)}`);
      failure = new Error(report.join('\n\n'));
      failure.stack = failure.message;
    }
    await Promise.all(visitors.map(({ context }) => context.close()));
    if (failure) throw failure;
  });
}
