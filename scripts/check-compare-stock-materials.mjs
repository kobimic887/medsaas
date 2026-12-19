#!/usr/bin/env bun
// Manual in-stock materials check (scripts/compare-stock-materials.mjs): pinned
// format, damaged files, reporting of missing codes, and no activatable output.
// Synthetic fixtures only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MATERIALS_HEADER, parseCsvLine, parseMaterialsName } from './compare-stock-materials.mjs';
import { runSnapshot } from './stock-availability-snapshot.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, 'compare-stock-materials.mjs');
const root = mkdtempSync(path.join(tmpdir(), 'stock-materials-'));
let seq = 100;
const quote = (fields) => `${fields.map((f) => `"${f}"`).join(',')}\n`;
const row = (code, mg, vial = String(seq++)) => quote([vial, code, mg, '10.0', '1', '16G08', 'A01', '300.1', '7']);
const header = quote(MATERIALS_HEADER);
const sdf = (code, mg) => `\n x\n\n  0  0  0  0  0  0            999 V2000\nM  END\n>  <MAIN_BAS>\n${code}\n\n>  <VIAL>\n${seq++}\n\n>  <CURRENT_AMOUNT_UM>\n10\n\n>  <CURRENT_NETTO_MG>\n${mg}\n\n$$$$\n`;
const run = (...args) => {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  return { ...result, report: result.stdout ? JSON.parse(result.stdout) : null };
};
let caseId = 0;
function csv(body, { name = 'in_stock_materials_20261125.csv', head = header } = {}) {
  const dir = path.join(root, `case-${caseId++}`);
  spawnSync('mkdir', [dir]);
  const file = path.join(dir, name);
  writeFileSync(file, head + body);
  return file;
}

