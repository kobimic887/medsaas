export const HISTORY_BATCH = 25;

// Helper function to decode URL-encoded SMILES
export const decodeSmiles = (smiles) => {
  if (!smiles || smiles === 'N/A') return 'N/A';
  try {
    return decodeURIComponent(smiles);
  } catch {
    return String(smiles);
  }
};

// CSV includes every match, even when only one batch is rendered.
export function simulationHistoryRows(logs, filter, visibleCount = HISTORY_BATCH) {
  // Search the full response, including IDs beyond the displayed prefix.
  // Keep SMILES case-sensitive because letter case changes atom meaning.
  const query = filter.trim();
  const term = query.toLowerCase();
  const matches = query ? logs.filter((log) =>
    [log.simulationKey || log.id, log.pdbid || log.pdbId, log.status || "completed"]
      .some((field) => String(field ?? "").toLowerCase().includes(term))
    || ((log.smiles || log.SMILES) && decodeSmiles(log.smiles || log.SMILES).includes(query))
  ) : logs;
  const visibleLogs = matches.slice(0, visibleCount);
  return { query, matches, visibleLogs };
}
