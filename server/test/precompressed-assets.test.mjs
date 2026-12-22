import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { brotliCompressSync, brotliDecompressSync, gzipSync, gunzipSync } from 'node:zlib';
import express from 'express';
import { acceptedAssetEncodings, isImmutablePublicAsset, precompressedAssets, staticAssetOptions } from '../utils/precompressedAssets.js';

test('asset encoding honors quality, explicit refusal and wildcard', () => {
  assert.deepEqual(acceptedAssetEncodings('br;q=0,gzip'), ['gzip']);
  assert.deepEqual(acceptedAssetEncodings('br;q=0.2,gzip;q=0.8'), ['gzip', 'br']);
  assert.deepEqual(acceptedAssetEncodings('gzip,br'), ['br', 'gzip']);
  assert.deepEqual(acceptedAssetEncodings('identity'), []);
  assert.deepEqual(acceptedAssetEncodings('*;q=1,br;q=0'), ['gzip']);
});

test('immutable asset classifier scopes long-lived cache headers to hashed build assets only', () => {
  assert.equal(isImmutablePublicAsset('assets/roboto-latin-wght-normal-ccAYIvAh.woff2'), true);
  assert.equal(isImmutablePublicAsset('assets/appEnv-DDzQgwA7.js'), true);
  assert.equal(isImmutablePublicAsset('ketcher/static/js/58.d9a0d434.chunk.js'), true);
  assert.equal(isImmutablePublicAsset('molstar/5.11.0/molstar.js'), true);
  assert.equal(isImmutablePublicAsset('molstar/5.11.0/molstar.css'), true);
  assert.equal(isImmutablePublicAsset('molstar/index.html'), false);
  assert.equal(isImmutablePublicAsset('molstar/molstar.js'), false);
  assert.equal(isImmutablePublicAsset('molstar/5.11.0/../index.js'), false);
  assert.equal(isImmutablePublicAsset('3dmol/3Dmol-min.js'), false);
  assert.equal(isImmutablePublicAsset('index.html'), false);
  assert.equal(isImmutablePublicAsset('assets/../index.html'), false);
});

test('real HTTP serves identical compiled code compressed; normal ranges/API and immutable static caching stay intact', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pyxis-static-'));
  const original = Buffer.from('const editor = "same scientific drawing code";\n'.repeat(200));
  await mkdir(path.join(root, 'ketcher/static/js'), { recursive: true });
  await mkdir(path.join(root, 'assets'), { recursive: true });
  await mkdir(path.join(root, '3dmol'), { recursive: true });
  const file = path.join(root, 'ketcher/static/js/main.12345678.js');
  await writeFile(file, original);
  await writeFile(`${file}.br`, brotliCompressSync(original));
  await writeFile(`${file}.gz`, gzipSync(original));
  const tinyChunk = Buffer.from('export const x = 1;');
  await writeFile(path.join(root, 'assets/appEnv-DDzQgwA7.js'), tinyChunk);
  const fakeFont = Buffer.from('wOF2fontbytes');
  await writeFile(path.join(root, 'assets/roboto-latin-wght-normal-ccAYIvAh.woff2'), fakeFont);
  const dmol = Buffer.from('var $3Dmol = {};\n'.repeat(200));
  const dmolFile = path.join(root, '3dmol/3Dmol-min.js');
  await writeFile(dmolFile, dmol);
  await writeFile(`${dmolFile}.br`, brotliCompressSync(dmol));
  await writeFile(`${dmolFile}.gz`, gzipSync(dmol));
  await writeFile(path.join(root, 'index.html'), '<!doctype html>');
  const viewer = Buffer.from('var molstar = {};\n'.repeat(200));
  const viewerFile = path.join(root, 'molstar/5.11.0/molstar.js');
  await mkdir(path.dirname(viewerFile), { recursive: true });
  await writeFile(viewerFile, viewer);
  await writeFile(`${viewerFile}.br`, brotliCompressSync(viewer));
  await writeFile(path.join(root, 'molstar/index.html'), '<!doctype html>');
  const app = express();
  app.use(precompressedAssets(root));
  app.use(express.static(root, staticAssetOptions(root)));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const request = (url, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: url, headers, method }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    }); req.on('error', reject); req.end();
  });
  try {
    for (const [encoding, decompress] of [['br', brotliDecompressSync], ['gzip', gunzipSync]]) {
      const result = await request('/ketcher/static/js/main.12345678.js', { 'accept-encoding': encoding });
      assert.equal(result.status, 200); assert.equal(result.headers['content-encoding'], encoding);
      assert.match(result.headers['content-type'], /javascript/); assert.match(result.headers.vary, /Accept-Encoding/);
      assert.match(result.headers['cache-control'], /immutable/); assert(result.body.length < original.length);
      assert.deepEqual(decompress(result.body), original);
    }
    const head = await request('/ketcher/static/js/main.12345678.js', { 'accept-encoding': 'br' }, 'HEAD');
    assert.equal(head.body.length, 0); assert.equal(head.headers['content-encoding'], 'br');
    const plain = await request('/ketcher/static/js/main.12345678.js', { 'accept-encoding': 'br;q=0,gzip;q=0' });
    assert.equal(plain.headers['content-encoding'], undefined); assert.deepEqual(plain.body, original);
    assert.equal(plain.headers['cache-control'], 'public, max-age=31536000, immutable');
    const range = await request('/ketcher/static/js/main.12345678.js', { 'accept-encoding': 'br', range: 'bytes=0-9' });
    assert.equal(range.status, 206); assert.equal(range.headers['content-encoding'], undefined);
    assert.deepEqual(range.body, original.subarray(0, 10));
    const smallJs = await request('/assets/appEnv-DDzQgwA7.js', { 'accept-encoding': 'br' });
    assert.equal(smallJs.status, 200); assert.equal(smallJs.headers['cache-control'], 'public, max-age=31536000, immutable');
    const font = await request('/assets/roboto-latin-wght-normal-ccAYIvAh.woff2', { 'accept-encoding': 'br' });
    assert.equal(font.status, 200); assert.equal(font.headers['cache-control'], 'public, max-age=31536000, immutable');
    const dmolBr = await request('/3dmol/3Dmol-min.js', { 'accept-encoding': 'br' });
    assert.equal(dmolBr.status, 200); assert.equal(dmolBr.headers['content-encoding'], 'br');
    assert.match(dmolBr.headers.vary, /Accept-Encoding/);
    assert.doesNotMatch(dmolBr.headers['cache-control'] || '', /immutable/);
    assert.deepEqual(brotliDecompressSync(dmolBr.body), dmol);
    const viewerBr = await request('/molstar/5.11.0/molstar.js', { 'accept-encoding': 'br' });
    assert.equal(viewerBr.status, 200); assert.equal(viewerBr.headers['content-encoding'], 'br');
    assert.equal(viewerBr.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.deepEqual(brotliDecompressSync(viewerBr.body), viewer);
    const viewerPage = await request('/molstar/index.html', { 'accept-encoding': 'br' });
    assert.equal(viewerPage.status, 200); assert.doesNotMatch(viewerPage.headers['cache-control'] || '', /immutable/);
    const html = await request('/index.html', { 'accept-encoding': 'br' });
    assert.equal(html.status, 200); assert.doesNotMatch(html.headers['cache-control'] || '', /immutable/);
    assert.equal((await request('/api/test.js', { 'accept-encoding': 'br' })).status, 404);
  } finally { await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }); }
});
