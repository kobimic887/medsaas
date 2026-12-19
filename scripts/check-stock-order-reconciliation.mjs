#!/usr/bin/env bun
// Offline order-versus-stock reconciliation (scripts/reconcile-stock-orders.mjs):
// paid/pending selection, pack aggregation across orders, covered/insufficient/
// missing codes, skipped sources/statuses, invalid and duplicate orders,
// snapshot validation, private report output and no customer-data leakage.
// Synthetic fixtures only; no database, network or live service.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseOrdersText } from './reconcile-stock-orders.mjs';
import { runSnapshot } from './stock-availability-snapshot.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, 'reconcile-stock-orders.mjs');
const root = mkdtempSync(path.join(tmpdir(), 'stock-reconcile-'));
let vialSeq = 100;
let orderSeq = 0;

const sdf = (code, mg) => `\n x\n\n  0  0  0  0  0  0            999 V2000\nM  END\n>  <MAIN_BAS>\n${code}\n\n>  <VIAL>\n${vialSeq++}\n\n>  <CURRENT_AMOUNT_UM>\n10\n\n>  <CURRENT_NETTO_MG>\n${mg}\n\n$$$$\n`;
const oid = () => `pc_${createHash('sha256').update(`synthetic-order-${orderSeq++}`).digest('hex')}`;

// Actual compound_orders shape, including customer and payment fields that must
// never reach stdout or the report file.
const item = (code, amountMg, quantity, source = 'stock') => ({
  key: `line-${source}-${code}-${amountMg}`, source, rowId: '1', code, smiles: 'C', amountMg, quantity,
  eur: 1, eurCents: 100, unitAmountCents: 100, lineTotalCents: 100 * quantity, availableMg: 100, leadTime: null,
});
const order = (id, fields = {}) => ({
  _id: id,
  username: 'secret-user', userId: 'secret-user-id', companyId: 'secret-company',
  status: 'paid', fulfillmentStatus: 'pending', items: [],
  totalCents: 12345, currency: 'usd', priceBookVersion: 'v', fx: 1.1367,
  sessionId: 'cs_test_secretSession', checkoutUrl: 'https://secret.example/session',
  shipping: { name: 'Secret Person', address: { line1: '1 Secret Street', line2: null, city: 'Hidden', state: null, postal_code: '00000', country: 'ZZ' } },
  customer: { name: 'Secret Person', email: 'secret@example.com', phone: '+000', address: { line1: '1 Secret Street', city: 'Hidden', postal_code: '00000', country: 'ZZ' } },
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', paidAt: '2026-12-01T00:00:00.000Z',
  ...fields,
});
const secrets = [
  'secret-user', 'secret-user-id', 'secret-company', 'Secret Person', '1 Secret Street',
  'secret@example.com', 'cs_test_secretSession', 'secret.example',
];
const assertNoSecrets = (label, text) => {
  for (const secret of secrets) assert.ok(!text.includes(secret), `${label} must not contain ${secret}`);
  assert.doesNotMatch(text, /pc_[a-f0-9]{64}/, `${label} must not contain an order ID`);
};
const run = (...args) => {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  let report = null;
  if (result.stdout.trim()) report = JSON.parse(result.stdout);
  return { ...result, report };
};
const writeOrders = (name, payload) => {
  const file = path.join(root, name);
  writeFileSync(file, typeof payload === 'string' ? payload : JSON.stringify(payload));
  return file;
};

