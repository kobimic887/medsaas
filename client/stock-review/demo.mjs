// Node 24+. Only the fixture generator writes, in a new private temp directory.
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { inspect, query } from './connector.mjs';

const scenarios = ['original', 'reduced', 'empty', 'duplicate', 'partial'];
export function sample(name) {
  if (!scenarios.includes(name)) throw Error('Unknown sample');
  const dir = mkdtempSync(join(tmpdir(), 'pyxis-review-'));
  try {
    const file = join(dir, 'sample.sqlite');
    const writer = new DatabaseSync(file);
    try {
      writer.exec(`CREATE TABLE inventory(code TEXT, id TEXT, um REAL, mg REAL, private_note TEXT);
        CREATE VIEW pyxis_stock_vials AS SELECT code AS MAIN_BAS, id AS VIAL,
          um AS CURRENT_AMOUNT_UM, mg AS CURRENT_NETTO_MG FROM inventory;
        INSERT INTO inventory VALUES
          ('TST 000001','101',12,3,'excluded'), ('TST 000001','102',8,2,'excluded'),
          ('TST 000002','103',40,10,'excluded'), ('TST 000003','104',0,0,'excluded'),
          ('TST 000004','105',2,0.5,'excluded');`);
      if (name === 'reduced') writer.exec("UPDATE inventory SET um=4, mg=1 WHERE id='101'");
      if (name === 'empty') writer.exec("UPDATE inventory SET um=0, mg=0 WHERE code='TST 000001'");
      if (name === 'duplicate') writer.exec("UPDATE inventory SET id='101' WHERE id='103'");
      if (name === 'partial') writer.exec("DELETE FROM inventory WHERE id='105'");
    } finally { writer.close(); }
    return inspect(file);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function recording() {
  return { query, script: readFileSync(new URL('./connector.mjs', import.meta.url), 'utf8'),
    runs: Object.fromEntries(scenarios.map(name => [name, sample(name)])) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const html = readFileSync(new URL('./Pyxis.html', import.meta.url));
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.headers.host !== '127.0.0.1:4197' || req.method !== 'GET') return res.writeHead(403).end();
    if (req.url === '/') return res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}).end(html);
    const name = scenarios.find(s => req.url === '/sample/' + s);
    if (!name) return res.writeHead(404).end();
    try {
      const result = sample(name);
      console.log(new Date().toISOString(), name, result.error || result.vials.length + ' rows read');
      res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(result));
    } catch { res.writeHead(500).end(); }
  });
  server.listen(4197, '127.0.0.1', () => console.log('Open http://127.0.0.1:4197/   Stop with Ctrl+C'));
}
