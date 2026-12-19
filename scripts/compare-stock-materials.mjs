#!/usr/bin/env bun
/**
 * Manual, offline check of a supplier `in_stock_materials_<YYYYMMDD>.zip` (or the
 * extracted .csv) against an existing stock availability snapshot.
 *
 * REPORT ONLY. It never writes a snapshot, touches ACTIVE.json or uses the
 * network, so nothing it produces can be activated. That is deliberate: the file
 * does not say whether it is complete, why a code is absent, or whether every
 * listed vial may be sold. Those answers must come from the supplier
 * (docs/STOCK-AVAILABILITY.md, "Manual in-stock materials check"). Do not turn
 * missing codes into zero stock, or into unchanged stock, here.
 *
 * Usage:
 *   bun scripts/compare-stock-materials.mjs --input in_stock_materials_20261125.zip \
 *     --previous <private data dir>/stock-availability/2026-10-26 \
 *     [--details-out <private new file>.csv]
 *
 * Output is aggregate JSON on stdout. --details-out additionally writes the
 * changed codes to a new private file outside this repository.
 * Exit codes: 0 compared · 1 refused or needs review · 2 usage/IO error.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StockSnapshotError, loadSnapshot } from '../services/owned-search/stockAvailability.mjs';
import { MIN_OFFER_MG, SnapshotError, diffSnapshots, stockPriceCategory, validateRecord } from './stock-availability-snapshot.mjs';

// Exact header of the 2026-11-25 file: one row per vial, every field quoted.
export const MATERIALS_HEADER = Object.freeze(['VIAL', 'MAIN_BAS', 'CURRENT_NETTO_MG', 'CURRENT_AMOUNT_UM', 'BOX_ID', 'BOX', 'CELL', 'MW_STRUCTURE', 'ELE_ID']);
// Same limits as the snapshot tool's guards.
const MAX_REJECT_RATE = 0.001;
const MAX_MISSING_RATE = 0.05;
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const UNRESOLVED = Object.freeze([
  'Completeness: the file name carries no record count, so a complete export cannot be proved.',
  'Missing codes: absence may mean depleted, withheld or omitted. It is reported, not interpreted.',
  'Sellability: the file has no exclusivity, reservation or status column.',
]);

export function parseMaterialsName(name) {
  const match = /^in_stock_materials_(\d{4})(\d{2})(\d{2})\.(zip|csv)$/.exec(path.basename(String(name || '')));
  if (!match) return null;
  const asOf = `${match[1]}-${match[2]}-${match[3]}`;
  const date = new Date(`${asOf}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== asOf) return null;
  return { asOf, type: match[4] };
}

/** Split one CSV line; null when quoting is malformed (including a quoted line break). */
export function parseCsvLine(line) {
  const fields = [];
  let at = 0;
  for (;;) {
    const match = /(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/y;
    match.lastIndex = at;
    const found = match.exec(line);
    if (!found) return null;
    fields.push(found[1] === undefined ? found[2] : found[1].replaceAll('""', '"'));
    if (!found[3]) return fields;
    at = match.lastIndex;
  }
}

/** Lines of a byte stream; a last line without its newline means a cut-off file. */
async function* completeLines(stream) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let rest = '';
  try {
    for await (const chunk of stream) {
      const parts = (rest + decoder.decode(chunk, { stream: true })).split('\n');
      rest = parts.pop();
      for (const line of parts) yield line.endsWith('\r') ? line.slice(0, -1) : line;
    }
    rest += decoder.decode();
  } catch (error) {
    if (error instanceof TypeError) throw new SnapshotError('The CSV is not valid UTF-8.');
    throw error;
  }
  if (rest) throw new SnapshotError('The CSV does not end with a newline (truncated file?).');
}

/** Sum vials per compound. Structural damage throws; bad vials are counted, never repaired. */
export async function readMaterials(lines) {
  const compounds = new Map(); const vials = new Set(); const byReason = {};
  let row = 0; let rejected = 0; let zeroMgVials = 0;
  for await (const line of lines) {
    const fields = parseCsvLine(line);
    row += 1;
    if (row === 1) {
      if (fields?.length !== MATERIALS_HEADER.length || fields.some((name, i) => name !== MATERIALS_HEADER[i])) {
        throw new SnapshotError(`The CSV header is not the known one (${MATERIALS_HEADER.join(', ')}); review the format change.`);
      }
      continue;
    }
    if (fields?.length !== MATERIALS_HEADER.length) throw new SnapshotError(`CSV line ${row} is malformed or has the wrong number of fields.`);
    const tags = new Map(MATERIALS_HEADER.map((name, i) => [name, fields[i]]));
    let { vial, reason } = validateRecord(tags);
    if (reason === 'invalid_main_bas' && tags.get('MAIN_BAS').trim() === '') reason = 'blank_main_bas';
    if (vial && vials.has(vial.vial)) reason = 'duplicate_vial';
    if (reason) { rejected += 1; byReason[reason] = (byReason[reason] || 0) + 1; continue; }
    vials.add(vial.vial);
    if (vial.mg === 0) zeroMgVials += 1;
    compounds.set(vial.code, (compounds.get(vial.code) || 0) + vial.mg);
  }
  if (row < 2) throw new SnapshotError('The CSV contains no vial rows.');
  // Same float32-noise rounding as the snapshot tool.
  const rows = [...compounds].map(([code, mg]) => ({ code, mg: Math.round(mg * 1e4) / 1e4 }));
  return { rows, vialRows: row - 1, rejected, byReason, zeroMgVials };
}

