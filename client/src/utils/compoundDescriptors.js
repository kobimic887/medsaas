// RDKit's minimal browser API provides amw, but not calcMolFormula. Count the
// elements and implicit hydrogens in its parsed JSON, never in SMILES text.
const ELEMENTS = 'H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og'.split(' ');

export function formulaFromRdkitJson(json) {
  const atoms = json?.molecules?.[0]?.atoms;
  if (!Array.isArray(atoms) || atoms.length === 0) return null;
  const defaults = json.defaults?.atom || {};
  const counts = new Map();
  let charge = 0;
  for (const atom of atoms) {
    const z = atom.z ?? defaults.z;
    const symbol = ELEMENTS[z - 1];
    const hydrogens = atom.impHs ?? defaults.impHs ?? 0;
    const atomCharge = atom.chg ?? defaults.chg ?? 0;
    if (!Number.isInteger(z) || !symbol || !Number.isInteger(hydrogens) || hydrogens < 0 || !Number.isInteger(atomCharge)) return null;
    counts.set(symbol, (counts.get(symbol) || 0) + 1);
    if (hydrogens) counts.set('H', (counts.get('H') || 0) + hydrogens);
    charge += atomCharge;
  }
  const symbols = [...counts.keys()].sort();
  const order = counts.has('C') ? ['C', ...(counts.has('H') ? ['H'] : []), ...symbols.filter(symbol => symbol !== 'C' && symbol !== 'H')] : symbols;
  const formula = order.map(symbol => `${symbol}${counts.get(symbol) === 1 ? '' : counts.get(symbol)}`).join('');
  return formula + (charge ? `${charge > 0 ? '+' : '-'}${Math.abs(charge) === 1 ? '' : Math.abs(charge)}` : '');
}

export function calculateCompoundDescriptors(rdkit, smiles) {
  let molecule;
  try {
    molecule = rdkit.get_mol(smiles);
    if (!molecule?.is_valid()) throw new Error('Invalid structure');
    const formula = formulaFromRdkitJson(JSON.parse(molecule.get_json()));
    const descriptors = JSON.parse(molecule.get_descriptors());
    const mw = descriptors.amw;
    if (!formula || !Number.isFinite(mw) || mw <= 0) throw new Error('Descriptors unavailable');
    const finite = (value) => (Number.isFinite(value) ? value : null);
    // tpsa is RDKit's Ertl topological polar surface area (N and O only; S and P
    // excluded, RDKit's default). Optional so an older runtime still yields MW.
    return {
      formula,
      mw,
      tpsa: finite(descriptors.tpsa),
      clogp: finite(descriptors.CrippenClogP),
      hbd: finite(descriptors.NumHBD),
      hba: finite(descriptors.NumHBA),
      rotatableBonds: finite(descriptors.NumRotatableBonds),
      heavyAtoms: finite(descriptors.NumHeavyAtoms),
    };
  } finally {
    molecule?.delete();
  }
}

// Share work across cells, exports and repeated structures. The LRU bound covers
// the loaded-row ceiling, so exporting a large list does not evict its own rows.
export const DESCRIPTOR_CACHE_LIMIT = 2000;
// One row costs a few milliseconds, so large lists run in short main-thread
// slices on the page's single RDKit instance instead of loading WASM twice.
const SLICE_MS = 8;
const descriptorCache = new Map();
const queues = new Map();
const loadBrowserRdkit = () => window.loadRDKit();

// Not setTimeout: hidden tabs throttle it enough to stall a CSV export.
function yieldToBrowser() {
  if (typeof globalThis.scheduler?.yield === 'function') return globalThis.scheduler.yield();
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(); };
    port2.postMessage(null);
  });
}

// A job is skipped only when every caller passed a signal and all have aborted.
const isWanted = (entry) => entry.pinned || entry.signals.some((signal) => !signal.aborted);

async function drain(loadRdkit, jobs) {
  let next = 0;
  try {
    const rdkit = await Promise.resolve().then(loadRdkit);
    let sliceStart = performance.now();
    while (next < jobs.length) {
      const { smiles, entry, resolve, reject } = jobs[next++];
      if (!isWanted(entry)) {
        reject(new DOMException('No longer displayed', 'AbortError'));
        continue;
      }
      try {
        entry.value = calculateCompoundDescriptors(rdkit, smiles);
        resolve(entry.value);
      } catch (error) {
        reject(error);
      }
      // Settled rows need no cancellation; release the callers' signals.
      entry.signals = null;
      if (next < jobs.length && performance.now() - sliceStart >= SLICE_MS) {
        await yieldToBrowser();
        sliceStart = performance.now();
      }
    }
  } catch (error) {
    for (; next < jobs.length; next++) jobs[next].reject(error);
  } finally {
    queues.delete(loadRdkit);
  }
}

export function loadCompoundDescriptors(smiles, loadRdkit = loadBrowserRdkit, { signal } = {}) {
  let entry = descriptorCache.get(smiles);
  if (entry) {
    descriptorCache.delete(smiles);
  } else {
    entry = { value: undefined, pinned: false, signals: [] };
    let jobs = queues.get(loadRdkit);
    const idle = !jobs;
    if (idle) {
      jobs = [];
      queues.set(loadRdkit, jobs);
    }
    entry.promise = new Promise((resolve, reject) => { jobs.push({ smiles, entry, resolve, reject }); });
    // Failures are not cached, so a remounted row can retry.
    entry.promise.catch(() => { if (descriptorCache.get(smiles) === entry) descriptorCache.delete(smiles); });
    if (idle) drain(loadRdkit, jobs);
  }
  if (entry.signals) {
    if (signal) entry.signals.push(signal);
    else entry.pinned = true;
  }
  descriptorCache.set(smiles, entry);
  if (descriptorCache.size > DESCRIPTOR_CACHE_LIMIT) descriptorCache.delete(descriptorCache.keys().next().value);
  return entry.promise;
}

// Already calculated values, so a remounted cell renders without a placeholder.
export function peekCompoundDescriptors(smiles) {
  return descriptorCache.get(smiles)?.value;
}
