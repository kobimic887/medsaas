import { createContext, useContext, useState, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { CircleStackIcon, ShoppingBagIcon, CodeBracketIcon } from '@heroicons/react/24/outline';

const { runs, packs, query, script } = window.reviewData;
const local = location.origin === 'http://127.0.0.1:4197';
const Review = createContext(null);
const cases = {
  reduced: 'Vial 101 drops from 3 to 1 mg',
  empty: 'Both vials run out',
  duplicate: 'Duplicate vial ID',
  partial: 'Missing vial',
  original: 'Original inventory',
};
const options = row => packs[row.mg].map(n => n + ' mg').join('  ·  ') || 'No packs';
const pages = [
  ['/pyxis-admin', 'Stock refresh', CircleStackIcon, Refresh],
  ['/shop', 'Shop preview', ShoppingBagIcon, Shop],
  ['/connector', 'Technical review', CodeBracketIcon, Technical],
];
export default [{ layout:'dashboard', title:'Pyxis Admin', pages:pages.map(([path,name,Icon,Page]) =>
  ({ path, name, icon:<Icon width={20}/>, element:<Page/> })) }];

export function ReviewProvider({ children }) {
  const [active, setActive] = useState('original');
  const [selected, setSelected] = useState('reduced');
  const [candidate, setCandidate] = useState(null);
  const [busy, setBusy] = useState(false);
  const [events, setEvents] = useState(['Original snapshot loaded · 5 vials']);
  const log = message => setEvents(history => [message, ...history].slice(0, 8));
  async function check() {
    setBusy(true);
    setCandidate(null);
    try {
      let result = runs[selected];
      if (local) {
        const response = await fetch('/sample/' + selected, { signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw Error();
        result = await response.json();
        // The offline pack results are verified only for these exact fixtures.
        if (JSON.stringify(result) !== JSON.stringify(runs[selected])) throw Error();
      }
      setCandidate(result);
      log((result.error ? 'Rejected' : 'Validated') + ' · ' + cases[selected]);
    } catch {
      setCandidate({ error:'Could not verify the local sample. Check the demo server and retry.' });
      log('Read failed · stock unchanged');
    } finally { setBusy(false); }
  }
  function choose(name) { setSelected(name); setCandidate(null); }
  function apply() {
    if (busy || !candidate?.rows) return;
    setActive(selected);
    log('Applied in sandbox · ' + cases[selected]);
    setCandidate(null);
  }
  function reset() {
    setActive('original');
    choose('reduced');
    log('Restored original stock');
  }
  return <Review.Provider value={{ active, selected, candidate, busy, events, choose, check, apply, reset }}>{children}</Review.Provider>;
}

function Frame({ title, children }) {
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0,0); }, [pathname]);
  return <div className="stock-demo">
    <nav>{pages.map(([path,name]) => <Link key={path} to={'/dashboard'+path}
      aria-current={pathname === '/dashboard'+path ? 'page' : undefined}>{name}</Link>)}</nav>
    <div className="line"><h1>{title}</h1><small>{local ? 'Local SQLite reader' : 'Recorded SQLite reads'} · No live access</small></div>
    {children}
  </div>;
}

