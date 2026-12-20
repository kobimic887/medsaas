// Proposed contract only. The data owner defines this view and its business rules.
// Each synthetic source is opened separately, with no write-capable handle here.
import { DatabaseSync } from 'node:sqlite';

export const query = `SELECT MAIN_BAS, VIAL, CURRENT_AMOUNT_UM, CURRENT_NETTO_MG
FROM pyxis_stock_vials
ORDER BY MAIN_BAS, VIAL`;

export function inspect(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON');
    const vials = db.prepare(query).all();
    const seen = new Set();
    const totals = new Map();
    const refuse = error => ({ vials, error });
    for (const vial of vials) {
      const { MAIN_BAS: code, VIAL: id, CURRENT_AMOUNT_UM: um, CURRENT_NETTO_MG: mg } = vial;
      if (!/^TST [0-9]{6}$/.test(code) || !/^[0-9]{3}$/.test(id)) return refuse('Invalid test identifier.');
      if (seen.has(id)) return refuse('Duplicate vial ' + id + '. Counting it twice would inflate stock.');
      seen.add(id);
      if (![mg, um].every(n => Number.isFinite(n) && n >= 0 && n <= 1e9)) return refuse('Invalid amount for vial ' + id + '.');
      const row = totals.get(code) ?? { code, mg: 0, um: 0, vials: 0 };
      row.mg += mg;
      row.um += um;
      row.vials++;
      totals.set(code, row);
    }
    // This fixture has a known independent roster. Real feeds need owner-supplied
    // completeness checks, a source timestamp and a policy for new/retired vials.
    if (['101','102','103','104','105'].some(id => !seen.has(id)) || seen.size !== 5)
      return refuse('Incomplete batch. Expected five distinct test vials and received ' + seen.size + '.');
    return { vials, rows: [...totals.values()] };
  } finally {
    db.close();
  }
}
