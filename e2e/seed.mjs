// Accounts and records the browser flows start from. Reset them here, not in the
// flows, so any flow can run alone.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const PASSWORD = 'BrowserPass1!';
const HOUR = 3_600_000;
export const orderId = (name) => `pc_${createHash('sha256').update(name).digest('hex')}`;
export const PAID_ORDER = orderId('paid');
export const DONE_ORDER = orderId('done');
export const UNPAID_ORDER = orderId('unpaid');
// Not a PDB code, so the viewer shows the stored structure instead of asking rcsb.org.
export const LOCAL_RUN = { key: 'run-030', target: 'in-house-target' };
const sample = (file) => readFileSync(new URL(`../client/public/${file}`, import.meta.url), 'utf8');
const contact = {
  name: 'Bea Buyer', address: { line1: '1 Test Street', line2: '', city: 'Leiden', state: '', postal_code: '2333 AA', country: 'NL' },
};

export async function seed(db, { ObjectId, hashPassword }) {
  const now = Date.now();
  const passwordHash = await hashPassword(PASSWORD);
  const company = (companyId, name, extra = {}) => ({
    companyId, name, slug: companyId.replaceAll('_', '-'), active: true, createdAt: new Date(now), updatedAt: new Date(now),
    usagePolicy: { monthlySimulationCap: null, defaultSimulationTokensPerUser: 50 }, ligandServiceConfig: {},
    monthlyUsage: { monthKey: new Date(now).toISOString().slice(0, 7), simulationsRun: 0 }, ...extra,
  });
  const user = (username, companyId, companyName, extra = {}) => ({
    _id: new ObjectId(), username, usernameLower: username, email: `${username}@example.test`, emailLower: `${username}@example.test`,
    password: passwordHash, verified: true, active: true, role: 'member', companyId, companyName,
    simulationTokens: 50, createdAt: new Date(now), ...extra,
  });
  const customer = user('carla', 'cust_carla', 'Carla Lab', { isolatedTenant: true });
  const buyer = user('bea', 'cust_bea', 'Bea Bio', { isolatedTenant: true });
  const owner = user('olga', 'orbit', 'Orbit Labs', { role: 'owner' });
  const member = user('milo', 'orbit', 'Orbit Labs');
  const staff = user('stan', 'pyxis_staff', 'Pyxis');

  await db.collection('companies').insertMany([
    company('cust_carla', 'Carla Lab', { isolatedCustomer: true, allowMemberInvites: false }),
    company('cust_bea', 'Bea Bio', { isolatedCustomer: true, allowMemberInvites: false }),
    company('orbit', 'Orbit Labs'),
    company('pyxis_staff', 'Pyxis'),
  ]);
  await db.collection('users').insertMany([customer, buyer, owner, member, staff]);

  const owned = { username: 'carla', companyId: 'cust_carla' };
  const result = { pdb: sample('folding-samples/1crn.pdb'), sdf: sample('pdbs/sample-docking-results.sdf') };
  await db.collection('simulation_logs').insertMany(Array.from({ length: 60 }, (_, index) => {
    const simulationKey = `run-${String(index + 1).padStart(3, '0')}`;
    const pdbid = simulationKey === LOCAL_RUN.key ? LOCAL_RUN.target : '1cx7';
    return { ...owned, simulationKey, pdbid, smiles: 'CCO', result, timestamp: new Date(now - (index + 1) * HOUR) };
  }));
  await db.collection('compound_searches').insertMany(['CCO', 'c1ccccc1', 'CC(=O)O'].map((query, index) => ({
    ownerUserId: String(customer._id), ownerCompanyId: 'cust_carla', key: `seed-${index}`, searchId: `cs_seed_${index}`,
    source: 'stock', mode: 'similarity', queries: [query], settings: { threshold: 0.7 }, runCount: 1,
    createdAt: new Date(now - HOUR), lastRunAt: new Date(now - (index + 1) * HOUR),
  })));

  const order = (_id, status, hoursAgo, extra = {}) => ({
    _id, username: 'bea', companyId: 'cust_bea', userId: String(buyer._id), status, fulfillmentStatus: 'pending', currency: 'usd',
    totalCents: 38800, priceBookVersion: 'seed', customer: contact, shipping: contact,
    items: [{ key: 'stock:9', source: 'stock', rowId: '9', code: 'BAS 00999999', smiles: 'CCO', amountMg: 1, quantity: 2, unitAmountCents: 19400, lineTotalCents: 38800 }],
    createdAt: new Date(now - hoursAgo * HOUR), updatedAt: new Date(now - hoursAgo * HOUR),
    ...(status === 'paid' ? { paidAt: new Date(now - hoursAgo * HOUR) } : {}), ...extra,
  });
  await db.collection('compound_orders').insertMany([
    order(PAID_ORDER, 'paid', 1),
    order(DONE_ORDER, 'paid', 2, { fulfillmentStatus: 'completed' }),
    order(UNPAID_ORDER, 'awaiting_payment', 3),
  ]);

  const event = (action, status, targetId) => ({
    action, status, actorUsername: 'olga', actorRole: 'owner', companyId: 'orbit', companyName: 'Orbit Labs',
    targetType: 'user', targetId, details: {}, timestamp: new Date(now - HOUR),
  });
  await db.collection('audit_logs').insertMany([
    event('company.member.create', 'success', 'milo'),
    event('company.usage_policy.update', 'success', 'orbit'),
    event('company.branding.update', 'error', 'orbit'),
  ]);
  return { staffUserId: String(staff._id) };
}