/** Byte stream of the CSV. A zip must hold exactly the one same-named CSV and pass its CRC. */
async function* materialsBytes(input, type) {
  if (type === 'csv') { yield* createReadStream(input); return; }
  const member = `${path.basename(input, '.zip')}.csv`;
  const list = spawnSync('unzip', ['-Z1', input], { encoding: 'utf8' });
  if (list.error) throw list.error;
  if (list.status !== 0) throw new SnapshotError('The zip cannot be read (incomplete download?).');
  if (list.stdout.trim() !== member) throw new SnapshotError(`The zip must contain only ${member}.`);
  const child = spawn('unzip', ['-p', input, member], { stdio: ['ignore', 'pipe', 'ignore'] });
  const exit = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  exit.catch(() => {});
  try {
    yield* child.stdout;
    if (await exit !== 0) throw new SnapshotError('The zip failed its integrity check.');
  } finally { child.kill(); }
}

async function sha256File(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Load a dated snapshot directory through the same full validation the service uses. */
async function loadPrevious(directory) {
  const dir = path.resolve(directory);
  let manifest;
  try { manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8')); }
  catch (error) { if (error instanceof SyntaxError) throw new SnapshotError('The previous manifest.json is not valid JSON.'); throw error; }
  const snapshot = await loadSnapshot(path.dirname(dir), { date: path.basename(dir), snapshotSha256: manifest?.snapshotSha256 });
  return { ...snapshot, vialRows: manifest.records ?? null };
}

export async function compareMaterials({ input, previous }) {
  const named = parseMaterialsName(input);
  if (!named) throw new SnapshotError('Expected a file named in_stock_materials_<YYYYMMDD>.zip or .csv with a real date.');
  const before = await loadPrevious(previous);
  if (named.asOf <= before.asOf) throw new SnapshotError(`The file (${named.asOf}) is not newer than the snapshot (${before.asOf}).`);
  const sourceSha256 = await sha256File(input);
  const { rows, ...source } = await readMaterials(completeLines(materialsBytes(input, named.type)));
  const next = new Map(rows.map(({ code, mg }) => [code, mg]));
  const diff = diffSnapshots(rows, before.items);
  const missing = { total: diff.removed, atLeastMinimum: 0, belowMinimum: 0, zero: 0 };
  for (const [code, mg] of before.items) {
    if (!next.has(code)) missing[mg >= MIN_OFFER_MG ? 'atLeastMinimum' : mg > 0 ? 'belowMinimum' : 'zero'] += 1;
  }
  // Price category depends only on the code family, and the lookup formats a whole
  // price list: doing it per compound takes minutes on a real file.
  const priced = new Map();
  const isPriced = (code) => {
    const family = code.slice(0, 3);
    if (!priced.has(family)) priced.set(family, Boolean(stockPriceCategory(code)));
    return priced.get(family);
  };
  const review = [];
  if (source.rejected / source.vialRows > MAX_REJECT_RATE) review.push(`Rejected vials exceed ${MAX_REJECT_RATE * 100}%.`);
  if (diff.removedRate > MAX_MISSING_RATE) review.push(`Codes missing from the file exceed ${MAX_MISSING_RATE * 100}% of the snapshot.`);
  const report = {
    reportOnly: true,
    source: {
      name: path.basename(input), asOf: named.asOf, sha256: sourceSha256, ...source, compounds: rows.length,
      compoundsAtLeastMinimum: rows.filter(({ code, mg }) => mg >= MIN_OFFER_MG && isPriced(code)).length,
    },
    previous: { asOf: before.asOf, snapshotSha256: before.snapshotSha256, vialRows: before.vialRows, compounds: before.compounds },
    minimumMg: MIN_OFFER_MG,
    changes: {
      increased: diff.increased, decreased: diff.decreased, unchanged: diff.unchanged,
      droppedBelowMinimum: diff.lostOffer - missing.atLeastMinimum,
      missingFromFile: missing, newCodes: diff.added,
    },
    needsReview: review,
    unresolved: UNRESOLVED,
  };
  return { report, next, before: before.items };
}

function detailsCsv(before, next) {
  const out = ['MAIN_BAS,PREVIOUS_MG,FILE_MG,CHANGE'];
  for (const code of [...new Set([...before.keys(), ...next.keys()])].sort()) {
    const was = before.get(code); const now = next.get(code);
    if (was === now) continue;
    // An absent code keeps an empty amount: never written as 0.
    const change = now === undefined ? 'missing_from_file' : was === undefined ? 'new_code'
      : diffSnapshots([{ code, mg: now }], new Map([[code, was]])).unchanged ? null : now > was ? 'increased' : 'decreased';
    if (change) out.push(`${code},${was ?? ''},${now ?? ''},${change}`);
  }
  return `${out.join('\n')}\n`;
}

async function main(argv) {
  const names = { '--input': 'input', '--previous': 'previous', '--details-out': 'detailsOut' };
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!names[argv[i]] || !argv[i + 1]) { console.error(`Unknown or incomplete argument: ${argv[i]}`); return 2; }
    options[names[argv[i]]] = argv[i + 1];
  }
  if (!options.input || !options.previous) { console.error('--input and --previous <dated snapshot directory> are required.'); return 2; }
  try {
    if (options.detailsOut) {
      const parent = await fs.realpath(path.dirname(path.resolve(options.detailsOut)));
      const inside = path.relative(await fs.realpath(REPO), parent);
      if (inside !== '..' && !inside.startsWith(`..${path.sep}`)) { console.error('--details-out must be outside the repository.'); return 2; }
    }
    const { report, next, before } = await compareMaterials(options);
    if (options.detailsOut) await fs.writeFile(options.detailsOut, detailsCsv(before, next), { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify(report, null, 2));
    return report.needsReview.length ? 1 : 0;
  } catch (error) {
    if (error instanceof SnapshotError || error instanceof StockSnapshotError) { console.error(`Refused: ${error.message}`); return 1; }
    console.error(error.message);
    return 2;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
