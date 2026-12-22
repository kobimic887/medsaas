// What the real server sends and reads for ordinary authenticated requests:
// compressed responses. Boots index.js against an in-memory MongoDB, because
// the August merge b0ea769 silently dropped this wiring and no unit test noticed.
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

  child = spawn(runtimeBin, ['index.js'], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      MONGODB_URI: uri,
      JWT_SECRET,
      STRIPE_SECRET_KEY: 'sk_test_dummy_key_never_calls_api',
      STRIPE_WEBHOOK_SECRET: '',
      FRONTEND_DIST: frontend,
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
  await mongo?.close().catch(() => {});
  await mongod?.stop().catch(() => {});
  await rm(frontend, { recursive: true, force: true });
}
process.exit();
