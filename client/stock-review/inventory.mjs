import { DatabaseSync } from 'node:sqlite';
import { inspect, query } from './connector.mjs';
import { sample } from './demo.mjs';
import { workbookPacksForRow } from '../../shared/compoundPriceBook.js';

export const code = 'TST 000001';
export const catalog = [
  { code, smiles:'CCO', name:'Ethanol', vials:['101','102'] },
  { code:'TST 000002', smiles:'CCN', name:'Ethylamine', vials:['103'] },
  { code:'TST 000003', smiles:'CCC', name:'Propane', vials:['104'] },
  { code:'TST 000004', smiles:'CC(=O)O', name:'Acetic acid', vials:['105'] },
];
const valid = (values, count) => Array.isArray(values) && values.length === count &&
  values.every(n => Number.isFinite(n) && n >= 0 && n <= 100 && Number(n.toFixed(2)) === n);

export function createInventory(file, initial = [3, 2], clock = Date.now) {
  if (!valid(initial, 2)) throw Error('Expected two sample vial amounts.');
  const owner = new DatabaseSync(file);
  // The fixture models mass only. The unused micromole field is a placeholder.
  owner.exec(`CREATE TABLE inventory (code TEXT, id TEXT PRIMARY KEY, mg REAL);
    INSERT INTO inventory VALUES ('TST 000001','101',3),('TST 000001','102',2),
      ('TST 000002','103',10),('TST 000003','104',0),('TST 000004','105',0.5);
    CREATE VIEW pyxis_stock_vials AS SELECT code AS MAIN_BAS, id AS VIAL,
      mg AS CURRENT_NETTO_MG, 0.0 AS CURRENT_AMOUNT_UM FROM inventory;`);
  const update = owner.prepare("UPDATE inventory SET mg=CASE id WHEN '101' THEN ? ELSE ? END WHERE code=?");
  const write = (key, amounts) => update.run(amounts[0], amounts[1] ?? amounts[0], key);
  write(code, initial);
  const read = owner.prepare("SELECT mg FROM inventory WHERE code=? ORDER BY id");
  const values = key => read.all(key).map(v => v.mg);
  function totals(batch) {
    return new Map(catalog.map(item => {
      const rows = batch.vials.filter(v => v.MAIN_BAS === item.code);
      if (rows.map(v => v.VIAL).join() !== item.vials.join()) throw Error('Unexpected vial mapping');
      return [item.code, Number(batch.rows.find(row => row.code === item.code).mg.toFixed(2))];
    }));
  }
  let published = totals(inspect(file));
  let revision = 1;
  const versions = new Map(catalog.map(item => [item.code, 1]));
  const previous = new Map();
  const searches = new Map();
  let deadline = null;
  let failure = null;

  const events = [];
  function record(message) {
    events.unshift({ at: clock(), message });
    events.length = Math.min(events.length, 12);
  }
  record('Initial snapshot · four compounds, five vials');
  function sync(incomplete = false) {
    if (!deadline && !failure && !incomplete) return;
    deadline = null;
    try {
      // The failure exercise reads an isolated malformed export, never edits the owner's data.
      const batch = incomplete ? sample('partial') : inspect(file);
      if (batch.error) throw Error(batch.error);
      const next = totals(batch);
      const changes = catalog.filter(c => next.get(c.code) !== published.get(c.code))
        .map(c => c.name + ' ' + published.get(c.code) + ' → ' + next.get(c.code) + ' mg');
      record('Published snapshot ' + (revision + 1) + ' · ' + (changes.join(', ') || 'unchanged'));
      published = next;
      revision++;
      failure = null;
    } catch (err) {
      failure = incomplete ? err.message : 'Could not validate the source. Retry the sync.';
      record('Rejected batch · kept snapshot ' + revision);
    }
  }
  function save(input) {
    const key = input?.code ?? code;
    const item = catalog.find(c => c.code === key);
    if (!item) return 'Unknown compound.';
    if (input.version !== versions.get(key)) return 'Inventory changed in another tab. Reload the saved values first.';
    const next = input.undo ? previous.get(key) : input.values;
    if (!valid(next, item.vials.length))
      return 'Enter one amount per vial between 0 and 100 mg, with up to two decimal places.';
    const before = values(key);
    write(key, next);
    if (input.undo) previous.delete(key);
    else previous.set(key, before);
    versions.set(key, input.version + 1);
    deadline = clock() + 15000;
    failure = null;
    record(item.name + (input.undo ? ' restored · ' : ' saved · ') + next.join(' + ') + ' mg');
    return null;
  }
  function state(key = code) {
    const item = catalog.find(c => c.code === key);
    if (!item) throw Error('Unknown compound');
    return { ...item, query, catalog:catalog.map(c => ({...c, published:published.get(c.code)})),
      values:values(key), previous:previous.get(key), version:versions.get(key),
      published:published.get(key), revision, lastSearch:searches.get(key), events, failure,
      packs:workbookPacksForRow('stock', key).packs.map(p => p.mg),
      seconds: deadline === null ? null : Math.max(0, Math.ceil((deadline - clock()) / 1000)) };
  }
  return {
    state, save, sync,
    tick() { if (deadline !== null && clock() >= deadline) sync(); },
    searched(snapshot) {
      searches.set(snapshot.code, { revision: snapshot.revision, mg: snapshot.published, at: clock() });
      record(snapshot.name + ' search · returned ' + snapshot.published + ' mg');
    },
    close() { owner.close(); },
  };
}