try {
  assert.deepEqual(parseMaterialsName('/x/in_stock_materials_20261125.zip'), { asOf: '2026-11-25', type: 'zip' });
  for (const name of ['in_stock_materials_20261332.zip', 'in_stock_materials.csv', 'STRUCTURES_FullDump_20261026_1.zip']) assert.equal(parseMaterialsName(name), null, name);
  assert.deepEqual(parseCsvLine('"a","b ""q"", c",,d'), ['a', 'b "q", c', '', 'd']);
  for (const line of ['"a', '"a"b,c', 'a"b"']) assert.equal(parseCsvLine(line), null, line);

  const snapshots = path.join(root, 'snapshots');
  const dump = path.join(root, 'STRUCTURES_FullDump_20261026_7.sdf');
  writeFileSync(dump, [['BAS 00000001', 5], ['BAS 00000002', 3], ['BAS 00000003', 2], ['BAS 00000004', 0.5], ['BAS 00000005', 0], ['LAS 00000006', 4], ['LAS 00000007', 4]].map(([c, mg]) => sdf(c, mg)).join(''));
  await runSnapshot({ input: dump, outDir: snapshots });
  const previous = path.join(snapshots, '2026-10-26');
  const before = readdirSync(snapshots).sort();

  // Vials sum per code; every kind of missing code is counted separately. Missing
  // 3 of 7 codes also trips the review guard, so the report comes with exit 1.
  const body = row('BAS 00000001', '2.5') + row('bas  00000001', '2.5') + row('BAS 00000002', '0.4') + row('LAS 00000006', '9') + row('LAS 00000007', '3') + row('PRO 00000008', '1') + row('RPX 202400001', '9');
  const input = csv(body);
  const details = path.join(root, 'details.csv');
  const compared = run('--input', input, '--previous', previous, '--details-out', details);
  assert.equal(compared.status, 1, compared.stderr);
  assert.deepEqual(compared.report.changes, {
    increased: 1, decreased: 2, unchanged: 1, droppedBelowMinimum: 1,
    missingFromFile: { total: 3, atLeastMinimum: 1, belowMinimum: 1, zero: 1 }, newCodes: 2,
  });
  assert.equal(compared.report.source.compoundsAtLeastMinimum, 4, 'RPX has no stock price and BAS 2 is under 1 mg');
  assert.match(compared.report.needsReview.join(), /missing from the file/);
  assert.equal(compared.report.unresolved.length, 3);
  assert.doesNotMatch(compared.stdout, /[A-Z]{3} \d{6,9}/, 'stdout is aggregate only');
  const changed = readFileSync(details, 'utf8');
  assert.match(changed, /^BAS 00000003,2,,missing_from_file$/m, 'a missing code is not written as zero');
  assert.match(changed, /^PRO 00000008,,1,new_code$/m);
  assert.doesNotMatch(changed, /BAS 00000001/);
  assert.equal(statSync(details).mode & 0o777, 0o600);
  assert.equal(run('--input', input, '--previous', previous, '--details-out', details).status, 2, 'never overwrites');
  assert.equal(run('--input', input, '--previous', previous, '--details-out', path.join(here, 'x.csv')).status, 2, 'never inside the repository');

  // A full file passes, but the open questions stay in the report.
  const full = [1, 2, 3, 4, 5].map((n) => row(`BAS 0000000${n}`, '2')).join('') + row('LAS 00000006', '4') + row('LAS 00000007', '4');
  const passed = run('--input', csv(full), '--previous', previous);
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(passed.report.unresolved.length, 3);

  // Bad vials are counted by reason, never repaired.
  const bad = run('--input', csv(`${full}${row('', '2')}${row('BAS 1', '2')}${row('BAS 00000001', '-1')}${row('BAS 00000001', '')}${row('BAS 00000001', '2', '9')}${row('BAS 00000001', '2', '9')}`), '--previous', previous);
  assert.equal(bad.status, 1);
  assert.deepEqual(bad.report.source.byReason, { blank_main_bas: 1, invalid_main_bas: 1, invalid_mg: 1, missing_mg: 1, duplicate_vial: 1 });
  assert.match(bad.report.needsReview.join(), /Rejected vials/);

  // Structural problems refuse without a report.
  const refused = (file, pattern) => {
    const result = run('--input', file, '--previous', previous);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.report, null);
    assert.match(result.stderr, pattern);
  };
  refused(csv(full, { head: header.replace('BOX_ID', 'STATUS') }), /header/);
  refused(csv(''), /no vial rows/);
  refused(csv(full.slice(0, -1)), /truncated/);
  refused(csv(`${full}"1","BAS 00000001"\n`), /line 9 is malformed/);
  refused(csv(full, { name: 'in_stock_materials_20261026.csv' }), /not newer/);
  refused(csv(full, { name: 'stock.csv' }), /Expected a file named/);

  // Zip input: same result as the CSV; damage and unexpected members refuse.
  const plain = csv(full);
  const zip = plain.replace(/csv$/, 'zip');
  assert.equal(spawnSync('zip', ['-q0', '-j', zip, plain]).status, 0, 'zip is required for this test');
  const zipped = run('--input', zip, '--previous', previous);
  assert.equal(zipped.status, 0, zipped.stderr);
  assert.equal(zipped.report.source.vialRows, 7);
  const bytes = readFileSync(zip);
  const flipped = Buffer.from(bytes);
  flipped[flipped.indexOf('16G08')] = 0x39;
  writeFileSync(zip, flipped);
  refused(zip, /integrity/);
  writeFileSync(zip, bytes.subarray(0, 300));
  refused(zip, /cannot be read/);
  writeFileSync(zip, bytes);
  spawnSync('zip', ['-q', '-j', zip, dump]);
  refused(zip, /must contain only/);

  // Nothing above created or changed a snapshot; a damaged baseline refuses.
  assert.deepEqual(readdirSync(snapshots).sort(), before);
  writeFileSync(path.join(previous, 'availability.csv'), 'MAIN_BAS\n');
  refused(plain, /checksum/);
  assert.equal(run('--input', plain).status, 2);
  assert.equal(run('--activate', 'x').status, 2);
  console.log('Manual in-stock materials checks passed');
} finally { rmSync(root, { recursive: true, force: true }); }
