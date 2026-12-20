// Run from client/ after the isolated Vite build.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { recording } from './demo.mjs';
import { mintCompoundOffer } from '../../server/utils/compoundShopOffers.js';
import { buildSnapshot } from '../../scripts/stock-availability-snapshot.mjs';

const data = recording();
const secret = randomBytes(32).toString('hex');
data.packs = {};
for (const [name, run] of Object.entries(data.runs)) {
  assert.equal(Boolean(run.error), ['duplicate', 'partial'].includes(name));
  if (run.error) continue;
  const lines = run.vials.flatMap(v => ['M  END',
    ...Object.entries(v).flatMap(([key,value]) => ['> <' + key + '>', String(value), '']), '$$$$']);
  assert.deepEqual(run.rows, (await buildSnapshot(lines)).rows);
  for (const row of run.rows) {
    const offer = mintCompoundOffer({ source: 'stock', code: row.code, rowId: row.code,
      smiles: 'C', availableMg: row.mg }, { secret });
    data.packs[row.mg] = offer?.packs.map(p => p.mg) ?? [];
  }
}
assert.deepEqual(data.packs[5], [1,2,5]);
assert.deepEqual(data.packs[3], [1,2]);
assert.deepEqual(data.packs[0], []);
const read = file => readFileSync('stock-review/dist/' + file, 'utf8');
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'">
<title>Pyxis Discovery · Stock review</title><style>${read('style.css')}</style></head>
<body><div id="root"></div><script>window.reviewData=${JSON.stringify(data).replaceAll('<','\\u003c')};</script>
<script>${read('review.js').replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
writeFileSync('stock-review/dist/Pyxis.html', html);
console.log('Verified fixture reads, SDF parity and shop pack sizes.');