try {
  // Parser shapes: array, {orders}, one order, JSON Lines; malformed input refuses.
  assert.equal(parseOrdersText('[{"a":1}]').length, 1);
  assert.equal(parseOrdersText('{"orders":[{"a":1},{"b":2}]}').length, 2);
  assert.equal(parseOrdersText('{"_id":"pc_x"}').length, 1);
  assert.equal(parseOrdersText('{"a":1}\n{"a":2}\n').length, 2);
  assert.throws(() => parseOrdersText(''), /empty/);
  assert.throws(() => parseOrdersText('not json'), /not valid JSON/);
  assert.throws(() => parseOrdersText('{"a":1}'), /Expected/);
  assert.throws(() => parseOrdersText('{"a":1}\nnot json'), /JSON Lines/);

  // Validated dated snapshot with a zero-mg code.
  const snapshots = path.join(root, 'snapshots');
  const dump = path.join(root, 'STRUCTURES_FullDump_20261026_4.sdf');
  writeFileSync(dump, [
    ['BAS 00000001', 10], ['BAS 00000002', 5], ['BAS 00000003', 0], ['LAS 00000004', 2],
  ].map(([code, mg]) => sdf(code, mg)).join(''));
  await runSnapshot({ input: dump, outDir: snapshots });
  const snapshotDir = path.join(snapshots, '2026-10-26');

  const a = order(oid(), { items: [
    item('BAS 00000001', 5, 2),
    item('BAS 00000002', 2, 1),
    item('BAS 00000003', 1, 1),
    item('LAS 00000004', 1, 1),
    item('BAS 00000005', 1, 1),
    item('RPX 202400001', 1, 1, 'real'),
  ] });
  const b = order(oid(), { items: [item('BAS 00000001', 5, 1)] });
  const c = order(oid(), { status: 'awaiting_payment', items: [item('BAS 00000002', 5, 9)] });
  const d = order(oid(), { fulfillmentStatus: 'fulfilled', items: [item('BAS 00000001', 10, 10)] });
  const e = order(oid(), { fulfillmentStatus: undefined, items: [item('BAS 00000001', 10, 10)] });
  const f = order(oid(), { items: [item('VPX 1', 1, 1, 'virtual')] });
  const g = order(oid(), { items: [item('BAS 00000001', 1, 1, 'mystery')] });
  const h = order(oid(), { items: [item('BAS 00000001', 1, 0)] });
  const i = order(oid(), { items: [item('NOT A CODE', 1, 1)] });
  const j = order(oid(), { items: 'not-an-array' });
  const k = order(oid(), { status: undefined, items: [item('BAS 00000001', 1, 1)] });
  const l = order(undefined, { items: [item('BAS 00000001', 1, 1)] });
  const m = order('pc_not_valid', { items: [item('BAS 00000001', 1, 1)] });
  const n = order(oid(), { items: [item('BAS 00000002', 5, 10)] });
  const nConflict = order(n._id, { items: [item('BAS 00000002', 5, 9)] });
  // a appears twice identically: collapse to one; n conflicts and is excluded.
  const ordersFile = writeOrders('orders.json', [a, b, c, d, e, f, g, h, i, j, k, l, m, n, nConflict, a]);

  const reportFile = path.join(root, 'reconciliation-report.json');
  const result = run('--orders', ordersFile, '--snapshot', snapshotDir, '--report-out', reportFile);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.report.reportOnly, true);
  assert.deepEqual(result.report.inputs.snapshot, {
    date: '2026-10-26', asOf: '2026-10-26',
    snapshotSha256: result.report.inputs.snapshot.snapshotSha256, compounds: 4,
  });
  assert.match(result.report.inputs.orders.sha256, /^[0-9a-f]{64}$/);
  assert.equal(result.report.inputs.orders.bytes, statSync(ordersFile).size);
  assert.doesNotMatch(result.stdout, /[A-Z]{3} \d{6,9}/, 'stdout is aggregate only: no stock codes');
  assertNoSecrets('stdout', result.stdout);
  assert.deepEqual(result.report.orders, {
    total: 16,
    unique: 14,
    eligible: 3,
    skippedByStatus: { awaiting_payment: 1 },
    skippedByFulfillment: { fulfilled: 1, missing: 1 },
    invalid: {
      total: 8,
      byReason: {
        unknown_source: 1, invalid_quantity: 1, invalid_stock_code: 1, invalid_items: 1,
        missing_status: 1, missing_id: 1, invalid_id: 1, conflicting_duplicate: 1,
      },
    },
    duplicates: { identicalCopies: 1, conflicting: 1 },
  });
  assert.deepEqual(result.report.lines, {
    total: 11, stock: 6, stockExcluded: 0,
    skippedSource: { real: 1, virtual: 1 }, invalid: 3,
  });
  assert.deepEqual(result.report.stock, {
    codes: 5, requestedMg: 20, availableMgForRequestedCodes: 17,
    covered: 2, insufficient: 2, missing: 1,
  });
  assert.equal(result.report.needsReview.length, 5);
  assert.ok(result.report.needsReview.some((line) => /8 order\(s\) were invalid/.test(line)));
  assert.ok(result.report.needsReview.some((line) => /missing from the snapshot/.test(line)));
  assert.ok(result.report.limitations.some((line) => line.includes('2026-10-26')));
  assert.ok(result.report.limitations.some((line) => /Refunds made in Stripe/.test(line)));
  assert.ok(result.report.limitations.some((line) => /not live inventory/.test(line)));

  // Private report file: outside repo, new, mode 0600, codes and hashed refs only.
  assert.equal(statSync(reportFile).mode & 0o777, 0o600);
  const detailText = readFileSync(reportFile, 'utf8');
  assertNoSecrets('report file', detailText);
  const detail = JSON.parse(detailText);
  assert.equal(detail.format, 'pyxis-stock-order-reconciliation-v1');
  assert.equal(detail.codes.length, 5);
  assert.deepEqual(detail.codes.find((row) => row.code === 'BAS 00000005'), {
    code: 'BAS 00000005', requestedMg: 1, availableMg: null, status: 'missing', orders: 1, lines: 1,
  });
  assert.deepEqual(detail.codes.find((row) => row.code === 'BAS 00000001'), {
    code: 'BAS 00000001', requestedMg: 15, availableMg: 10, status: 'insufficient', orders: 2, lines: 2,
  });
  assert.equal(detail.codes.find((row) => row.code === 'BAS 00000003').availableMg, 0);
  assert.equal(detail.codes.find((row) => row.code === 'BAS 00000003').status, 'insufficient');
  assert.equal(detail.issues.invalidOrders.length, 8);
  assert.match(detail.issues.identicalDuplicates[0].ref, /^[0-9a-f]{12}$/);
  assert.equal(detail.issues.identicalDuplicates[0].copies, 2);
  assert.equal(detail.issues.conflictingDuplicates.length, 1);
  assert.match(detail.issues.conflictingDuplicates[0].ref, /^[0-9a-f]{12}$/);

  // Covered-only export exits 0 with an empty review list.
  const cleanOrder = order(oid(), { items: [item('BAS 00000001', 5, 2), item('LAS 00000004', 1, 1)] });
  const cleanFile = writeOrders('clean.json', [cleanOrder]);
  const clean = run('--orders', cleanFile, '--snapshot', snapshotDir);
  assert.equal(clean.status, 0, clean.stderr);
  assert.deepEqual(clean.report.orders, {
    total: 1, unique: 1, eligible: 1, skippedByStatus: {}, skippedByFulfillment: {},
    invalid: { total: 0, byReason: {} }, duplicates: { identicalCopies: 0, conflicting: 0 },
  });
  assert.deepEqual(clean.report.stock, {
    codes: 2, requestedMg: 11, availableMgForRequestedCodes: 12, covered: 2, insufficient: 0, missing: 0,
  });
  assert.deepEqual(clean.report.needsReview, []);
  assert.equal(clean.report.limitations.length, 7);

  // JSON Lines export is accepted.
  const jsonlFile = writeOrders('orders.jsonl', `${JSON.stringify(cleanOrder)}\n${JSON.stringify(order(oid(), { items: [item('BAS 00000002', 5, 1)] }))}\n`);
  const jsonl = run('--orders', jsonlFile, '--snapshot', snapshotDir);
  assert.equal(jsonl.status, 0, jsonl.stderr);
  assert.equal(jsonl.report.orders.total, 2);
  assert.equal(jsonl.report.orders.eligible, 2);

  // Empty and skipped-only exports are reported; empty export needs review.
  const empty = run('--orders', writeOrders('empty.json', { orders: [] }), '--snapshot', snapshotDir);
  assert.equal(empty.status, 1);
  assert.equal(empty.report.orders.total, 0);
  assert.deepEqual(empty.report.needsReview, ['The export contains no orders.']);

  // Report path is refused inside the repository, when existing, or missing.
  const insideRepo = run('--orders', ordersFile, '--snapshot', snapshotDir, '--report-out', path.join(here, 'reconciliation-report.json'));
  assert.equal(insideRepo.status, 2);
  assert.equal(insideRepo.stdout, '');
  assert.equal(existsSync(path.join(here, 'reconciliation-report.json')), false);
  const existing = run('--orders', ordersFile, '--snapshot', snapshotDir, '--report-out', reportFile);
  assert.equal(existing.status, 2);
  assert.equal(readFileSync(reportFile, 'utf8'), detailText, 'an existing report is never overwritten');
  const missingDir = run('--orders', ordersFile, '--snapshot', snapshotDir, '--report-out', path.join(root, 'missing', 'report.json'));
  assert.equal(missingDir.status, 2);

  // Usage and input refusals produce no stdout report.
  const refused = (result, pattern) => {
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, '', 'refusals are aggregate-free');
    assert.match(result.stderr, pattern);
  };
  refused(run('--orders', ordersFile), /--orders .*--snapshot/);
  refused(run('--orders', ordersFile, '--snapshot', snapshotDir, '--unknown', 'x'), /Unknown or incomplete/);
  refused(run('--orders', writeOrders('bad.json', 'not json\nstill not json'), '--snapshot', snapshotDir), /JSON Lines/);
  refused(run('--orders', path.join(root, 'absent.json'), '--snapshot', snapshotDir), /could not be read/);
  refused(run('--orders', ordersFile, '--snapshot', path.join(root, 'absent-snapshot')), /Refused:/);

  // A tampered snapshot fails full validation and writes no report.
  const tampered = path.join(root, 'tampered');
  cpSync(snapshots, tampered, { recursive: true, verbatimSymlinks: true });
  appendFileSync(path.join(tampered, '2026-10-26', 'availability.csv'), '\n');
  const tamperedReport = path.join(root, 'tampered-report.json');
  const badSnapshot = run('--orders', ordersFile, '--snapshot', path.join(tampered, '2026-10-26'), '--report-out', tamperedReport);
  assert.equal(badSnapshot.status, 2);
  assert.equal(badSnapshot.stdout, '');
  assert.match(badSnapshot.stderr, /Refused: availability\.csv failed its checksum/);
  assert.equal(existsSync(tamperedReport), false, 'a refused run writes no report');

  console.log('Stock order reconciliation checks passed');
} finally { rmSync(root, { recursive: true, force: true }); }
