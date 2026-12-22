import { parseSearchQueries } from './ownedSearch.js';

export const HISTORY_BATCH = 25;

/** Sent by History's "Refresh all"; every section on the page reloads itself. */
export const HISTORY_REFRESH_EVENT = 'historyRefresh';

// Decode URL-encoded SMILES. %10-%19 in a stored raw SMILES are ring closures,
// not escapes: decoding them would put control characters in the structure.
export const decodeSmiles = (smiles) => {
  if (!smiles || smiles === 'N/A') return 'N/A';
  try {
    return decodeURIComponent(String(smiles).replace(/%1(\d)/g, '%251$1'));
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

// A raw SMILES can contain two-digit ring closures such as %10.
export function historyMolecules(value) {
  return (Array.isArray(value) ? value : [value]).flatMap((item) => {
    if (typeof item !== 'string') return [];
    try {
      const text = decodeURIComponent(item.replace(/%1(\d)/g, '%251$1'));
      // Reject unreadable text here. Chemical validation stays with Home.
      return parseSearchQueries(text, 'similarity', Infinity).filter((query) =>
        query !== 'N/A' && /[A-Za-z*]/.test(query)
        && /^(?:Br|Cl|[BCNOPSFIbcnops*]|\[[A-Za-z0-9@+:*-]+\]|%\d{2}|[0-9().=#/\\:+-])+$/.test(query));
    } catch {
      return [];
    }
  });
}

// Home leaves Search disabled for restored Exact when the capability is absent.
export function historySearchEntry(smiles) {
  return { source: 'stock', mode: 'similarity', queries: [smiles] };
}
