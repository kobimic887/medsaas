import { DatabaseSync } from 'node:sqlite';
import { inspect } from './connector.mjs';
import { sample } from './demo.mjs';
import { workbookPacksForRow } from '../../shared/compoundPriceBook.js';

export const code = 'TST 000001';
const packs = workbookPacksForRow('stock', code).packs.map(p => p.mg);
const valid = values => Array.isArray(values) && values.length === 2 &&
  values.every(n => Number.isFinite(n) && n >= 0 && n <= 100 && Number(n.toFixed(2)) === n);

export function createInventory(file, initial = [3, 2], clock = Date.now) {
  if (!valid(initial)) throw Error('Expected two sample vial amounts.');
  const owner = new DatabaseSync(file);
  // The fixture models mass only. The unused micromole field is a placeholder.
  owner.exec(`CREATE TABLE inventory (code TEXT, id TEXT PRIMARY KEY, mg REAL);
    INSERT INTO inventory VALUES ('TST 000001','101',3),('TST 000001','102',2),
      ('TST 000002','103',10),('TST 000003','104',0),('TST 000004','105',0.5);
    CREATE VIEW pyxis_stock_vials AS SELECT code AS MAIN_BAS, id AS VIAL,
      mg AS CURRENT_NETTO_MG, 0.0 AS CURRENT_AMOUNT_UM FROM inventory;`);
  const update = owner.prepare("UPDATE inventory SET mg=CASE id WHEN '101' THEN ? ELSE ? END WHERE id IN ('101','102')");
  update.run(...initial);
  const read = owner.prepare("SELECT mg FROM inventory WHERE code=? ORDER BY id");
  const values = () => read.all(code).map(v => v.mg);
  const total = batch => Number(batch.rows.find(row => row.code === code).mg.toFixed(2));
  let published = total(inspect(file));
  let revision = 1;
  let version = 1;
  let deadline = null;
  let failure = null;
  let lastSearch = null;
  const events = [];
  function record(message) {
    events.unshift({ at: clock(), message });
    events.length = Math.min(events.length, 12);
  }
  record('Initial snapshot · ' + published + ' mg');
  function sync(incomplete = false) {
    if (!deadline && !failure && !incomplete) return;
    deadline = null;
    try {
      // The failure exercise reads an isolated malformed export, never edits the owner's data.
      const batch = incomplete ? sample('partial') : inspect(file);
      if (batch.error) throw Error(batch.error);
      const next = total(batch);
      record('Published snapshot ' + (revision + 1) + ' · ' + published + ' → ' + next + ' mg');
      published = next;
      revision++;
      failure = null;
    } catch (err) {
      failure = incomplete ? err.message : 'Could not validate the source. Retry the sync.';
      record('Rejected batch · kept ' + published + ' mg');
    }
  }
  function save(input) {
    if (!valid(input?.values)) return 'Enter two amounts between 0 and 100 mg, with up to two decimal places.';
    if (input.version !== version) return 'Inventory changed in another tab. Reload the saved values first.';
    update.run(...input.values);
    version++;
    deadline = clock() + 15000;
    failure = null;
    record('Saved vials · ' + input.values.join(' + ') + ' mg');
    return null;
  }
  function state() {
    return { values: values(), version, published, revision, lastSearch, events, failure, packs,
      seconds: deadline === null ? null : Math.max(0, Math.ceil((deadline - clock()) / 1000)) };
  }
  return {
    state, save, sync,
    tick() { if (deadline !== null && clock() >= deadline) sync(); },
    searched(snapshot) {
      lastSearch = { revision: snapshot.revision, mg: snapshot.published, at: clock() };
      record('Home search · returned ' + lastSearch.mg + ' mg');
    },
    close() { owner.close(); },
  };
}