function Refresh() {
  const { active, selected, candidate, busy, events, choose, check, apply, reset } = useContext(Review);
  const current = runs[active].rows;
  const next = candidate?.rows;
  const changed = next?.filter((r,i) => r.mg !== current[i].mg).length;
  return <Frame title="Instant JChem stock refresh">
    <p>Choose a change in the sample database. Check its effect on the shop before updating the sandbox.</p>
    <section className="source">
      <div className="line"><label>Source scenario<select value={selected} disabled={busy} onChange={e => choose(e.target.value)}>
        {Object.entries(cases).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <button className="primary" disabled={busy} onClick={check}>{busy ? 'Checking…' : 'Check stock'}</button>
      <button disabled={busy} onClick={reset}>Reset demo</button></div>
      <div role="status" className={candidate?.error ? 'warning' : 'note'}>
        {candidate?.error ? candidate.error + ' The shop keeps its last accepted stock.' :
          next ? (changed ? 'All five vials passed. Review the highlighted change below.' : 'Stock matches the current snapshot. No update needed.') :
          active === 'original' ? 'Start with vial 101. Its compound has two vials totaling 5 mg.' : 'Sandbox updated. Try a duplicate vial to see the previous totals protected.'}
      </div>
    </section>
    <section>
      <div className="line"><h2>Availability by compound</h2><Link to="/dashboard/shop">View shop preview →</Link></div>
      <div className="scroll"><table><thead><tr><th>Compound</th><th>Current</th><th>Proposed</th><th>Pack sizes {next ? 'after update' : 'now'}</th></tr></thead>
      <tbody>{current.map((row,i) => {
        const after = next?.[i] || row;
        return <tr key={row.code} className={row.mg !== after.mg ? 'changed' : ''}>
          <td><b>{row.code}</b></td><td>{row.mg} mg</td><td>{next ? after.mg + ' mg' : '—'}</td>
          <td>{options(after)}</td></tr>;
      })}</tbody></table></div>
      <div className="line"><p>{changed ? 'TST 000001 moves from ' + current[0].mg + ' to ' + next[0].mg + ' mg. ' +
        (next[0].mg < 5 ? 'The 5 mg pack will be unavailable.' : 'The 5 mg pack will be available.') : 'Only accepted totals appear in the shop preview.'}</p>
      <button className="primary" disabled={!changed || busy} onClick={apply}>Apply to sandbox</button></div>
    </section>
    <section><h2>Source records · {candidate?.vials ? 'checked batch' : 'current snapshot'}</h2>
      <div className="scroll"><table><thead><tr><th>Compound</th><th>Vial</th><th>Amount (µmol)</th><th>Net mass (mg)</th></tr></thead>
      <tbody>{(candidate?.vials || runs[active].vials).map((v,i) =>
        <tr key={i}>{Object.values(v).map((value,j) => <td key={j}>{value}</td>)}</tr>)}</tbody></table></div>
    </section>
    <section><h2>Session history · newest first</h2>{events.map((event,i) => <p key={i}>{event}</p>)}</section>
  </Frame>;
}

function Shop() {
  const { active } = useContext(Review);
  const [size, setSize] = useState(5);
  const [count, setCount] = useState(1);
  const row = runs[active].rows[0];
  const available = packs[row.mg].includes(size) && size * count <= row.mg;
  return <Frame title="Shop availability">
    <p>Check a request against accepted stock. This preview cannot place orders or reserve inventory.</p>
    <section><div className="line"><h2>TST 000001</h2><strong>{row.mg} mg available</strong></div>
      <p>Available packs · {options(row)}</p>
      <div className="line"><label>Requested pack<select value={size} onChange={e=>setSize(Number(e.target.value))}>
        {[1,2,5].map(mg => <option key={mg} value={mg}>{mg} mg</option>)}</select></label>
        <label>Quantity<select value={count} onChange={e=>setCount(Number(e.target.value))}>{[1,2,3,4,5].map(n=><option key={n}>{n}</option>)}</select></label>
      </div>
      <div role="status" className={available?'note':'warning'}>{available?'Available':'Unavailable'} · {size*count} mg requested against {row.mg} mg in stock.</div>
    </section>
    <section><h2>All sample compounds</h2>{runs[active].rows.map(r=><div className="line item" key={r.code}><b>{r.code}</b><span>{r.mg} mg in stock</span><span>{options(r)}</span></div>)}</section>
    <Link to="/dashboard/pyxis-admin">← Return to stock refresh</Link>
  </Frame>;
}

function Technical() {
  return <Frame title="How the stock reader works">
    <section><h2>1 · Data owner controls the source</h2>
      <p>The proposed view exposes one row per eligible vial. MAIN_BAS identifies the compound. VIAL must be unique. CURRENT_AMOUNT_UM and CURRENT_NETTO_MG are current quantities in micromoles and milligrams. No structures, customer data, prices or locations are needed.</p>
      <pre>{query}</pre>
      <p>These names follow the existing Pyxis feed. They still need to be mapped to the owner’s schema. SQLite stands in for the database behind Instant JChem. This demo has no access to that installation.</p>
    </section>
    <section><h2>2 · Check the batch before changing stock</h2>
      <p>The reader rejects invalid amounts, repeated IDs and missing test vials. It sums mass and amount independently by compound. Zero stays zero. A missing vial is never treated as an empty vial.</p>
      <p>The build compares valid totals with the Pyxis SDF importer and records eligible pack sizes using the shop offer code. The preview checks the requested quantity locally. No live quote or payment runs.</p>
      <details><summary>Inspect the complete read-only connector</summary><pre>{script}</pre></details>
    </section>
    <section><h2>3 · Reproduce the database read</h2>
      <p>Open Pyxis.html directly to replay results. For fresh reads, run <code>node demo.mjs</code> in the extracted folder with Node 24 or newer. Open http://127.0.0.1:4197/ and choose Check stock. Stop with Ctrl+C.</p>
      <p>Each check creates a temporary synthetic database, closes the fixture writer, opens a read-only connection and removes the sample afterward. Applying changes affects this tab only. Reload to reset.</p>
    </section>
    <section><h2>4 · Before a real connection</h2>
      <p>Confirm the database engine, permitted integration method, units, eligible vials and refresh schedule. Prefer an owner-run export or a dedicated account with SELECT on the approved view only. No general database access is required for the proposed design.</p>
      <p>Agree on source timestamps, expected row counts and alerts for unusual losses. Compare a trial batch with the current feed, reconcile differences and approve a rollback plan. Keep the existing feed until those checks pass.</p>
    </section>
  </Frame>;
}
