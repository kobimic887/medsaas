// What the real server sends and reads for ordinary authenticated requests:
// compressed responses, no database work beyond the user and company checks, only
// the part of a saved run that was asked for, and the simulation_logs indexes.
// Boots index.js against an in-memory MongoDB, because the August merge b0ea769
// silently dropped this wiring and no unit test noticed.
//
// Run: SERVER_RUNTIME=bun bun test/request-path.test.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, brotliDecompressSync, gunzipSync } from 'node:zlib';
import jwt from 'jsonwebtoken';
import { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { SIMULATION_LOG_INDEXES } from '../utils/simulationLogs.js';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUN_PATH = process.env.BUN_PATH || `${process.env.HOME}/.bun/bin/bun`;
const runtimeBin = (process.env.SERVER_RUNTIME || 'bun') === 'bun' ? BUN_PATH : process.execPath;
const PORT = 37200 + (process.pid % 500);
const JWT_SECRET = 'request_path_test_secret_at_least_32_chars';
const COMPANY = 'path_company';
const USERNAME = 'pathuser';

const pdb = 'ATOM      1  N   MET A   1       0.000   0.000   0.000\n'.repeat(400) + 'END\n';
const sdf = 'pose\n\n\nM  END\n>  <smiles>\nCCO\n\n>  <SCORE>\n-7.1\n\n$$$$\n';
const crlf = (text) => text.replace(/\n/g, '\r\n');

const logo = Buffer.alloc(200_000, 7);

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  PASS ${name}`);
}

const frontend = await mkdtemp(path.join(os.tmpdir(), 'pyxis-request-path-'));
let mongod;
let mongo;
let child;
let docking;
let log = '';

const token = jwt.sign({ username: USERNAME, companyId: COMPANY }, JWT_SECRET);

// Raw node:http keeps Content-Encoding and the encoded bytes visible; fetch hides both.
function request(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: url, method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

try {
  const script = Buffer.from('const editor = "drawing code";\n'.repeat(200));
  const scriptBr = brotliCompressSync(script);
  await mkdir(path.join(frontend, 'assets'), { recursive: true });
  await writeFile(path.join(frontend, 'index.html'), '<!doctype html><title>Pyxis</title>');
  await writeFile(path.join(frontend, 'assets/main-DDzQgwA7.js'), script);
  await writeFile(path.join(frontend, 'assets/main-DDzQgwA7.js.br'), scriptBr);
  await writeFile(path.join(frontend, 'plain.js'), script);

  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri('request_path_test');
  mongo = await new MongoClient(uri).connect();
  const db = mongo.db('request_path_test');
  const createdAt = new Date();
  await db.collection('companies').insertOne({
    companyId: COMPANY, name: 'Path Co', slug: 'path-co', active: true, createdAt, updatedAt: createdAt,
    usagePolicy: { monthlySimulationCap: null, defaultSimulationTokensPerUser: 50 }, ligandServiceConfig: {},
    monthlyUsage: { monthKey: createdAt.toISOString().slice(0, 7), simulationsRun: 0 },
    branding: { logo: { fileName: 'logo.png', contentType: 'image/png', data: logo } },
    ligandUpload: { fileName: 'ligands.sdf', contentBase64: 'QUJD'.repeat(100_000) },
  });
  await db.collection('users').insertOne({
    username: USERNAME, email: 'path@example.com', verified: true, active: true, role: 'owner',
    companyId: COMPANY, companyName: 'Path Co', simulationTokens: 50, createdAt,
  });
  const logs = db.collection('simulation_logs');
  const owner = { username: USERNAME, companyId: COMPANY };
  await logs.insertMany(Array.from({ length: 40 }, (_, index) => ({
    ...owner, simulationKey: `saved${index}`, pdbid: '1cx7', smiles: `C${index}`,
    result: { pdb, sdf, engine: 'fixture' }, timestamp: new Date(createdAt.getTime() - index * 1000),
  })));

  let dockingRuns = 0;
  docking = http.createServer((req, res) => {
    req.resume().on('end', () => {
      dockingRuns += 1;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ pdb, sdf, engine: 'fixture' }));
    });
  }).listen(0, '127.0.0.1');
  await once(docking, 'listening');

  // Atlas may already hold one of these under another name; startup must carry on.
  await logs.createIndex({ companyId: 1, timestamp: -1 }, { name: 'older_history_index' });

  child = spawn(runtimeBin, ['index.js'], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      MONGODB_URI: uri,
      JWT_SECRET,
      STRIPE_SECRET_KEY: 'sk_test_dummy_key_never_calls_api',
      STRIPE_WEBHOOK_SECRET: '',
      FRONTEND_DIST: frontend,
      ASINEX_DOCKING_API_URL: `http://127.0.0.1:${docking.address().port}/docking`,
      PORT: String(PORT),
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (data) => { log += data; });
  child.stderr.on('data', (data) => { log += data; });
  const deadline = Date.now() + 40000;
  while (!(await request('/health').catch(() => null))) {
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('Server did not become healthy');
    await delay(200);
  }

  await test('large JSON is compressed and decodes to the same body', async () => {
    const plain = await request('/api/simulation-logs');
    assert.equal(plain.status, 200);
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(JSON.parse(plain.body).length, 40);
    for (const [encoding, decode] of [['br', brotliDecompressSync], ['gzip', gunzipSync]]) {
      const encoded = await request('/api/simulation-logs', { headers: { 'Accept-Encoding': encoding } });
      assert.equal(encoded.headers['content-encoding'], encoding);
      assert.match(encoded.headers.vary, /Accept-Encoding/);
      assert.ok(encoded.body.length < plain.body.length / 3, `${encoded.body.length} of ${plain.body.length}`);
      assert.deepEqual(decode(encoded.body), plain.body);
    }
  });

  await test('structure downloads are compressed although chemical/* is not a known text type', async () => {
    const encoded = await request('/api/sanitizedpdb/saved0', { headers: { 'Accept-Encoding': 'gzip' } });
    assert.match(encoded.headers['content-type'], /^chemical\/x-pdb/);
    assert.equal(encoded.headers['content-encoding'], 'gzip');
    assert.equal(gunzipSync(encoded.body).toString(), crlf(pdb));
  });

  // Behind the authenticated /api mount this answered 401, which also sent the visitor to sign-in.
  await test('a guest can reach the contact form, and nothing else after it', async () => {
    const guest = { Authorization: '' };
    const form = await request('/api/send-email', { method: 'POST', headers: guest, body: { name: 'Visitor' } });
    assert.equal(form.status, 400);
    assert.match(JSON.parse(form.body).error, /name, subject, and message are required/);
    assert.equal((await request('/api/simulation-logs', { headers: guest })).status, 401);
  });

  await test('small JSON stays plain', async () => {
    const small = await request('/health', { headers: { 'Accept-Encoding': 'br, gzip' } });
    assert.equal(small.status, 200);
    assert.equal(small.headers['content-encoding'], undefined);
    assert.equal(JSON.parse(small.body).status, 'OK');
  });

  await test('precompressed assets are not encoded twice and ranges stay exact', async () => {
    const asset = await request('/assets/main-DDzQgwA7.js', { headers: { 'Accept-Encoding': 'br' } });
    assert.equal(asset.headers['content-encoding'], 'br');
    assert.deepEqual(asset.body, scriptBr);
    const range = await request('/plain.js', { headers: { 'Accept-Encoding': 'br', Range: 'bytes=0-2047' } });
    assert.equal(range.status, 206);
    assert.equal(range.headers['content-encoding'], undefined);
    assert.deepEqual(range.body, script.subarray(0, 2048));
  });

  // Counted by the database itself, so a read added anywhere in the chain shows up.
  // The driver's own monitoring uses `hello`, not `ping`.
  const commandCounts = async () => {
    const { metrics: { commands } } = await db.command({ serverStatus: 1 });
    return { ping: Number(commands.ping.total), find: Number(commands.find.total) };
  };
  const companies = db.collection('companies');
  const users = db.collection('users');

  await test('a warm request reads the user and the company once each, without a ping', async () => {
    await request('/api/simulation-logs');
    const before = await commandCounts();
    for (let index = 0; index < 5; index += 1) {
      // Validation refuses after the shared middleware, before any handler read.
      assert.equal((await request('/api/simulation', { method: 'POST', body: {} })).status, 400);
    }
    const after = await commandCounts();
    assert.deepEqual({ ping: after.ping - before.ping, find: after.find - before.find }, { ping: 0, find: 10 });
  });

  await test('a repeated docking run adds only its own lookup, and no read carries company files', async () => {
    await db.command({ profile: 2 });
    const hit = await request('/api/simulation', { method: 'POST', body: { pdbid: '1cx7', smiles: 'C0' } });
    await db.command({ profile: 0 });
    assert.equal(hit.status, 200);
    const reads = await db.collection('system.profile').find({ op: 'query' }).toArray();
    assert.deepEqual(reads.map((read) => read.ns.split('.').pop()).sort(), ['companies', 'simulation_logs', 'users']);
    const company = reads.find((read) => read.ns.endsWith('.companies'));
    assert.ok(company.responseLength < 5000, `company read returned ${company.responseLength} bytes`);
  });

  await test('the branding page still receives the stored logo', async () => {
    const { branding } = JSON.parse((await request('/api/company/branding')).body);
    assert.equal(branding.logo.dataUrl, `data:image/png;base64,${logo.toString('base64')}`);
  });

  await test('disabled users and companies are refused on their very next request', async () => {
    for (const [collection, filter, message] of [
      [users, { username: USERNAME }, /User account is disabled/],
      [companies, { companyId: COMPANY }, /Company is disabled/],
    ]) {
      for (const [url, options] of [
        ['/api/simulation-logs', {}],
        ['/api/simulation', { method: 'POST', body: { pdbid: '1cx7', smiles: 'C0' } }],
      ]) {
        assert.equal((await request(url, options)).status, 200);
        await collection.updateOne(filter, { $set: { active: false } });
        const refused = await request(url, options);
        assert.equal(refused.status, 403);
        assert.match(refused.body.toString(), message);
        await collection.updateOne(filter, { $set: { active: true } });
      }
    }
  });

  await test('multi-selection cannot reach the single-input service or cost credits', async () => {
    const before = await users.findOne({ username: USERNAME });
    for (const smiles of ['CCO,CCN', 'CCO%3BCCN%2CC', 'CCO;CCN']) {
      const result = await request('/api/simulation', { method: 'POST', body: { pdbid: '1cx7', smiles } });
      assert.equal(result.status, 400);
    }
    assert.equal(dockingRuns, 0);
    assert.equal((await users.findOne({ username: USERNAME })).simulationTokens, before.simulationTokens);
  });

  await test('includeResult=false answers with the key alone; omitting it keeps the full result', async () => {
    const runDock = async (smiles, query) => JSON.parse((await request(`/api/simulation${query}`, { method: 'POST', body: { pdbid: '1cx7', smiles } })).body);
    for (const [smiles, freshQuery] of [['CCO', '?includeResult=false'], ['CCN', '']]) {
      const { simulationTokens } = await users.findOne({ username: USERNAME });
      const fresh = await runDock(smiles, freshQuery);
      const saved = await logs.findOne({ smiles });
      assert.deepEqual(saved.result, { pdb, sdf, engine: 'fixture' });
      const { simulationKey } = saved;
      assert.deepEqual(fresh, freshQuery ? { simulationKey } : { ...saved.result, simulationKey });
      assert.deepEqual(await runDock(smiles, '?includeResult=false'), { simulationKey });
      assert.deepEqual(await runDock(smiles, ''), { ...saved.result, simulationKey });
      assert.equal((await users.findOne({ username: USERNAME })).simulationTokens, simulationTokens - 1, 'one run costs one credit');
    }
    assert.equal(dockingRuns, 2);
  });

  await test('structure downloads are unchanged and read only their own structure', async () => {
    await db.collection('system.profile').drop();
    await db.command({ profile: 2 });
    const pose = sdf.split('$$$$')[0].trimEnd();
    for (const [url, expected] of [
      ['/api/sanitizedpdb/saved1', crlf(pdb)],
      ['/api/sanitizedsdf/saved1', crlf(sdf)],
      ['/api/sanitizedminimalsdf/saved1', crlf(`${pose}\n$$$$\n`)],
      ['/api/sanitizedspecificsdf/saved1/CCO', `${crlf(pose)}\r\n$$$$\r\n`],
    ]) {
      const response = await request(url);
      assert.equal(response.status, 200, url);
      assert.equal(response.body.toString(), expected, url);
    }
    await db.command({ profile: 0 });
    const reads = await db.collection('system.profile').find({ ns: /simulation_logs$/ }).sort({ ts: 1 }).toArray();
    assert.equal(reads.length, 4);
    assert.ok(reads.slice(1).every((read) => read.responseLength < 1000), 'a pose read carried the receptor');
    const foreign = jwt.sign({ username: 'stranger', companyId: 'other' }, JWT_SECRET);
    await companies.insertOne({ companyId: 'other', name: 'Other', slug: 'other', active: true });
    await users.insertOne({ username: 'stranger', email: 'stranger@example.com', active: true, companyId: 'other' });
    assert.equal((await request('/api/sanitizedpdb/saved1', { headers: { Authorization: `Bearer ${foreign}` } })).status, 404);
  });

  await test('startup adds the simulation_logs indexes and tolerates one that exists under another name', async () => {
    const indexes = await logs.indexes();
    assert.deepEqual(
      indexes.map(({ key }) => JSON.stringify(key)).sort(),
      [{ _id: 1 }, ...SIMULATION_LOG_INDEXES].map((key) => JSON.stringify(key)).sort(),
    );
    assert.ok(indexes.some(({ name }) => name === 'older_history_index'));
  });

  await test('a database restart inside the ping window is noticed and recovered', async () => {
    assert.equal((await request('/api/simulation-logs')).status, 200);
    const { port, dbPath } = mongod.instanceInfo;
    await mongo.close();
    await mongod.stop({ doCleanup: false });
    mongod = await MongoMemoryServer.create({ instance: { port, dbPath, storageEngine: 'wiredTiger' } });
    mongo = await new MongoClient(uri).connect();
    const before = await mongo.db('request_path_test').command({ serverStatus: 1 });
    assert.equal((await request('/api/simulation-logs')).status, 200);
    const after = await mongo.db('request_path_test').command({ serverStatus: 1 });
    assert.ok(Number(after.metrics.commands.ping.total) > Number(before.metrics.commands.ping.total), 'the connection was not re-checked');
  });

  console.log(`\nResult: ${passed} passed, 0 failed`);
} catch (error) {
  console.error(error);
  console.error(`\nServer log tail:\n${log.slice(-3000)}`);
  console.error(`\nResult: ${passed} passed, 1 failed`);
  process.exitCode = 1;
} finally {
  if (child && child.exitCode === null) {
    child.kill('SIGKILL');
    await Promise.race([once(child, 'exit'), delay(3000)]);
  }
  docking?.close();
  await mongo?.close().catch(() => {});
  await mongod?.stop().catch(() => {});
  await rm(frontend, { recursive: true, force: true });
}
process.exit();
