import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildSnapshot, snapshotCsv } from './stock-availability-snapshot.mjs';

const html = await readFile(new URL('../docs/instant-jchem/Pyxis-Stock-Demo.html', import.meta.url), 'utf8');
const logic = html.split('<script id="logic">')[1].split('</script>')[0];
const { example, preview } = await import('data:text/javascript;base64,' +
  Buffer.from(logic + '\nexport {example, preview};').toString('base64'));

// Feed the same vial fields into the actual SDF snapshot builder.
for (const text of [example, example.replace('101\t12\t3', '101\t4\t1'),
  example.replace('3\n', '3.00457\n').replace('TST 000001', 'tst  000001')]) {
  const [header, ...records] = text.split('\n');
  const sdf = records.flatMap(record => [
    'M  END', ...record.split('\t').flatMap((value, i) =>
      ['> <' + header.split('\t')[i] + '>', value, '']), '$$$$',
  ]);
  const snapshot = await buildSnapshot(sdf);
  const result = preview('\uFEFF' + text.replaceAll('\n', '\r\n') + '\r\n');
  assert.equal(result.csv, snapshotCsv(snapshot.rows));
  assert.equal(result.count, snapshot.report.acceptedVials);
}
assert.equal(preview(example).rows[0].mg, 5);
assert.throws(() => preview(example.replace('103', '101')), /duplicate vial/);
for (const value of ['', '-1', 'NaN', '1e2', '0,5', '1000000001']) {
  assert.throws(() => preview(example.replace('0.5', value)), /amounts/);
}
assert.throws(() => preview(example.replace('VIAL', 'BATCH')), /headers/);
assert.throws(() => preview(example + '\textra'), /four tab/);
assert.throws(() => preview(example.split('\n')[0]), /1 to 100/);
console.log('Instant JChem offline demo matches Pyxis snapshot CSV and rejects invalid batches.');
