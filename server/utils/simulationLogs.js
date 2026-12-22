/**
 * Dual-shape ownership for simulation_logs.
 *
 * Legacy chem_beo writes nested `user.username` (often no top-level companyId).
 * Maintained API writes top-level `username` / `companyId` / `companyName`.
 * Readers must match both; writers dual-write nested username so a legacy
 * Control Panel filter on `user.username` still sees new rows.
 */

/**
 * Mongo filter that matches maintained and legacy ownership fields for the
 * authenticated user (and their company when companyId is present).
 */
export function buildTenantFilter(user) {
  const clauses = [];

  if (user?.companyId) {
    clauses.push({ companyId: user.companyId });
  }

  if (user?.username) {
    // A username can be reused after its account is removed. A row stamped with
    // another company never belongs to this user; unstamped rows are legacy.
    const legacyOnly = user.companyId ? { companyId: null } : {};
    clauses.push({ username: user.username, ...legacyOnly });
    clauses.push({ 'user.username': user.username, ...legacyOnly });
  }

  if (clauses.length === 0) return {};
  if (clauses.length === 1) return clauses[0];
  return { $or: clauses };
}

/**
 * One index per buildTenantFilter branch: a single unindexed `$or` branch makes
 * Mongo scan the whole collection, and each document carries a full receptor.
 * History sorts by timestamp; the repeat-docking lookup adds pdbid and smiles;
 * downloads and ADMET look up one run by its key.
 */
export const SIMULATION_LOG_INDEXES = [
  { companyId: 1, timestamp: -1 },
  { username: 1, timestamp: -1 },
  { 'user.username': 1, timestamp: -1 },
  // The legacy branches of a company user ask for rows without a companyId.
  { username: 1, companyId: 1, timestamp: -1 },
  { 'user.username': 1, companyId: 1, timestamp: -1 },
  { companyId: 1, pdbid: 1, smiles: 1 },
  { simulationKey: 1 },
];

/**
 * Fields written on insert so both stack shapes can find the row.
 * Only stores `user.username` — never the full JWT (security finding #5).
 */
export function buildSimulationLogOwnership(user) {
  const username = typeof user?.username === 'string' ? user.username : null;
  const ownership = {
    username,
    companyId: user?.companyId || null,
    companyName: user?.companyName || null,
  };
  if (username) {
    // Nested username only — never the full JWT (security finding #5).
    ownership.user = { username };
  }
  return ownership;
}
